import { attributeList, conditionLabel, identifier, inlineParts, parseAttributes, type Attributes } from './inline.ts'
import { bibliographyPaths, emptyRecord, mapping, mergeMetadata, readYaml, scalar, type Metadata, type ProjectContext } from './metadata.ts'
import { multilineShortcode } from './shortcodes.ts'
import { documentLanguage, label, type Language } from './language.ts'
import { kindName, type ReadingNumbers } from './crossrefs.ts'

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
}

export interface QuartoDocument {
  unfinished: boolean
  lines: string[]
  metadata: Metadata
  defaults: Metadata
  language: Language
  numbering?: ReadingNumbers
  equations: Map<number, number>
  variables: Metadata
  projectRoot?: string
  bibliographies: string[]
  crossrefKinds: Set<string>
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
  wrappedAttributes: Map<number, { start: number, end: number, text: string }>
}

export const cellOption = /^(\s*(?:#|\/\/|--|%%?|;)\|) ?(.*)$/
const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/
const trailing = new RegExp('\\s*(' + attributeList.source + ')\\s*#*\\s*$', 'u')
const tableRule = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
const theoremKinds = new Set(['thm', 'lem', 'cor', 'prp', 'cnj', 'def', 'exm', 'exr', 'sol', 'rem'])

export function endAttributes(text: string) {
  if (!text.includes('{') || !text.includes('}')) return undefined
  const match = trailing.exec(text)
  const data = match && parseAttributes(match[1])
  return match && data ? { from: match.index, data } : undefined
}

export function openBlockAttribute(text: string) {
  if (!text.includes('{') || !/^ {0,3}(?:#{1,6}\s|:{3,})/.test(text)) return -1
  const match = /(^|[^\\$])\{(?=\s*(?:[#.-]|[\w:-]+=|$))[^{}`]*$/.exec(text)
  return match ? match.index + match[1].length : -1
}

function wrappedBlockAttributes(lines: string[], start: number) {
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

function scanDocument(source: string, indexContent: boolean, project?: ProjectContext, path = ''): QuartoDocument {
  const lines = source.split(/\r\n?|\n/)
  const front = lines[0]?.replace(/^\uFEFF/, '').trimEnd() === '---' ? lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(line)) : -1
  const local = indexContent && front >= 0 ? readYaml(lines.slice(1, front).join('\n')) : {}
  const metadata = project ? mergeMetadata(project.metadata, local) : local
  const html = mergeMetadata(mapping(mapping(project?.metadata.format).html), mapping(mapping(local.format).html))
  const defaults = { ...metadata, ...html }
  const language = documentLanguage(defaults.lang)
  const custom = mapping(metadata.crossref).custom
  const doc: QuartoDocument = {
    unfinished: false, lines, metadata, defaults, language, equations: new Map(), variables: project?.variables ?? {}, projectRoot: project?.root,
    bibliographies: [...new Set([...(project?.bibliographies ?? []), ...bibliographyPaths(local.bibliography, path, project?.root)])],
    crossrefKinds: new Set(Array.isArray(custom) ? custom.map(type => mapping(type).key).filter((key): key is string => typeof key === 'string') : []),
    targets: new Map(), divs: new Map(), roots: [], fences: [], cells: new Map(), literals: new Set(),
    attributes: new Map(), headings: new Map(), images: new Map(), tableCaptions: new Map(), tableHeaders: new Map(),
    multilineShortcodes: new Map(), wrappedAttributes: new Map()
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
  let code: { marker: string, cell: CodeCell, optionsOpen: boolean, optionLines: string[] } | undefined
  const finishOptions = () => {
    if (!code?.optionsOpen) return
    code.optionsOpen = false
    if (!code.optionLines.length) return
    for (const [key, value] of Object.entries(readYaml(code.optionLines.join('\n')))) {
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
          code.optionLines.push(m[2])
          code.cell.bodyStart = i + 1
        } else if (text.trim()) finishOptions()
      }
      continue
    }
    if (math >= 0) {
      doc.literals.add(i)
      if (!/(?:^|[^\\])(?:\\\\)*\$\$\s*(?:\{[^{}]*\})?\s*$/.test(text)) continue
      const attrs = endAttributes(text)
      doc.equations.set(i, math)
      if (attrs) {
        doc.attributes.set(i, attrs)
        bookmark(attrs.data.id, math, label('公式', 'Equation', language))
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
    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(body)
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
      const label = heading[2]
      doc.headings.set(i, { text: label, level: heading[1].length })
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
      bookmark(blockAttrs.data.id, i, heading?.[2] ?? captionText ?? doc.tableCaptions.get(i) ?? body.trim().slice(0, 100))
    }
    for (const part of parts) {
      if (part.attributes?.id && !(blockAttrs && part.to === text.trimEnd().length && blockAttrs.data.id === part.attributes.id)) {
        bookmark(part.attributes.id, i, part.text)
      }
    }
  }
  finishOptions()
  doc.unfinished = !!(code || pending.length || math >= 0 || rawEnd || (front < 0 && /^\uFEFF?---[ \t]*$/.test(lines[0])))
  for (const cell of doc.cells.values()) {
    bookmark(cell.options.label, cell.start, cell.options['fig-cap'] ?? cell.options['tbl-cap'] ?? cell.options['lst-cap'] ?? cell.language)
  }
  return doc
}
