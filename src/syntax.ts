import { attributeList, conditionLabel, exampleIndent, exampleMarker, identifier, inlineMatches, inlineParts, parseAttributes, type Attributes } from './inline.ts'
import { bibliographyPaths, emptyRecord, htmlMetadata, mapping, mergeMetadata, readYaml, scalar, type Metadata, type ProjectContext } from './metadata.ts'
import { multilineShortcode, shortcodeEnd, shortcodeView } from './shortcodes.ts'
import { documentLanguage, label, type Language } from './language.ts'
import { kindName, type ReadingNumbers } from './crossrefs.ts'
import type { CitationLookup } from './citations.ts'

export interface Target {
  id: string
  line: number
  definitionLine: number
  title: string
  explicit: boolean
  dynamicSubfigures?: true
}

export const subfigureParent = (id: string) => /^(fig-.+)-[1-9]\d*$/.exec(id)?.[1]

export function sourceTargets(targets: ReadonlyMap<string, Target[]>, id: string) {
  const exact = targets.get(id)
  if (exact) return exact
  const parent = subfigureParent(id)
  return parent ? targets.get(parent)?.filter(target => target.dynamicSubfigures) ?? [] : []
}

export interface DivBlock {
  start: number
  end: number
  attributes: Attributes
  title: string
  titleLine: number
  caption?: string
  captionLines?: { start: number, end: number }
  kind: string
  children: DivBlock[]
}

export interface CodeCell {
  start: number
  end: number
  bodyStart: number
  language: string
  executable: boolean
  diagram?: 'mermaid' | 'dot'
  options: Record<string, string>
  labelLine?: number
  listingLabelLine?: number
  subcaptions?: string[] | true
}

export interface SourceIssue {
  kind: 'yaml' | 'unclosed-yaml' | 'unclosed-code' | 'unclosed-div' | 'unclosed-math' | 'extra-div'
  line: number
  value?: string
}

export interface QuartoDocument {
  unfinished: boolean
  bodyStart: number
  sourceIssues: SourceIssue[]
  yamlReferences: { id: string, line: number, nocite: boolean }[]
  lines: string[]
  metadata: Metadata
  defaults: Metadata
  language: Language
  numbering?: ReadingNumbers
  equations: Map<number, number>
  variables: Metadata
  projectRoot?: string
  bibliographies: string[]
  citation?: CitationLookup
  crossrefKinds: Set<string>
  exampleLabels: Set<string>
  targets: Map<string, Target[]>
  divs: Map<number, DivBlock>
  roots: DivBlock[]
  fences: CodeCell[]
  cells: Map<number, CodeCell>
  literals: Set<number>
  attributes: Map<number, { from: number, data: Attributes }>
  headings: Map<number, { text: string, level: number }>
  images: Map<number, { caption: string, attributes?: Attributes }>
  tableCaptions: Map<number, string>
  tableHeaders: Map<number, number | null>
  multilineShortcodes: Map<number, { source: string, end: number }>
  includes: { path: string, line: number, code: boolean }[]
  wrappedAttributes: Map<number, { start: number, end: number, text: string }>
}

export const cellOption = /^(\s*(?:#|\/\/|--|%%?|;)\|) ?(.*)$/

export function proseLine(doc: QuartoDocument, i: number) {
  return i >= 0 && i < doc.lines.length && !doc.literals.has(i) && !doc.attributes.has(i) && !doc.tableCaptions.has(i) &&
    !doc.multilineShortcodes.has(i) && !/^\s*(?:$|[#>|]|:{3,}|(?:[-*+]|\d+[.)])\s)/.test(doc.lines[i])
}
const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/
const trailing = new RegExp('(' + attributeList.source + ')\\s*#*\\s*$', 'u')
const tableRule = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
const listMarker = /^( {0,3})(?:[-+*]|\d+[.)]|\((?:\d+|[a-z]|[ivxlcdm]+|#)\)|(?:[a-z]|[ivxlcdm]+|#)[.)])([ \t]+)/i
const theoremKinds = new Set(['thm', 'lem', 'cor', 'prp', 'cnj', 'def', 'exm', 'exr', 'sol', 'rem'])
const nocite = new Set(['nocite'])
const cellCaptions = new Set(['fig-cap', 'fig-subcap', 'tbl-cap', 'lst-cap'])

function listContent(lines: string[], start: number) {
  const first = lines[start], trimmed = first.trimStart(), leading = first.length - trimmed.length
  if (leading > 3 || first.startsWith('\t')) return
  const example = exampleMarker.exec(trimmed)
  const footnote = /^\[\^[^\]\s]+\]:[ \t]*/.exec(trimmed)
  const definition = /^[:~][ \t]+/.exec(trimmed)
  if (definition && trimmed[0] === ':') {
    let before = start - 1, after = start + 1
    while (before >= 0 && !lines[before].trim()) before--
    while (after < lines.length && !lines[after].trim()) after++
    if (trimmed.includes('#tbl-') || lines[before]?.includes('|') || lines[after]?.includes('|')) return
  }
  const marker = example ?? footnote ?? definition ?? listMarker.exec(first)
  if (!marker) return
  const prefix = (example || footnote || definition ? leading : 0) + marker[0].length
  let indent = leading + (example ? exampleIndent(first.slice(prefix), lines[start + 1] ?? '', prefix, leading) : 4)
  if (!example && !footnote && !definition) {
    indent = 0
    for (const char of marker[0]) indent += char === '\t' ? 4 - indent % 4 : 1
  }
  const content = [first.slice(prefix)]
  let end = start
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    let pos = 0, column = 0
    while (column < indent && (line[pos] === ' ' || line[pos] === '\t')) {
      column += line[pos++] === '\t' ? 4 - column % 4 : 1
    }
    if (column < indent) break
    while (content.length < i - start) content.push('')
    content.push(' '.repeat(column - indent) + line.slice(pos))
    end = i
  }
  return { end, content, example: example?.[1] ?? example?.[2] }
}

export function endAttributes(text: string) {
  if (!text.includes('{') || !text.includes('}')) return undefined
  const match = trailing.exec(text)
  if (!match) return
  let start = match.index
  while (start && text[start - 1] === '\\') start--
  if ((match.index - start) % 2) return
  const data = parseAttributes(match[1])
  if (data) return { from: text.slice(0, match.index).trimEnd().length, data }
}

export function openBlockAttribute(text: string) {
  if (!text.includes('{') || !/^ {0,3}(?:#{1,6}\s|:{3,})/.test(text)) return -1
  const match = /(^|[^\\$])\{(?=\s*(?:[#.-]|[\w:-]+=|$))[^{}`]*$/.exec(text)
  return match ? match.index + match[1].length : -1
}

export function wrappedBlockAttributes(lines: string[], start: number) {
  const open = openBlockAttribute(lines[start])
  if (open < 0) return
  for (let end = start + 1; end < lines.length; end++) {
    const next = lines[end]
    if (!next.trim() || /^\s*(?:#{1,6}\s|:{3,}|`{3,}|~{3,})/.test(next)) break
    if (!/\}\s*(?:#+|:{3,})?\s*$/.test(next)) continue
    const text = lines.slice(start, end + 1).join(' ')
    const attrs = endAttributes(text.replace(/\s+:{3,}\s*$/, ''))
    if (attrs && text.indexOf('{', attrs.from) === open) return { start, end, text }
    break
  }
}

function blockKind(attrs: Attributes): string {
  const callout = attrs.classes.find(c => /^callout-(note|tip|important|caution|warning)$/.test(c))
  if (callout) return callout
  const prefix = attrs.id.split('-')[0]
  if (theoremKinds.has(prefix)) return 'theorem'
  return attrs.classes.find(c => ['panel-tabset', 'columns', 'column', 'proof', 'solution', 'remark', 'list-table',
    'content-visible', 'content-hidden', 'notes'].includes(c)) ?? 'div'
}

export function blockTitle(block: DivBlock, language?: Language): string {
  if (block.title) return block.title
  const condition = conditionLabel(block.attributes, language)
  if (condition) return condition
  const kinds: Record<string, string> = {
    'callout-note': 'nte', 'callout-tip': 'tip', 'callout-important': 'imp',
    'callout-warning': 'wrn', 'callout-caution': 'cau', proof: 'prf', solution: 'sol', remark: 'rem', notes: 'notes'
  }
  const prefix = block.attributes.id.split('-')[0]
  return kindName(kinds[block.kind] ?? prefix, language) ?? ''
}

function floatCaption(block: DivBlock, lines: string[], doc: QuartoDocument) {
  const list = block.kind === 'list-table'
  const prefix = block.attributes.id.split('-')[0]
  if (!list && !['fig', 'tbl', 'lst'].includes(prefix) && !doc.crossrefKinds.has(prefix)) return
  let start = (doc.wrappedAttributes.get(block.start)?.end ?? block.start) + 1, end = block.end - 1
  while (start <= end && !lines[start].trim()) start++
  while (start <= end && !lines[end].trim()) end--
  if (start >= end) return
  if (list) {
    let last = start
    while (last < end && lines[last + 1].trim() && !/^\s*[-*+]\s/.test(lines[last + 1])) last++
    end = last
  } else {
    let first = end
    while (first > start && lines[first - 1].trim() && !/^\s*:{3,}/.test(lines[first - 1])) first--
    start = first
  }
  if (doc.literals.has(start) || doc.images.has(start) || doc.headings.has(start) || /^\s*(?:[|<>:]|[-*+]\s|!\[)/.test(lines[start])) return
  block.captionLines = { start, end }
  return lines.slice(start, end + 1).map(line => line.trim()).join(' ')
}

function autoIdentifier(heading: string) {
  return heading.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, '')
    .toLowerCase().replace(/[^\p{L}\p{M}\p{N}_.\s-]/gu, '').trim().replace(/\s+/g, '-')
    .replace(/^[^\p{L}]+/u, '') || 'section'
}

function imageCaption(line: string) {
  let body = line.trim()
  if (body.startsWith('[![')) {
    const link = /^\[(.+)\]\((?:\\.|[^()\\]|\([^()]*\))*\)$/.exec(body)
    if (!link) return
    body = link[1]
  }
  return /^!\[((?:\\.|[^\]\\])*)\](?:\((?:\\.|[^()\\]|\([^()]*\))*\)|\[[^\]]*\])$/.exec(body)?.[1]
}

export function parseDocument(source: string, project?: ProjectContext, path = ''): QuartoDocument {
  return scanDocument(source, true, project, path)
}

export function formattingStructure(source: string): {
  unfinished: boolean, literals: Set<number>, divs: ReadonlyMap<number, Pick<DivBlock, 'start' | 'end'>>
} {
  return scanDocument(source, false)
}

function scanDocument(source: string, indexContent: boolean, project?: ProjectContext, path = '', frontmatter = true): QuartoDocument {
  const lines = source.split(/\r\n?|\n/)
  const front = frontmatter && lines[0]?.replace(/^\uFEFF/, '').trimEnd() === '---' ? lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(line)) : -1
  const sourceIssues: SourceIssue[] = []
  const yamlReferences: QuartoDocument['yamlReferences'] = []
  const fields = (keys: ReadonlySet<string>, lineAt: (line: number) => number) => ({
    keys, read(key: string, text: string, line: number) {
      let newline = text.indexOf('\n')
      for (const { match } of inlineMatches(text)) {
        const id = match.groups!.id ?? match.groups!.bracedId
        if (!id) continue
        while (newline >= 0 && newline < match.index) { line++; newline = text.indexOf('\n', newline + 1) }
        yamlReferences.push({ id, line: lineAt(line), nocite: key === 'nocite' })
      }
    }
  })
  const local = indexContent && front >= 0 ? readYaml(lines.slice(1, front).join('\n'), (line, value) => {
    sourceIssues.push({ kind: 'yaml', line: Math.min(line + 1, front), value })
  }, fields(nocite, line => line + 1)) : {}
  const metadata = project ? mergeMetadata(project.metadata, local) : local
  const localHtml = htmlMetadata(local)
  const html = mergeMetadata(htmlMetadata(project?.metadata), localHtml)
  const defaults = { ...metadata, ...html }
  const language = documentLanguage(defaults.lang)
  const custom = mapping(metadata.crossref).custom
  const bibliography = local.bibliography, formatBibliography = localHtml.bibliography
  const inherited = bibliography === undefined || formatBibliography !== undefined ? project?.bibliographies ?? [] : []
  const bibliographies = [...inherited, ...bibliographyPaths(bibliography, path, project?.root),
    ...bibliographyPaths(formatBibliography, path, project?.root)]
  const doc: QuartoDocument = {
    unfinished: false, bodyStart: front + 1, sourceIssues, yamlReferences, lines, metadata, defaults, language, equations: new Map(), variables: project?.variables ?? {}, projectRoot: project?.root,
    bibliographies: [...new Set(bibliographies)],
    crossrefKinds: new Set(Array.isArray(custom) ? custom.map(type => mapping(type).key).filter((key): key is string => typeof key === 'string') : []),
    targets: new Map(), exampleLabels: new Set(), divs: new Map(), roots: [], fences: [], cells: new Map(), literals: new Set(),
    attributes: new Map(), headings: new Map(), images: new Map(), tableCaptions: new Map(), tableHeaders: new Map(),
    multilineShortcodes: new Map(), includes: [], wrappedAttributes: new Map()
  }
  const pending: DivBlock[] = []
  const recordInclude = (source: string, line: number, code: boolean) => {
    if (!indexContent || !/^\{\{<\s*include\s/.test(source) || shortcodeEnd(source, 0) !== source.length) return
    const view = shortcodeView(source, doc)
    if (view.resource === 'include' && view.path) doc.includes.push({ path: view.path, line, code })
  }
  const nextSuffix = new Map<string, number>()
  const bookmark = (id: string, line: number, title: string, explicit = true, definitionLine = line) => {
    if (!id) return
    const wrapped = doc.wrappedAttributes.get(line)
    if (wrapped && explicit) {
      for (let i = line; i <= wrapped.end; i++) if (lines[i].includes('#' + id)) { definitionLine = i; break }
    }
    const target: Target = { id, line, title, explicit, definitionLine }
    const existing = doc.targets.get(id)
    if (existing) existing.push(target)
    else doc.targets.set(id, [target])
    return target
  }
  let code: { marker: string, cell: CodeCell, optionsOpen: boolean, optionLines: { line: number, text: string }[] } | undefined
  const finishOptions = () => {
    if (!code?.optionsOpen) return
    code.optionsOpen = false
    if (!code.optionLines.length) return
    const optionLines = code.optionLines
    const options = readYaml(optionLines.map(option => option.text).join('\n'), (line, value) => {
      sourceIssues.push({ kind: 'yaml', line: optionLines[Math.min(line, optionLines.length - 1)].line, value })
    }, indexContent ? fields(cellCaptions, line => optionLines[line].line) : undefined)
    if (options.label !== undefined) code.cell.labelLine = optionLines.find(option => /^(?:label|"label"|'label')\s*:/.test(option.text.trimStart()))?.line
    if (options['lst-label'] !== undefined) code.cell.listingLabelLine = optionLines.find(option => /^(?:lst-label|"lst-label"|'lst-label')\s*:/.test(option.text.trimStart()))?.line
    const captions = options['fig-subcap']
    if (captions === true) code.cell.subcaptions = true
    else if (Array.isArray(captions)) code.cell.subcaptions = captions.map(caption => scalar(caption) ?? '')
    for (const [key, value] of Object.entries(options)) {
      const text = scalar(value)
      if (text !== undefined) code.cell.options[key] = text
    }
  }
  let math = -1
  let firstContent = -1
  let rawEnd: RegExp | undefined
  for (let i = 0; i < lines.length; i++) {
    let text = lines[i]
    if (i <= front || doc.wrappedAttributes.has(i)) {
      doc.literals.add(i)
      continue
    }
    if (code) {
      doc.literals.add(i)
      const closing = text.trimEnd().replace(/^ {0,3}/, '')
      if (closing.startsWith(code.marker) && /^(?:`+|~+)$/.test(closing)) {
        finishOptions()
        code.cell.end = i
        code = undefined
      } else if (code.optionsOpen) {
        const m = cellOption.exec(text)
        if (m) {
          code.optionLines.push({ line: i, text: m[2] })
          code.cell.bodyStart = i + 1
        } else if (text.trim()) finishOptions()
      }
      if (code && code.cell.options.shortcodes !== 'false' && text.includes('{{<')) recordInclude(text.trim(), i, true)
      continue
    }
    if (math >= 0) {
      doc.literals.add(i)
      if (!/(?:^|[^\\])(?:\\\\)*\$\$\s*(?:\{[^{}]*\})?\s*$/.test(text)) continue
      const attrs = endAttributes(text)
      doc.equations.set(i, math)
      if (attrs) {
        doc.attributes.set(i, attrs)
        bookmark(attrs.data.id, math, label('公式', 'Equation', language), true, i)
      }
      math = -1
      continue
    }
    if (!rawEnd) {
      const raw = /^ {0,3}<(script|style|pre|textarea)(?:\s|>)/i.exec(text)
      if (raw) rawEnd = new RegExp('</' + raw[1] + '\\s*>', 'i')
      else if (/^ {0,3}<!--/.test(text)) rawEnd = /-->/
    }
    if (rawEnd) {
      doc.literals.add(i)
      if (rawEnd.test(text)) rawEnd = undefined
      continue
    }
    if (firstContent < 0 && text.trim()) firstContent = i
    if (indexContent) {
      const start = i, item = listContent(lines, i)
      let content: string | undefined
      if (item) {
        if (item.example) doc.exampleLabels.add(item.example)
        i = item.end
        content = item.content.join('\n')
      } else if (/^ {0,3}>/.test(text)) {
        while (i + 1 < lines.length && /^ {0,3}>/.test(lines[i + 1])) i++
        content = lines.slice(start, i + 1).join('\n').replace(/^ {0,3}>[ \t]?/gm, '')
      }
      if (content !== undefined) {
        if (!/[{<@]|\$\$|:{3}|`{3}|~{3}|^(?: {4}|\t)/m.test(content)) continue
        const inner = scanDocument(content, true, project, path, false)
        for (const targets of inner.targets.values()) for (const target of targets) if (target.explicit) {
          const nested = bookmark(target.id, start + target.line, target.title, true, start + target.definitionLine)
          if (nested && target.dynamicSubfigures) nested.dynamicSubfigures = true
        }
        for (const example of inner.exampleLabels) doc.exampleLabels.add(example)
        for (const line of inner.literals) doc.literals.add(start + line)
        for (const ref of inner.yamlReferences) yamlReferences.push({ ...ref, line: start + ref.line })
        for (const include of inner.includes) if (lines[start + include.line].trimStart().startsWith('{{<')) {
          doc.includes.push({ ...include, line: start + include.line })
        }
        for (const [line, shortcode] of inner.multilineShortcodes) doc.multilineShortcodes.set(start + line, { source: shortcode.source, end: start + shortcode.end })
        for (const issue of inner.sourceIssues) sourceIssues.push({ ...issue, line: start + issue.line })
        continue
      }
    }
    const opener = fence.exec(text)
    if (opener && (opener[1][0] !== '`' || !opener[2].includes('`'))) {
      doc.literals.add(i)
      const info = opener[2].trim()
      const attrs = info.startsWith('{') ? parseAttributes(info) : null
      const spec = /^\{\s*\.?([a-zA-Z][\w+#.-]*)(?:[,\s]+([^}]*))?\}$/.exec(info)
      const engine = /^\{\s*([a-zA-Z][\w+#.-]*)(?:[,\s]|\})/.exec(info)?.[1].toLowerCase()
      const raw = /^\{=([\w-]+)\}$/.exec(info)
      const language = (attrs?.classes[0] ?? spec?.[1] ?? raw?.[1] ?? '').toLowerCase()
      const cell: CodeCell = { start: i, end: lines.length, bodyStart: i + 1, executable: !!engine,
        language: language || (/^[\w+#.-]+$/.test(info) ? info.toLowerCase() : ''), options: emptyRecord<string>() }
      if (engine === 'mermaid' || engine === 'dot') cell.diagram = engine
      if (attrs?.id) cell.options.label = attrs.id
      if (attrs) Object.assign(cell.options, attrs.values)
      if (spec && !attrs) {
        const label = spec[2]?.match(/^(#?[\w-]+)(?=\s*,|\s*$|\s+[.#])/)
        if (label) cell.options.label = label[1].replace(/^#/, '')
      }
      if (language || attrs?.id) doc.cells.set(i, cell)
      doc.fences.push(cell)
      code = { marker: opener[1], cell, optionsOpen: !!engine, optionLines: [] }
      continue
    }
    const displayMath = /^ {0,3}\$\$(?!\$)/.exec(text)
    if (displayMath && !/(?:^|[^\\])(?:\\\\)*\$\$/.test(text.slice(displayMath[0].length))) {
      doc.literals.add(i)
      math = i
      continue
    }
    if (/^(?: {4}|\t)/.test(text)) { doc.literals.add(i); continue }
    if (/^ {0,3}\{\{\{?</.test(text)) {
      const shortcode = multilineShortcode(lines, i)
      recordInclude(shortcode?.source ?? text.trim(), i, false)
      if (shortcode) {
        doc.multilineShortcodes.set(i, shortcode)
        while (i < shortcode.end) doc.literals.add(++i)
        continue
      }
    }
    const wrapped = wrappedBlockAttributes(lines, i)
    if (wrapped) {
      for (let line = i; line <= wrapped.end; line++) doc.wrappedAttributes.set(line, wrapped)
      text = wrapped.text
    }
    const div = /^ {0,3}(:{3,})\s*(.*?)\s*$/.exec(text)
    if (div) {
      if (!div[2]) {
        const block = pending.pop()
        if (block) {
          block.end = i
          if (indexContent) block.caption = floatCaption(block, lines, doc)
          doc.divs.set(block.start, block)
          const parent = pending[pending.length - 1]
          if (parent) parent.children.push(block)
          else doc.roots.push(block)
          bookmark(block.attributes.id, block.start, block.caption ?? blockTitle(block, language))
        } else sourceIssues.push({ kind: 'extra-div', line: i })
        continue
      }
      const spec = div[2].replace(/\s+:{3,}$/, '')
      const attrs = /^[{.]/.test(spec) ? parseAttributes(spec) : identifier.test(spec) ? parseAttributes('.' + spec) : null
      if (attrs) {
        pending.push({ start: i, end: i, attributes: attrs, kind: blockKind(attrs),
          title: attrs.values.title ?? '', titleLine: -1, children: [] })
        firstContent = -1
      }
      continue
    }
    if (!indexContent && !/^ {0,3}\$\$/.test(text)) continue
    const parts = /[\])`]\{/.test(text) ? inlineParts(text, doc.targets, doc.crossrefKinds) : []
    const last = parts[parts.length - 1]
    const trailingInline = last?.attributes && last.to === text.trimEnd().length
    let attrs = endAttributes(text)
    if (trailingInline && last.from > 0 && /^ {0,3}#{1,6}\s/.test(text)) attrs = undefined
    const body = attrs ? text.slice(0, attrs.from) : text
    if (displayMath && /^ {0,3}\$\$.+\$\$\s*$/.test(body)) {
      doc.literals.add(i)
      doc.equations.set(i, i)
      if (attrs) {
        doc.attributes.set(i, attrs)
        bookmark(attrs.data.id, i, label('公式', 'Equation', language))
      }
      continue
    }
    const atx = /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(body)
    const underline = !atx && body.trim() && /^ {0,3}(=+|-+)[ \t]*$/.exec(lines[i + 1] ?? '')
    const heading = atx ? { text: atx[2], level: atx[1].length } :
      underline && !/^\s*(?:[<>|]|!\[|[:=-]{3})/.test(body) ? { text: body.trim(), level: underline[1][0] === '=' ? 1 : 2 } : undefined
    const captionText = imageCaption(body)
    const caption = /^(?:Table:|:)\s+(.+)$/i.exec(body)
    if (i > 0 && text.includes('|') && tableRule.test(text) && lines[i - 1].includes('|') && !doc.tableHeaders.has(i - 1)) {
      doc.tableHeaders.set(i - 1, null)
    }
    if (caption) {
      let before = i - 1, after = i + 1
      while (before >= 0 && !lines[before].trim()) before--
      while (after < lines.length && !lines[after].trim()) after++
      let header = before
      while (header >= 0 && lines[header].includes('|') && !doc.tableHeaders.has(header)) header--
      if (!doc.tableHeaders.has(header) && lines[after]?.includes('|') && tableRule.test(lines[after + 1] ?? '')) header = after
      if (doc.tableHeaders.has(header) || header === after) {
        doc.tableHeaders.set(header, i)
        doc.tableCaptions.set(i, caption[1])
      } else if (attrs?.data.id.startsWith('tbl-')) doc.tableCaptions.set(i, caption[1])
    }
    if (captionText !== undefined) doc.images.set(i, { caption: captionText, attributes: attrs?.data })
    if (heading) {
      const label = heading.text
      doc.headings.set(i, heading)
      const parent = pending[pending.length - 1]
      if (parent && !parent.title && parent.titleLine === -1 &&
        (parent.kind.startsWith('callout-') || parent.kind === 'theorem') &&
        firstContent === i) {
        parent.title = label
        parent.titleLine = i
      }
      if (!attrs?.data.id) {
        const base = autoIdentifier(label)
        let suffix = nextSuffix.get(base) ?? 0
        while (doc.targets.has(suffix ? base + '-' + suffix : base)) suffix++
        nextSuffix.set(base, suffix + 1)
        bookmark(suffix ? base + '-' + suffix : base, i, label, false)
      }
    }
    const blockAttrs = heading || captionText !== undefined || doc.tableCaptions.has(i) ? attrs : undefined
    if (blockAttrs) {
      doc.attributes.set(i, blockAttrs)
      bookmark(blockAttrs.data.id, i, heading?.text ?? captionText ?? doc.tableCaptions.get(i) ?? body.trim().slice(0, 100))
    }
    for (const part of parts) {
      if (part.attributes?.id && !(blockAttrs && part.to === text.trimEnd().length && blockAttrs.data.id === part.attributes.id)) {
        bookmark(part.attributes.id, i, part.text)
      }
    }
  }
  finishOptions()
  const unclosedYaml = frontmatter && front < 0 && /^\uFEFF?---[ \t]*$/.test(lines[0])
  doc.unfinished = !!(code || pending.length || math >= 0 || rawEnd || unclosedYaml)
  if (unclosedYaml) sourceIssues.push({ kind: 'unclosed-yaml', line: 0 })
  if (code) sourceIssues.push({ kind: 'unclosed-code', line: code.cell.start })
  for (const block of pending) sourceIssues.push({ kind: 'unclosed-div', line: block.start })
  if (math >= 0) sourceIssues.push({ kind: 'unclosed-math', line: math })
  for (const cell of doc.cells.values()) {
    const target = bookmark(cell.options.label, cell.start, cell.options['fig-cap'] ?? cell.options['tbl-cap'] ?? cell.options['lst-cap'] ?? cell.language, true, cell.labelLine)
    if (target?.id.startsWith('fig-') && cell.subcaptions) {
      if (cell.subcaptions === true) target.dynamicSubfigures = true
      else cell.subcaptions.forEach((caption, i) => bookmark(target.id + '-' + (i + 1), cell.start, caption, true, cell.labelLine))
    }
    if (cell.executable) bookmark(cell.options['lst-label'], cell.start, cell.options['lst-cap'] ?? cell.language, true, cell.listingLabelLine)
  }
  return doc
}
