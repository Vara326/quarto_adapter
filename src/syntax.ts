import { identifier, inlineParts, parseAttributes, type Attributes } from './inline.ts'

export interface Target {
  id: string
  line: number
  title: string
  explicit: boolean
}

export interface DivBlock {
  start: number
  end: number
  attributes: Attributes
  title: string
  titleLine: number
  kind: string
  children: DivBlock[]
}

export interface CodeCell {
  start: number
  end: number
  language: string
  options: Record<string, string>
}

export interface QuartoDocument {
  targets: Map<string, Target[]>
  divs: Map<number, DivBlock>
  roots: DivBlock[]
  cells: Map<number, CodeCell>
  literals: Set<number>
  attributes: Map<number, { from: number, data: Attributes }>
  headings: Map<number, { text: string, level: number }>
  images: Map<number, { caption: string, attributes?: Attributes }>
  tableCaptions: Map<number, string>
}

const option = /^\s*(?:#|\/\/|--|%|;)\|\s*([\w-]+):\s*(.*?)\s*$/
const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/
const trailing = /\s*(\{(?:[^{}"'\n]|"[^"\n]*"|'[^'\n]*')+\})\s*#*\s*$/u
const theoremKinds: Record<string, string> = {
  thm: '定理', lem: '引理', cor: '推论', prp: '命题', cnj: '猜想',
  def: '定义', exm: '例', exr: '练习', sol: '解答', rem: '说明'
}

export function endAttributes(text: string) {
  if (!text.includes('{') || !text.includes('}')) return undefined
  const match = trailing.exec(text)
  const data = match && parseAttributes(match[1])
  return match && data ? { from: match.index, data } : undefined
}

function blockKind(attrs: Attributes): string {
  const callout = attrs.classes.find(c => /^callout-(note|tip|important|caution|warning)$/.test(c))
  if (callout) return callout
  const prefix = attrs.id.split('-')[0]
  if (Object.hasOwn(theoremKinds, prefix)) return 'theorem'
  return attrs.classes.find(c => ['panel-tabset', 'columns', 'column', 'proof', 'solution', 'remark'].includes(c)) ?? 'div'
}

export function blockTitle(block: DivBlock): string {
  if (block.title) return block.title
  const titles: Record<string, string> = {
    'callout-note': '注', 'callout-tip': '提示', 'callout-important': '重要',
    'callout-warning': '警告', 'callout-caution': '注意', proof: '证明', solution: '解答', remark: '说明'
  }
  const prefix = block.attributes.id.split('-')[0]
  return titles[block.kind] ?? (Object.hasOwn(theoremKinds, prefix) ? theoremKinds[prefix] : '')
}

function plainValue(value: string) {
  return value.replace(/^(["'])(.*)\1$/, '$2')
}

function autoIdentifier(heading: string) {
  return heading.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, '')
    .toLowerCase().replace(/[^\p{L}\p{M}\p{N}_.\s-]/gu, '').trim().replace(/\s+/g, '-')
    .replace(/^[^\p{L}]+/u, '') || 'section'
}

export function parseDocument(source: string): QuartoDocument {
  const lines = source.split(/\r\n?|\n/)
  const doc: QuartoDocument = {
    targets: new Map(), divs: new Map(), roots: [], cells: new Map(), literals: new Set(),
    attributes: new Map(), headings: new Map(), images: new Map(), tableCaptions: new Map()
  }
  const pending: DivBlock[] = []
  const nextSuffix = new Map<string, number>()
  const bookmark = (id: string, line: number, title: string, explicit = true) => {
    if (!id) return
    const target = { id, line, title, explicit }
    const existing = doc.targets.get(id)
    if (existing) existing.push(target)
    else doc.targets.set(id, [target])
  }
  let code: { marker: string, cell: CodeCell, optionsOpen: boolean } | undefined
  let math = -1
  let firstContent = -1
  let rawEnd: RegExp | undefined
  let yaml = lines[0]?.replace(/^\uFEFF/, '').trimEnd() === '---' && lines.some((line, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(line))
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]
    if (yaml) {
      doc.literals.add(i)
      if (i > 0 && /^(---|\.\.\.)\s*$/.test(text)) yaml = false
      continue
    }
    if (code) {
      doc.literals.add(i)
      const closing = text.trimEnd().replace(/^ {0,3}/, '')
      if (closing.startsWith(code.marker) && /^(?:`+|~+)$/.test(closing)) {
        code.cell.end = i
        code = undefined
      } else if (code.optionsOpen) {
        const m = option.exec(text)
        if (m) {
          code.cell.options[m[1]] = plainValue(m[2])
        } else if (text.trim() && !/^\s*(?:#|\/\/|--|%|;)\|/.test(text)) code.optionsOpen = false
      }
      continue
    }
    if (math >= 0) {
      doc.literals.add(i)
      if (!/^\s*\$\$(?:\s*\{[^{}]*\})?\s*$/.test(text)) continue
      const attrs = endAttributes(text)
      if (attrs) {
        doc.attributes.set(i, attrs)
        bookmark(attrs.data.id, math, '公式')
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
    const opener = fence.exec(text)
    if (opener) {
      doc.literals.add(i)
      const info = opener[2].trim()
      const attrs = info.startsWith('{') ? parseAttributes(info) : null
      const spec = /^\{\s*\.?([a-zA-Z][\w+#.-]*)(?:[,\s]+([^}]*))?\}$/.exec(info)
      const language = (attrs?.classes[0] ?? spec?.[1] ?? '').toLowerCase()
      const cell: CodeCell = { start: i, end: lines.length, language, options: Object.create(null) }
      if (attrs?.id) cell.options.label = attrs.id
      if (attrs) Object.assign(cell.options, attrs.values)
      if (spec && !attrs) {
        const label = spec[2]?.match(/^(#?[\w-]+)(?=\s*,|\s*$|\s+[.#])/)
        if (label) cell.options.label = label[1].replace(/^#/, '')
      }
      if (language || attrs?.id) doc.cells.set(i, cell)
      code = { marker: opener[1], cell, optionsOpen: !!language }
      continue
    }
    if (/^ {0,3}\$\$\s*$/.test(text)) {
      doc.literals.add(i)
      math = i
      continue
    }
    if (/^(?: {4}|\t)/.test(text)) { doc.literals.add(i); continue }
    const div = /^ {0,3}(:{3,})\s*(.*?)\s*$/.exec(text)
    if (div) {
      if (!div[2]) {
        const block = pending.pop()
        if (block) {
          block.end = i
          doc.divs.set(block.start, block)
          const parent = pending.at(-1)
          if (parent) parent.children.push(block)
          else doc.roots.push(block)
          bookmark(block.attributes.id, block.start, blockTitle(block))
        }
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
    const attrs = endAttributes(text)
    const body = attrs ? text.slice(0, attrs.from) : text
    if (attrs && /^ {0,3}\$\$.+\$\$\s*$/.test(body)) {
      doc.literals.add(i)
      doc.attributes.set(i, attrs)
      bookmark(attrs.data.id, i, '公式')
      continue
    }
    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(body)
    const image = /^ {0,3}!\[((?:\\.|[^\]\\])*)\](?:\(.+\)|\[[^\]]*\])\s*$/.exec(body)
    const caption = /^(?:Table:|:)\s+(.+)$/i.exec(body)
    if (caption) {
      let before = i - 1, after = i + 1
      while (before >= 0 && !lines[before].trim()) before--
      while (after < lines.length && !lines[after].trim()) after++
      if (lines[before]?.includes('|') || lines[after]?.includes('|') || attrs?.data.id.startsWith('tbl-')) doc.tableCaptions.set(i, caption[1])
    }
    if (image) doc.images.set(i, { caption: image[1], attributes: attrs?.data })
    if (heading) {
      const label = heading[2]
      doc.headings.set(i, { text: label, level: heading[1].length })
      const parent = pending.at(-1)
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
    if (attrs) {
      doc.attributes.set(i, attrs)
      bookmark(attrs.data.id, i, heading?.[2] ?? image?.[1] ?? body.trim().slice(0, 100))
    }
    if (text.includes(']{') || text.includes('){')) for (const part of inlineParts(text, doc.targets)) {
      if (part.attributes?.id && !(part.to === text.trimEnd().length && attrs?.data.id === part.attributes.id)) {
        bookmark(part.attributes.id, i, part.text)
      }
    }
  }
  for (const cell of doc.cells.values()) {
    bookmark(cell.options.label, cell.start, cell.options['fig-cap'] ?? cell.options['tbl-cap'] ?? cell.options['lst-cap'] ?? cell.language)
  }
  return doc
}
