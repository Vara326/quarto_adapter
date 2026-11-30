import { CST, Parser } from 'yaml'
import { identifier, inlineMatches, parseAttributes, referenceId } from './inline.ts'
import { shortcodeEnd } from './shortcodes.ts'
import { cellOption, openBlockAttribute, type CodeCell, type QuartoDocument } from './syntax.ts'

export type SourceKind = 'delimiter' | 'id' | 'class' | 'property' | 'string' | 'value' | 'comment' |
  'engine' | 'expression' | 'shortcode' | 'reference' | 'citation' | 'footnote' | 'annotation' | 'caption' | 'script'

export interface SourceMark {
  from: number
  to: number
  kind: SourceKind
  language?: string
}

const literalValue = /^(?:true|false|null|~|[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?(?:%|px|em|cm|mm|in|pt)?)$/i
type ArgumentContext = 'attributes' | 'cell' | 'shortcode'

function markArguments(source: string, offset: number, context: ArgumentContext, marks: SourceMark[]) {
  const words = /\{\{\{?<|>\s*\}\}\}?|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|[{}=,]|[^\s{}="'<>,]+|[<>]/gu
  let head: SourceKind | undefined = context === 'cell' ? 'engine' : undefined
  let value = false
  let word: RegExpExecArray | null
  while ((word = words.exec(source))) {
    const token = word[0], from = offset + word.index
    let kind: SourceKind
    if (token === '{{{<') {
      const end = shortcodeEnd(source, word.index)
      if (end > 0) words.lastIndex = end
      kind = 'comment'
    } else if (token === '{{<') {
      head = 'shortcode'
      kind = 'delimiter'
    } else if (/^(?:[{}=,]|>\s*\}\}\}?)$/.test(token)) {
      value = token === '='
      kind = 'delimiter'
    } else {
      if (source[words.lastIndex] === '=' && /^[\w.:-]+$/.test(token)) kind = 'property'
      else if (!value && context !== 'shortcode' && token.startsWith('#')) kind = 'id'
      else if (!value && context !== 'shortcode' && (token.startsWith('.') || token === '-')) kind = 'class'
      else if (head) kind = head
      else if (literalValue.test(token)) kind = 'value'
      else kind = !value && context === 'cell' ? 'id' : 'string'
      head = undefined
      value = false
    }
    if (kind === 'string' && token.includes('{{')) embeddedShortcodes(token, from, marks, 'string')
    else marks.push({ from, to: offset + words.lastIndex, kind })
  }
}

function embeddedShortcodes(source: string, offset: number, marks: SourceMark[], surrounding?: SourceKind) {
  const starts = /\\.|\{\{\{?</g
  let previous = 0
  let match: RegExpExecArray | null
  while ((match = starts.exec(source))) {
    if (match[0][0] !== '{') continue
    const end = shortcodeEnd(source, match.index)
    if (end < 0) continue
    if (surrounding && match.index > previous) marks.push({ from: offset + previous, to: offset + match.index, kind: surrounding })
    markArguments(source.slice(match.index, end), offset + match.index, 'shortcode', marks)
    previous = end
    starts.lastIndex = end
  }
  if (surrounding && previous < source.length) marks.push({ from: offset + previous, to: offset + source.length, kind: surrounding })
}

function inlineSource(text: string, offset: number, doc: QuartoDocument, marks: SourceMark[]) {
  if (!/[@{~^`]/.test(text)) return
  for (const { match, to } of inlineMatches(text)) {
    const g = match.groups!, from = offset + match.index, end = offset + to
    if (g.id || g.bracedId) {
      const id = g.id ?? g.bracedId
      const kind = referenceId(id, doc.targets, doc.crossrefKinds) ? 'reference' : 'citation'
      marks.push({ from, to: end, kind })
    } else if (g.shortcode) {
      markArguments(text.slice(match.index, to), from, 'shortcode', marks)
    } else if (g.ojs) {
      marks.push({ from, to: from + 2, kind: 'delimiter' }, { from: from + 2, to: end - 1, kind: 'expression', language: 'ojs' },
        { from: end - 1, to: end, kind: 'delimiter' })
    } else if (g.footnote) {
      marks.push({ from, to: end, kind: 'footnote' })
    } else if (g.script) {
      marks.push({ from, to: from + 1, kind: 'delimiter' }, { from: from + 1, to: end - 1, kind: 'script' },
        { from: end - 1, to: end, kind: 'delimiter' })
    } else if (g.code) {
      const body = g.code.slice(g.ticks.length, -g.ticks.length), start = from + g.ticks.length
      const engine = /^(\{([a-z][\w+#.-]*)\}|(r))(?=\s)/i.exec(body)
      if (engine && g.ticks.length === 1) {
        const language = engine[2] ?? engine[3]
        markArguments(engine[1], start, 'cell', marks)
        marks.push({ from: start + engine[0].length, to: start + body.length, kind: 'expression', language: language.toLowerCase() })
      } else if (g.codeAttrs) {
        const language = /^\{=([\w-]+)\}$/.exec(g.codeAttrs)?.[1] ?? parseAttributes(g.codeAttrs)?.classes[0]
        if (language && body) marks.push({ from: start, to: start + body.length, kind: 'expression', language })
      }
      if (body.includes('{{')) embeddedShortcodes(body, start, marks)
    } else if (g.span !== undefined || g.link) {
      const inner = g.span ?? g.linkText
      const start = from + (g.link?.startsWith('!') ? 2 : 1)
      inlineSource(inner, start, doc, marks)
      if (g.link?.includes('{{')) embeddedShortcodes(g.link.slice(start - from + inner.length), start + inner.length, marks)
    }
    const attrs = g.codeAttrs ?? g.linkAttrs ?? g.attrs
    if (attrs && (parseAttributes(attrs) || (g.code && /^\{=[\w-]+\}$/.test(attrs)))) {
      markArguments(attrs, end - attrs.length, attrs.startsWith('{=') ? 'cell' : 'attributes', marks)
    }
  }
}

function yamlMarks(source: string) {
  const marks: SourceMark[] = []
  const punctuation = (token: CST.Token) => {
    if (!('source' in token) || token.type === 'space' || token.type === 'newline') return
    const kind = token.type === 'comment' ? 'comment' : 'delimiter'
    marks.push({ from: token.offset, to: token.offset + token.source.length, kind })
  }
  const scalar = (token?: CST.Token | null, role?: SourceKind) => {
    if (!token) return
    if (token.type === 'flow-collection') punctuation(token.start)
    if ('end' in token) token.end?.forEach(punctuation)
    if (token.type !== 'alias' && !CST.isScalar(token)) return
    let from = token.offset
    if (token.type === 'block-scalar') {
      token.props.forEach(punctuation)
      from += token.props.reduce((len, prop) => len + ('source' in prop ? prop.source.length : 0), 0)
    }
    const kind = role ?? (token.type === 'scalar' && literalValue.test(token.source) ? 'value' : 'string')
    marks.push({ from, to: from + token.source.length, kind })
  }
  for (const doc of new Parser().parse(source)) {
    if (doc.type !== 'document') continue
    CST.visit(doc, ({ start, key, sep, value }) => {
      start.forEach(punctuation)
      sep?.forEach(punctuation)
      scalar(key, 'property')
      const label = key && CST.isScalar(key) && CST.resolveAsScalar(key, false, () => undefined).value === 'label'
      scalar(value, label ? 'id' : undefined)
    })
  }
  return marks
}

interface SourceLine { text: string, prefix: number }

function storeLines(cache: Map<number, SourceMark[]>, start: number, lines: SourceLine[], marks: SourceMark[]) {
  marks.sort((a, b) => a.from - b.from)
  let offset = 0, first = 0
  for (const [i, line] of lines.entries()) {
    const end = offset + line.text.length
    const local: SourceMark[] = []
    while (first < marks.length && marks[first].to <= offset) first++
    for (let j = first; j < marks.length && marks[j].from < end; j++) {
      const mark = marks[j]
      const from = Math.max(mark.from, offset), to = Math.min(mark.to, end)
      if (from < to) local.push({ ...mark, from: line.prefix + from - offset, to: line.prefix + to - offset })
    }
    cache.set(start + i, local)
    offset = end + 1
  }
}

function fenceMarks(text: string) {
  const marks: SourceMark[] = []
  const fence = /^(\s*)(`{3,}|~{3,})(\s*)(\{.*)$/.exec(text)
  if (fence) {
    const from = fence[1].length
    marks.push({ from, to: from + fence[2].length, kind: 'delimiter' })
    markArguments(fence[4], from + fence[2].length + fence[3].length, 'cell', marks)
  }
  return marks
}

export class SourceHighlights {
  private blocks = new Map<number, SourceMark[]>()
  private doc: QuartoDocument

  constructor(doc: QuartoDocument) {
    this.doc = doc
    for (const [i, wrapped] of doc.wrappedAttributes) {
      if (i !== wrapped.start) continue
      const lines = doc.lines.slice(i, wrapped.end + 1).map(text => ({ text, prefix: 0 }))
      storeLines(this.blocks, i, lines, this.line(i, wrapped.text))
    }
    for (const [start, { end }] of doc.multilineShortcodes) {
      const lines = doc.lines.slice(start, end + 1).map(text => ({ text, prefix: 0 }))
      const marks: SourceMark[] = []
      markArguments(lines.map(line => line.text).join('\n'), 0, 'shortcode', marks)
      storeLines(this.blocks, start, lines, marks)
    }
  }

  private proseLine(i: number) {
    return i >= 0 && i < this.doc.lines.length && !this.doc.literals.has(i) && !this.doc.attributes.has(i) && !this.doc.tableCaptions.has(i) &&
      !this.doc.multilineShortcodes.has(i) && !/^\s*(?:$|[#>|]|:{3,}|(?:[-*+]|\d+[.)])\s)/.test(this.doc.lines[i])
  }

  private paragraph(i: number) {
    let start = i, end = i
    while (this.proseLine(start - 1)) start--
    while (this.proseLine(end + 1)) end++
    const lines = this.doc.lines.slice(start, end + 1).map(text => ({ text, prefix: 0 }))
    const marks: SourceMark[] = []
    inlineSource(lines.map(line => line.text).join('\n'), 0, this.doc, marks)
    storeLines(this.blocks, start, lines, marks)
    return this.blocks.get(i)!
  }

  private options(cell: CodeCell) {
    const start = cell.start + 1
    const lines = Array.from({ length: cell.bodyStart - start }, (_, i) => {
      const text = this.doc.lines[start + i], match = cellOption.exec(text)
      const body = match?.[2] ?? ''
      return { text: body, prefix: text.length - body.length, marker: match?.[1] }
    })
    storeLines(this.blocks, start, lines, yamlMarks(lines.map(line => line.text).join('\n')))
    for (const [i, line] of lines.entries()) {
      if (line.marker) this.blocks.get(start + i)!.unshift({
        from: line.marker.length - line.marker.trimStart().length, to: line.marker.length, kind: 'delimiter'
      })
    }
  }

  line(i: number, text: string, cell?: CodeCell): SourceMark[] {
    if (cell && i > cell.start && i < cell.bodyStart && !this.blocks.has(i)) this.options(cell)
    const cached = this.blocks.get(i)
    if (cached) return cached
    const marks: SourceMark[] = []
    if (cell) {
      if (i === cell.start) return fenceMarks(text)
      if (i === cell.end) {
        if (this.doc.lines[cell.start].includes('{')) marks.push({ from: text.search(/\S/), to: text.trimEnd().length, kind: 'delimiter' })
        return marks
      }
      const annotation = /(?:#|\/\/|--|%%?|;)\s+(<\d+>)\s*$/.exec(text)
      if (cell.language && annotation) {
        const from = text.lastIndexOf(annotation[1])
        marks.push({ from, to: from + annotation[1].length, kind: 'annotation' })
      }
      if (text.includes('{{') && cell.options.shortcodes !== 'false') embeddedShortcodes(text, 0, marks)
      return marks
    }
    const attrs = this.doc.attributes.get(i)
    const body = attrs ? text.slice(0, attrs.from) : text
    if (attrs) {
      const open = text.indexOf('{', attrs.from)
      markArguments(text.slice(open, text.lastIndexOf('}') + 1), open, 'attributes', marks)
    }
    if (this.doc.literals.has(i)) return marks
    const div = /^( {0,3})(:{3,})\s*(.*?)\s*$/.exec(body)
    if (div) {
      const spec = div[3].replace(/\s+:{3,}$/, '')
      if (spec && !spec.startsWith('{') && !identifier.test(spec.replace(/^\./, ''))) return marks
      const from = div[1].length, end = from + div[2].length
      marks.push({ from, to: end, kind: 'delimiter' })
      if (spec) {
        const start = body.indexOf(spec, end)
        if (spec.startsWith('{')) markArguments(spec, start, 'attributes', marks)
        else marks.push({ from: start, to: start + spec.length, kind: 'class' })
        const tail = /:{3,}\s*$/.exec(body)
        if (tail) marks.push({ from: tail.index, to: body.trimEnd().length, kind: 'delimiter' })
      }
      return marks
    }
    if (this.doc.tableCaptions.has(i)) {
      const caption = /^(Table:|:)/i.exec(text)
      if (caption) marks.push({ from: 0, to: caption[0].length, kind: 'caption' })
    }
    const open = this.doc.headings.has(i) && !attrs ? openBlockAttribute(text) : -1
    if (open >= 0) {
      inlineSource(text.slice(0, open), 0, this.doc, marks)
      markArguments(text.slice(open), open, 'attributes', marks)
      return marks
    }
    if (!marks.length && this.proseLine(i)) return this.paragraph(i)
    inlineSource(body, 0, this.doc, marks)
    return marks
  }
}
