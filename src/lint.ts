import type { SyntaxNode } from '@lezer/common'
import { documentTree } from './format-markdown.ts'
import { crossrefId, inlineMatches } from './inline.ts'
import { resolvePath } from './metadata.ts'
import { shortcodeView } from './shortcodes.ts'
import { endAttributes, hasSourceTarget, type QuartoDocument, type SourceIssue } from './syntax.ts'

type IssueKind = SourceIssue['kind'] | 'duplicate' | 'reference' | 'citation' | 'image' | 'image-label' | 'resource' | 'bibliography'
export interface LintIssue { kind: IssueKind, value?: string, lines: number[] }
type Locations = Map<string, Set<number>>

function record(locations: Locations, value: string, line: number) {
  let lines = locations.get(value)
  if (!lines) locations.set(value, lines = new Set())
  lines.add(line)
}

const referenceLabel = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()

export function resourcePath(url: string, path: string, root?: string) {
  const raw = url.replace(/^<([\s\S]*)>$/, '$1').split(/[?#]/, 1)[0]
  if (!raw || /[{}`\n]|^(?:[\w+.-]+:|[/\\]{2})/.test(raw)) return
  const unescaped = raw.replace(/\\([!-/:-@[-`{-~])/g, '$1')
  try {
    return resolvePath(path, decodeURIComponent(unescaped), root)
  } catch { return resolvePath(path, unescaped, root) }
}

function htmlImageSource(tag: string) {
  const attributes = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  for (const match of tag.matchAll(attributes)) {
    if (match[1].toLowerCase() === 'src') return (match[2] ?? match[3] ?? match[4] ?? '').replace(/&amp;/gi, '&')
  }
}

export function lintInputs(doc: QuartoDocument, path: string) {
  const issues: LintIssue[] = [], references: Locations = new Map(), citations: Locations = new Map()
  const images: Locations = new Map(), wikiImages: Locations = new Map()
  const resources: Locations = new Map(), includes = new Set<string>()
  const inputs = { issues, references, citations, images, wikiImages, resources, includes }
  if (doc.sourceIssues.some(issue => issue.kind === 'unclosed-yaml')) {
    issues.push({ kind: 'unclosed-yaml', lines: [0] })
    return inputs
  }
  for (const { kind, value, line } of doc.sourceIssues) issues.push({ kind, value, lines: [line] })
  const addReference = (id: string, line: number, nocite = false) => {
    const ref = !nocite && doc.defaults.crossref !== false && crossrefId(id, doc.crossrefKinds)
    if (ref) {
      if (!hasSourceTarget(doc.targets, ref)) record(references, ref, line)
    } else record(citations, id, line)
  }
  for (const ref of doc.yamlReferences) addReference(ref.id, ref.line, ref.nocite)
  for (const [id, targets] of doc.targets) {
    if (targets.length < 2) continue
    const explicit = targets.filter(target => target.explicit)
    if (explicit.length > 1) {
      const lines = explicit.map(target => target.definitionLine)
      issues.push({ kind: 'duplicate', value: id, lines: [...new Set(lines)].sort((a, b) => a - b) })
    }
  }

  for (const include of doc.includes) {
    const target = resourcePath(include.path, path, doc.projectRoot)
    if (!target) continue
    if (!include.code) includes.add(target)
    record(resources, target, include.line)
  }
  const source = doc.lines.join('\n')
  if (!/[@!]|<img\b|\{\{</i.test(source)) return inputs
  const starts: number[] = []
  let offset = 0
  for (const line of doc.lines) { starts.push(offset); offset += line.length + 1 }
  const lineAt = (pos: number) => {
    let lo = 0, hi = starts.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      if (starts[mid] <= pos) lo = mid
      else hi = mid
    }
    return lo
  }
  const base = starts[doc.bodyStart] ?? source.length
  const body = source.slice(base), tree = documentTree(body)
  const labels = new Map<string, string>()
  const linkedImages: { label: string, explicit: boolean, line: number }[] = []
  const addImage = (url: string, line: number) => {
    const target = resourcePath(url, path, doc.projectRoot)
    if (target) record(images, target, line)
  }
  const textOf = (node: SyntaxNode) => body.slice(node.from, node.to)
  const addHtmlImage = (tag: string, line: number) => {
    const url = htmlImageSource(tag)
    if (url) addImage(url, line)
  }
  const addShortcode = (source: string, line: number) => {
    const view = shortcodeView(source, doc)
    if (!view.path || view.resource !== 'embed' && view.resource !== 'video') return
    const target = resourcePath(view.path, path, doc.projectRoot)
    if (target) record(resources, target, line)
  }
  for (const [line, shortcode] of doc.multilineShortcodes) addShortcode(shortcode.source, line)
  const imageAt = (pos: number, line: number, link?: string, alt = '') => {
    let node: SyntaxNode | null = tree.resolveInner(pos + 1, 1)
    while (node && node.name !== 'Image') node = node.parent
    if (!node || node.from !== pos) return
    const url = node.getChild('URL')
    if (url) { addImage(textOf(url), line); return }
    const destination = link?.slice(alt.length + 3)
    if (destination?.startsWith('(')) {
      const raw = destination.slice(1, -1).trim().replace(/\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\([^()]*\))$/, '')
      addImage(raw, line)
      return
    }
    const label = node.getChild('LinkLabel'), marks = node.getChildren('LinkMark')
    if (marks.length !== 2) return
    const id = (label && textOf(label).slice(1, -1)) || body.slice(marks[0].to, marks[1].from)
    linkedImages.push({ label: referenceLabel(id), explicit: !!label, line })
  }
  const scanInline = (text: string, start: number) => {
    if (!/[@!]|\{\{<|<img\b/i.test(text)) return
    for (const { match, to } of inlineMatches(text)) {
      const g = match.groups!, pos = start + match.index, absolute = base + pos
      const line = lineAt(absolute)
      if (doc.literals.has(line) || doc.multilineShortcodes.has(line)) continue
      const attrs = doc.attributes.get(line)
      if (attrs && absolute - starts[line] >= attrs.from) continue
      if (g.id || g.bracedId) {
        const id = g.id ?? g.bracedId
        if (doc.exampleLabels.has(id)) {
          let node: SyntaxNode | null = tree.resolveInner(pos + 1)
          while (node && node.name !== 'Link') node = node.parent
          if (!node || node.getChild('URL') || node.getChild('LinkLabel')) continue
        }
        addReference(id, line)
      } else if (g.wiki?.startsWith('!')) {
        const name = g.wiki.slice(3, -2).split(/[|#]/, 1)[0]
        if (/\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(name)) record(wikiImages, name, line)
      } else if (g.imageOpen || g.link?.startsWith('!')) imageAt(pos, line, g.link, g.linkText)
      else if (g.htmlImage) addHtmlImage(g.htmlImage, line)
      else if (g.shortcode) addShortcode(text.slice(match.index, to), line)
      if (g.link || g.span !== undefined) scanInline(g.linkText ?? g.span, pos + (g.link?.startsWith('!') ? 2 : 1))
    }
  }
  tree.iterate({ enter(node) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return false
    if (node.name === 'HTMLBlock') {
      const html = body.slice(node.from, node.to)
      if (/<img\b/i.test(html)) {
        const tags = /<!--[\s\S]*?(?:-->|$)|<(script|style|pre|textarea)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)|<([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi
        for (const tag of html.matchAll(tags)) {
          const line = lineAt(base + node.from + tag.index)
          if (tag[2]?.toLowerCase() === 'img' && !doc.literals.has(line)) addHtmlImage(tag[0], line)
        }
      }
      return false
    }
    if (node.name === 'LinkReference') {
      const id = node.node.getChild('LinkLabel'), url = node.node.getChild('URL')
      if (id && url && !doc.literals.has(lineAt(base + node.from))) {
        const key = referenceLabel(textOf(id).slice(1, -1))
        if (!labels.has(key)) labels.set(key, textOf(url))
      }
      return false
    }
    if (node.name === 'Paragraph' || node.name.includes('Heading')) {
      const text = body.slice(node.from, node.to)
      const attrs = node.name !== 'Paragraph' && /[@!]/.test(text) && endAttributes(text)
      scanInline(attrs ? text.slice(0, attrs.from) : text, node.from)
      return false
    }
  } })
  for (const image of linkedImages) {
    const url = labels.get(image.label)
    if (url) addImage(url, image.line)
    else if (image.explicit) issues.push({ kind: 'image-label', value: image.label, lines: [image.line] })
  }
  return inputs
}

export type LintInputs = ReturnType<typeof lintInputs>

export function resolveLint(inputs: LintInputs, sources: { path: string, entries?: ReadonlyMap<string, unknown>, complete?: boolean }[],
  hasReference: (id: string) => boolean, hasFile: (path: string, wiki: boolean) => boolean): LintIssue[] {
  const issues = [...inputs.issues]
  const missing = (locations: Locations, kind: IssueKind, has: (id: string) => boolean) => {
    for (const [value, lines] of locations) if (!has(value)) issues.push({ kind, value, lines: [...lines] })
  }
  missing(inputs.references, 'reference', hasReference)
  missing(inputs.images, 'image', path => hasFile(path, false))
  missing(inputs.wikiImages, 'image', path => hasFile(path, true))
  missing(inputs.resources, 'resource', path => hasFile(path, false))
  const unavailable = sources.filter(source => !source.entries || source.complete === false)
  for (const { path } of unavailable) issues.push({ kind: 'bibliography', value: path, lines: [] })
  if (sources.length && !unavailable.length) missing(inputs.citations, 'citation', id => sources.some(source => source.entries!.has(id)))
  return issues.sort((a, b) => (a.lines[0] ?? -1) - (b.lines[0] ?? -1))
}
