import { emptyRecord, metadataValue, type Metadata } from './metadata.ts'
import { shortcodeEnd } from './shortcodes.ts'
import { label, type Language } from './language.ts'
import type { Citation } from './citations.ts'
import type { QuartoDocument } from './syntax.ts'

export interface Attributes {
  id: string
  classes: string[]
  values: Record<string, string>
}

export function conditionLabel(attrs: Attributes, language?: Language) {
  const behavior = attrs.classes.find(c => c === 'content-visible' || c === 'content-hidden')
  if (!behavior) return ''
  const terms = Object.entries(attrs.values).filter(([key]) => /^(when|unless)-(format|meta|profile)$/.test(key))
  const title = behavior === 'content-visible' ? label('显示条件', 'Show when', language) : label('隐藏条件', 'Hide when', language)
  return [title, ...terms.map(([key, value]) => key + '=' + value)].join(' · ')
}

export function readingVisibility(attrs: Attributes, metadata: Metadata): boolean | undefined {
  if (attrs.classes.includes('hidden')) return false
  const visible = attrs.classes.includes('content-visible')
  if (!visible && !attrs.classes.includes('content-hidden')) return true
  let unknown = false
  for (const [key, value] of Object.entries(attrs.values)) {
    const condition = /^(when|unless)-(format|meta|profile)$/.exec(key)
    if (!condition) continue
    const kind = condition[2]
    const field = kind === 'meta' ? metadataValue(metadata, value) : undefined
    if (kind === 'profile' || kind === 'meta' && field === undefined) { unknown = true; continue }
    const match = kind === 'format' ? ['html', 'html5', 'html:js'].includes(value) : field === true
    if (match !== (condition[1] === 'when')) return !visible
  }
  return unknown ? undefined : visible
}

export const identifier = /^[\p{L}\p{N}_][\p{L}\p{N}_:.-]*$/u
export const attributeList = /\{(?:[^{}"']|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')+\}/
const crossref = /^(?:sec|fig|tbl|eq|lst|thm|lem|cor|prp|cnj|def|exm|exr|sol|rem|nte|tip|wrn|cau|imp|prf|alg|vid)-/i
export const exampleMarker = /^(?:\(\d*@([\p{L}\p{N}_-]*)\)|\d*@([\p{L}\p{N}_-]*)[.)])[ \t]+/u
export function exampleIndent(content: string, next: string, markerEnd: number, start: number) {
  return /^(?:`{3}|~{3})/.test(content) && next.startsWith(' '.repeat(markerEnd)) ? markerEnd - start : 4
}

export function parseAttributes(source: string): Attributes | null {
  const data: Attributes = { id: '', classes: [], values: emptyRecord<string>() }
  const tokens = /(?:^|\s+)(?:([#.])([^\s{}]+)|([\w:-]+)=(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s{}]+))|(-))(?=\s|$)/gy
  const body = source.trim().replace(/^\{([\s\S]*)\}$/, '$1').trim()
  let match: RegExpExecArray | null
  while ((match = tokens.exec(body))) {
    if (match[1]) {
      if (!identifier.test(match[2])) return null
      if (match[1] === '#') data.id = match[2]
      else data.classes.push(match[2])
    } else if (match[7]) data.classes.push('unnumbered')
    else data.values[match[3]] = match[4] ?? match[5] ?? match[6]
    if (tokens.lastIndex === body.length) return data
  }
  return null
}

export interface InlinePart {
  from: number
  to: number
  kind: 'reference' | 'span' | 'link' | 'sup' | 'sub' | 'shortcode' | 'code' | 'raw' | 'citation' | 'punctuation'
  text: string
  target?: string
  attributes?: Attributes
  citation?: Citation
  suppressed?: boolean
  parenthetical?: boolean
}

export function crossrefId(id: string, custom?: ReadonlySet<string>) {
  const split = id.indexOf('-')
  if (split > 0 && (crossref.test(id) || custom?.has(id.slice(0, split).toLowerCase()))) {
    return id.slice(0, split).toLowerCase() + id.slice(split)
  }
}

export function referenceId(id: string, targets: ReadonlyMap<string, unknown>, custom?: ReadonlySet<string>) {
  return targets.has(id) ? id : crossrefId(id, custom)
}

const captureAttributes = (name: string) => '(?<' + name + '>' + attributeList.source + ')'
const bareKey = /[\p{L}\p{N}_]+(?:[:.#$%&+?<>~/-][\p{L}\p{N}_]+)*/u
export const bareCitationKey = new RegExp('^' + bareKey.source + '$', 'u')
export const citationAfterWord = (text: string, at: number) =>
  /[\p{L}\p{M}\p{N}_.@]$/u.test(text.slice(Math.max(0, at - 2), at))
const inlinePattern = [
  /\\.|<!--.*?(?:-->|$)|(?<wiki>!?\[\[[^\]]*\]\])|(?<htmlImage><[iI][mM][gG](?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>)|<[^>\n]+>|\b(?:https?:\/\/|mailto:)[^\s<>[\]{}]+/,
  /(?<code>(?<ticks>`+)(?!`).*?[^`]\k<ticks>(?!`))/.source + captureAttributes('codeAttrs') + '?',
  /(?<math>\${1,2})(?![\s$])(?:\\.|[^$\\])*?(?:\\\S|[^\s$\\])\k<math>(?!\d)/,
  /(?<ojs>\$\{(?:[^{}$`"'\n]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\{[^{}\n]*\})+\})(?=$|[\s.,;:!?，。；：！？、)\]])/u,
  /(?<shortcode>\{\{\{?<)/,
  /(?<link>!?\[(?<linkText>(?:\\.|[^[\]\\]|\[(?:\\.|[^[\]\\])*\])*)\](?:\((?:\\.|[^()\\]|\([^()]*\))*\)|\[[^\]]*\]))/.source + captureAttributes('linkAttrs') + '?',
  /\[(?<span>(?:\\.|[^[\]\\]|\[(?:\\.|[^[\]\\])*\])*)\]/.source + captureAttributes('attrs'),
  /(?<footnote>\[\^[^\s\]]+\]:?|\^\[)/,
  /(?<imageOpen>!(?=\[))/,
  '@(?:\\{(?<bracedId>[^{}\\s]+)\\}|(?<id>' + bareKey.source + '))',
  /(?<script>[~^])(?<value>(?:\\ |[^\s~^])+?)\k<script>(?![~^])/
].map(pattern => typeof pattern === 'string' ? pattern : pattern.source).join('|')

const citationPattern = /<(?<verbatim>a|code|kbd|pre|samp|script|style|textarea)\b(?:[^<>"']|"[^"]*"|'[^']*')*>.*?<\/\k<verbatim>\s*>/.source +
  '|' + inlinePattern + '|(?<bracket>\\[|\\])'

export function* inlineMatches(text: string, brackets = false) {
  const tokens = brackets ? new RegExp(citationPattern, 'gisu') : new RegExp(inlinePattern, 'gsu')
  let match: RegExpExecArray | null
  while ((match = tokens.exec(text))) {
    const groups = match.groups!
    const insideWord = (groups.id || groups.bracedId) && citationAfterWord(text, match.index)
    const repeatedScript = groups.script && /[~^]/.test(text.charAt(match.index - 1))
    if (insideWord || repeatedScript) {
      tokens.lastIndex = match.index + 1
      continue
    }
    if (groups.shortcode) {
      const end = shortcodeEnd(text, match.index)
      if (end < 0) continue
      tokens.lastIndex = end
    }
    yield { match, to: tokens.lastIndex }
  }
}

export function inlineParts(text: string, targets: ReadonlyMap<string, unknown>, custom?: ReadonlySet<string>,
  doc?: Pick<QuartoDocument, 'citation' | 'exampleLabels' | 'defaults'>): InlinePart[] {
  if (!/[@{~^]/.test(text)) return []
  const parts: InlinePart[] = []
  const brackets: { from: number, index: number, citations: InlinePart[] }[] = []
  const lookup = doc?.citation
  let escapedDash = -1
  for (const { match, to } of inlineMatches(text, !!lookup)) {
    const g = match.groups!
    const from = match.index
    if (match[0] === '\\-') escapedDash = from + 1
    if (g.bracket === '[' || lookup && g.footnote === '^[') {
      brackets.push({ from: g.footnote ? -1 : from, index: parts.length, citations: [] })
    } else if (g.bracket === ']') {
      const group = brackets.pop()
      if (group && group.from >= 0 && group.citations.length) {
        for (const cite of group.citations) cite.parenthetical = true
        parts.splice(group.index, 0, { from: group.from, to: group.from + 1, kind: 'punctuation', text: '(' })
        parts.push({ from, to, kind: 'punctuation', text: ')' })
      }
    } else if (g.codeAttrs) {
      const attributes = parseAttributes(g.codeAttrs)
      if (attributes) parts.push({ from, to, kind: 'code', text: g.code, attributes })
      else if (/^\{=[\w-]+\}$/.test(g.codeAttrs)) parts.push({ from, to, kind: 'raw', text: g.code })
    } else if (g.shortcode) {
      parts.push({ kind: 'shortcode', from, to, text: text.slice(from, to) })
    } else if (g.attrs || g.linkAttrs) {
      const attributes = parseAttributes(g.attrs ?? g.linkAttrs)
      if (attributes) parts.push({ from, to, kind: g.link ? 'link' : 'span', text: g.link ?? g.span, attributes })
    } else if (g.id || g.bracedId) {
      const id = g.id ?? g.bracedId
      const target = referenceId(id, targets, custom)
      const citation = lookup?.(id)
      if (citation && !doc?.exampleLabels.has(id) && (doc?.defaults.crossref === false || !crossrefId(id, custom))) {
        const suppressed = text[from - 1] === '-' && escapedDash !== from - 1 && !citationAfterWord(text, from - 1)
        const start = suppressed ? from - 1 : from
        const part: InlinePart = { from: start, to, kind: 'citation', text: text.slice(start, to), citation, suppressed }
        if (citation.year && (suppressed || citation.authors.length || citation.title)) brackets.at(-1)?.citations.push(part)
        parts.push(part)
      } else if (target) parts.push({ from, to, kind: 'reference', text: id, target })
    } else if (g.script) parts.push({ from, to, kind: g.script === '^' ? 'sup' : 'sub', text: g.value })
  }
  return parts
}
