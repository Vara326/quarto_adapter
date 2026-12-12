import { readingVisibility } from './inline.ts'
import { label, type Language } from './language.ts'
import { mapping, scalar } from './metadata.ts'
import type { CodeCell, DivBlock, QuartoDocument } from './syntax.ts'

const names: Record<string, [string, string]> = {
  fig: ['图', 'Figure'], tbl: ['表', 'Table'], lst: ['代码清单', 'Listing'], eq: ['式', 'Equation'],
  sec: ['小节', 'Section'], ch: ['章节', 'Chapter'], thm: ['定理', 'Theorem'], lem: ['引理', 'Lemma'],
  cor: ['推论', 'Corollary'], prp: ['命题', 'Proposition'], cnj: ['猜想', 'Conjecture'],
  def: ['定义', 'Definition'], exm: ['例', 'Example'], exr: ['习题', 'Exercise'],
  prf: ['证明', 'Proof'], sol: ['解', 'Solution'], rem: ['注记', 'Remark'], notes: ['演讲者备注', 'Speaker notes'],
  nte: ['注记', 'Note'], tip: ['提示', 'Tip'], imp: ['重要', 'Important'], wrn: ['警告', 'Warning'], cau: ['注意', 'Caution']
}

export function kindName(kind: string, language?: Language) {
  if (Object.hasOwn(names, kind)) return label(...names[kind], language)
}

export function cellPresentation(cell: CodeCell, doc: QuartoDocument) {
  const { options } = cell
  const defaults = mapping(doc.defaults.execute)
  const execute = (key: string) => options[key] ?? scalar(defaults[key])
  const echo = execute('echo')
  const diagram = cell.diagram && !['eval', 'output', 'include'].some(key => execute(key) === 'false')
  const hideCode = cell.executable && (echo === 'false' || !!cell.diagram && echo !== 'true' && echo !== 'fenced')
  const kind = options['fig-cap'] || cell.diagram ? 'fig' : 'tbl'
  const result = options[kind + '-cap'] || diagram ? { kind, id: options.label, text: options[kind + '-cap'] } : undefined
  const listingId = (cell.executable && options['lst-label']) || (!result ? options.label : undefined)
  const listing = !hideCode && options['lst-cap'] ? { kind: 'lst', id: listingId, text: options['lst-cap'] } : undefined
  return { echo, diagram, hideCode, listing, result }
}

export interface NumberedReference {
  number: string
  prefix: string
  space: string
  title: string
  caption: string
}

export interface ReadingNumbers {
  references: Map<string, NumberedReference>
  headings: Map<number, string>
  equationTags: Map<number, string>
}

function explicitTag(lines: string[], start: number, end: number) {
  let tag: string | undefined
  for (let i = start; i <= end; i++) {
    for (const token of lines[i].matchAll(/\\tag\*?(?![a-zA-Z])(?:\s*\{([^{}]*)\})?|\\.|%/g)) {
      if (token[0] === '%') break
      if (!token[0].startsWith('\\tag')) continue
      if (tag !== undefined) return ''
      const text = token[1]?.trim()
      tag = text && /^[\p{L}\p{N}. ():+-]+$/u.test(text) ? text : ''
    }
  }
  return tag
}

function ordinal(index: number, style: unknown) {
  if (typeof style === 'string') {
    const alpha = /^alpha(?: ([A-Za-z]))?$/.exec(style)
    if (alpha) return String.fromCharCode((alpha[1] ?? 'a').charCodeAt(0) + index - 1)
    if (/^roman(?: [Ii])?$/.test(style)) {
      let roman = ''
      for (const [value, symbol] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'],
        [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']] as const) {
        while (index >= value) { roman += symbol; index -= value }
      }
      return style.endsWith(' i') ? roman.toLowerCase() : roman
    }
  }
  return String(index)
}

function sectionDepths(doc: QuartoDocument) {
  const depths = new Map<number, number>()
  if (!doc.headings.size) return { depths, hasLevelOne: false }
  const blocks: DivBlock[] = []
  const tabHeadingLevels = new Map<DivBlock, number>()
  let hasLevelOne = false
  for (let line = 0; line < doc.lines.length; line++) {
    const block = doc.divs.get(line)
    const heading = doc.headings.get(line)
    if (!block && !heading) continue
    while (blocks.length && blocks.at(-1)!.end <= line) blocks.pop()
    if (block) {
      if (readingVisibility(block.attributes, doc.defaults) === false) line = block.end
      else blocks.push(block)
      continue
    }
    const container = blocks.at(-1)
    if (!heading || container?.titleLine === line) continue
    const attrs = doc.attributes.get(line)?.data
    if (attrs && readingVisibility(attrs, doc.defaults) === false) continue
    if (container?.kind === 'panel-tabset') {
      if (!tabHeadingLevels.has(container)) tabHeadingLevels.set(container, heading.level)
      if (tabHeadingLevels.get(container) === heading.level) continue
    }
    if (heading.level === 1) hasLevelOne = true
    if (!attrs?.classes.includes('unnumbered')) depths.set(line, heading.level)
  }
  return { depths, hasLevelOne }
}

export function readingNumbers(doc: QuartoDocument): ReadingNumbers {
  const references = new Map<string, NumberedReference>(), headings = new Map<number, string>()
  const equationTags = new Map<number, string>()
  const options = mapping(doc.defaults.crossref), translations = mapping(doc.defaults.language)
  const custom = new Map((Array.isArray(options.custom) ? options.custom : []).map(item => {
    const type = mapping(item)
    return [type.key, type] as const
  }))
  const counts = new Map<string, number>(), children = new Map<string, number>()
  const numberOffset = doc.defaults['number-offset']
  const configuredOffsets: readonly unknown[] = Array.isArray(numberOffset) ? numberOffset : []
  const offsets = Array.from({ length: 6 }, (_, i) => {
    const offset = configuredOffsets[i]
    return typeof offset === 'number' && Number.isSafeInteger(offset) ? offset : 0
  })
  const sections = [...offsets]
  const { depths, hasLevelOne } = sectionDepths(doc)
  const chapterNumber = () => options.chapters === true && options['chapters-alpha'] === true && sections[0] > 0 ?
    ordinal(sections[0], 'alpha A') : String(sections[0])
  const blocks: DivBlock[] = []
  const add = (id: string | undefined, kind: string, section?: string) => {
    if (!id?.startsWith(kind + '-') || doc.targets.get(id)?.length !== 1) return
    const parentId = blocks.at(-1)?.attributes.id
    const parent = parentId?.startsWith(kind + '-') ? references.get(parentId) : undefined
    const prefixKind = kind === 'sec' && options.chapters === true && hasLevelOne && !section?.includes('.') ? 'ch' : kind
    const type = custom.get(kind)
    const name = kindName(prefixKind, doc.language) ?? kind
    const titlePrefix = scalar(options[kind + '-title'] ?? translations['crossref-' + kind + '-title'] ??
      type?.['caption-prefix'] ?? type?.['reference-prefix']) ?? name
    const prefix = scalar(options[prefixKind + '-prefix'] ?? translations['crossref-' + prefixKind + '-prefix'] ??
      type?.['reference-prefix']) ?? name
    const space = type?.['space-before-numbering'] === false ? '' : '\u00a0'
    let number = section, sub = ''
    if (!number && parent && parentId) {
      const index = (children.get(parentId) ?? 0) + 1
      children.set(parentId, index)
      sub = '(' + ordinal(index, options['subref-labels'] ?? 'alpha a') + ')'
      number = parent.number + ' ' + sub
    } else if (!number) {
      const index = (counts.get(kind) ?? 0) + 1
      counts.set(kind, index)
      number = (options.chapters === true && hasLevelOne && sections[0] ? chapterNumber() + '.' : '') + ordinal(index, options[kind + '-labels'] ?? options.labels)
    }
    const title = titlePrefix ? titlePrefix + space + number : number
    const caption = sub || title + (scalar(options['title-delim']) ?? ':')
    const ref = { number, prefix, space, title, caption: caption + ' ' }
    references.set(id, ref)
    return ref
  }
  for (let line = 0; line < doc.lines.length; line++) {
    while (blocks.length && blocks.at(-1)!.end <= line) blocks.pop()
    const block = doc.divs.get(line)
    if (block) {
      if (readingVisibility(block.attributes, doc.defaults) === false) { line = block.end; continue }
      const id = block.attributes.id, kind = id.split('-')[0]
      if (block.kind === 'theorem' || block.kind.startsWith('callout-') || block.caption || custom.has(kind))
        add(id, kind)
      blocks.push(block)
      continue
    }
    const attrs = doc.attributes.get(line)?.data
    if (attrs && readingVisibility(attrs, doc.defaults) === false) continue
    const depth = depths.get(line)
    if (depth) {
      sections[depth - 1]++
      for (let i = depth; i < sections.length; i++) sections[i] = offsets[i]
      if (depth === 1 && options.chapters === true) counts.clear()
      const number = [...(hasLevelOne ? [chapterNumber()] : []), ...sections.slice(1, depth)].join('.')
      if (doc.defaults['number-sections'] === true && depth <= Number(doc.defaults['number-depth'] ?? 6)) headings.set(line, number)
      add(attrs?.id, 'sec', number)
    }
    const equationStart = doc.equations.get(line)
    if (equationStart !== undefined && attrs?.id) {
      const ref = add(attrs.id, 'eq')
      if (ref) {
        const tag = explicitTag(doc.lines, equationStart, line)
        if (tag === undefined) equationTags.set(line, ref.number)
        else if (tag) ref.number = tag
        else references.delete(attrs.id)
      }
    }
    if (doc.images.has(line)) add(attrs?.id, 'fig')
    if (doc.tableCaptions.has(line)) add(attrs?.id, 'tbl')
    const cell = doc.cells.get(line)
    if (cell) {
      if (cell.executable && (cell.options.include ?? scalar(mapping(doc.defaults.execute).include)) === 'false') continue
      const { listing, result } = cellPresentation(cell, doc)
      if (listing) add(listing.id, listing.kind)
      if (result) add(result.id, result.kind)
    }
  }
  return { references, headings, equationTags }
}
