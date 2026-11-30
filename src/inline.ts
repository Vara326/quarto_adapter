export interface Attributes {
  id: string
  classes: string[]
  values: Record<string, string>
}

export const identifier = /^[\p{L}\p{N}_][\p{L}\p{N}_:.-]*$/u
const crossref = /^(?:sec|fig|tbl|eq|lst|thm|lem|cor|prp|cnj|def|exm|exr|sol|rem|nte|tip|wrn|cau|imp|prf|alg|vid)-/i

export function parseAttributes(source: string): Attributes | null {
  const data: Attributes = { id: '', classes: [], values: Object.create(null) }
  const tokens = /(?:^|\s+)(?:([#.])([^\s{}]+)|([\w:-]+)=(?:"([^"]*)"|'([^']*)'|([^\s{}]+))|(-))(?=\s|$)/gy
  const body = source.trim().replace(/^\{(.*)\}$/, '$1').trim()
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
  kind: 'reference' | 'span' | 'link' | 'sup' | 'sub'
  text: string
  attributes?: Attributes
}

export function inlineParts(text: string, targets: ReadonlyMap<string, unknown>): InlinePart[] {
  if (!/[@{~^]/.test(text)) return []
  const parts: InlinePart[] = []
  const tokens = /\\.|(?<ticks>`+)(?!`).*?\k<ticks>(?!`)|(?<math>\${1,2})(?!\$).+?\k<math>|\[\[[^\]]*\]\]|(?<link>!?\[(?:\\.|[^\]\\])*\]\((?:\\.|[^()\\]|\([^()]*\))*\))(?<linkAttrs>\{(?:[^{}"']|"[^"]*"|'[^']*')+\})?|<[^>\n]+>|\[(?<span>(?:\\.|[^\]\\])*)\](?<attrs>\{(?:[^{}"'`]|"[^"]*"|'[^']*')+\})|(?<![\p{L}\p{N}_.@\\])@(?<id>[\p{L}\p{N}_-]+(?:[.:][\p{L}\p{N}_-]+)*)|(?<![~^])(?<script>[~^])(?<value>[^\s~^]+)\k<script>(?![~^])/gu
  for (const match of text.matchAll(tokens)) {
    const g = match.groups!
    const from = match.index, to = from + match[0].length
    if (g.attrs || g.linkAttrs) {
      const attributes = parseAttributes(g.attrs ?? g.linkAttrs)
      if (attributes) parts.push({ from, to, kind: g.link ? 'link' : 'span', text: g.link ?? g.span, attributes })
    } else if (g.id && (crossref.test(g.id) || targets.has(g.id))) {
      parts.push({ from, to, kind: 'reference', text: g.id })
    } else if (g.script) parts.push({ from, to, kind: g.script === '^' ? 'sup' : 'sub', text: g.value })
  }
  return parts
}
