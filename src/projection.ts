import { conditionLabel, inlineParts, readingVisibility, type Attributes, type InlinePart } from './inline.ts'
import { blockTitle, parseDocument, type DivBlock, type QuartoDocument } from './syntax.ts'
import { mapping, resolvePath, resourcePath, scalar, type ProjectContext } from './metadata.ts'
import { shortcodeEnd, shortcodeView } from './shortcodes.ts'
import { cellPresentation, readingNumbers } from './crossrefs.ts'
import { shortAuthors, type Citation, type CitationLookup } from './citations.ts'
import type { Preferences } from './settings.ts'

export function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

export function dimension(value?: string) {
  return value && /^(?:\d+(?:\.\d+)?)(?:%|px|em|rem|vw|vh|cm|mm|in|pt)?$/.test(value) ?
    value + (/^\d+(?:\.\d+)?$/.test(value) ? 'px' : '') : undefined
}

export function inlineClasses(attrs: Attributes) {
  return attrs.classes.map(c => 'qmd-' + c).join(' ')
}

export function textStyle(attrs: Attributes) {
  const allowed = /^(color|background-color|text-align|text-decoration|font-weight|font-style|font-variant|font-size)$/
  const rules: string[] = []
  for (const declaration of (attrs.values.style ?? '').split(';')) {
    const colon = declaration.indexOf(':')
    const key = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).trim()
    if (allowed.test(key) && /^[-#.,%+\w\s()]+$/.test(value) && !/(?:url|expression)\s*\(/i.test(value)) rules.push(key + ':' + value)
  }
  return rules.join(';')
}


function referenceGroup(text: string, parts: InlinePart[], index: number, doc: QuartoDocument) {
  const first = parts[index]
  const start = (part: InlinePart) => part.suppressed ? part.from - 1 : part.from
  const anchor = (part: InlinePart) => {
    const id = escapeHtml(part.target!)
    const ref = doc.numbering?.references.get(part.target!)
    let display = '@' + part.text
    if (ref) {
      const prefix = /^[A-Z]/.test(part.text) ? ref.prefix.charAt(0).toUpperCase() + ref.prefix.slice(1) : ref.prefix
      display = start(part) < part.from || !prefix ? ref.number : prefix + ref.space + ref.number
    }
    return '<a class="qmd-reference" data-qmd-ref="' + id + '" href="#' + id + '">' + escapeHtml(display) + '</a>'
  }
  const html = anchor(first)
  if (!doc.numbering?.references.has(first.target!)) return { from: first.from, to: first.to, html, index }
  const from = start(first)
  if (text[from - 1] === '[' && text[from - 2] !== '\\') {
    const links = [html]
    for (let i = index; i < parts.length; i++) {
      const part = parts[i]
      if (text[part.to] === ']') return { from: from - 1, to: part.to + 1, html: links.join(', '), index: i }
      const next = parts[i + 1]
      if (next?.kind !== 'reference' || !doc.numbering.references.has(next.target!) ||
        !/^\s*;\s*$/.test(text.slice(part.to, start(next)))) break
      links.push(anchor(next))
    }
  }
  return { from, to: first.to, html, index }
}

function renderCitation(text: string, part: InlinePart, entry: Citation) {
  const { id, year, title, doi } = entry
  const author = shortAuthors(entry) || title
  let display = part.text, to = part.to
  if (year && (author || part.suppressed)) {
    if (part.parenthetical) display = part.suppressed ? year : author + ' ' + year
    else {
      const locator = /^[ \t]*\[((?:[\p{L}.§¶]+[ \t]+)*(?:\d[\p{L}\d.,: –—-]*|[ivxlcdm]+(?:[, –—-]+[ivxlcdm]+)*))\](?![([{])/iu.exec(text.slice(to))
      display = (part.suppressed ? '' : author + ' ') + '(' + year + (locator ? ', ' + locator[1] : '') + ')'
      if (locator) to += locator[0].length
    }
  }
  const tag = doi ? 'a' : 'span'
  const href = doi ? ' href="' + escapeHtml(doi) + '" target="_blank" rel="noopener noreferrer"' : ''
  const html = '<' + tag + ' class="qmd-citation" data-qmd-cite="' + escapeHtml(id) + '" title="' + escapeHtml(title || '@' + id) + '"' + href + '>' +
    escapeHtml(display) + '</' + tag + '>'
  return { html: html.replaceAll('|', '&#124;'), to }
}

export function projectInline(text: string, doc: QuartoDocument) {
  if (!/[@{~^]/.test(text)) return text
  const parts = inlineParts(text, doc.targets, doc.crossrefKinds, doc)
  let output = '', end = 0
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (p.kind === 'reference') {
      const group = referenceGroup(text, parts, i, doc)
      output += text.slice(end, group.from) + group.html
      end = group.to
      i = group.index
      continue
    }
    output += text.slice(end, p.from)
    if (p.citation) {
      const rendered = renderCitation(text, p, p.citation)
      output += rendered.html
      end = rendered.to
      continue
    } else if (p.kind === 'punctuation') output += p.text
    else if (p.kind === 'shortcode') {
      const view = shortcodeView(p.text, doc)
      const label = escapeHtml(view.text.replace(/\s*[\r\n]+\s*/g, ' ')).replace(/\|/g, '&#124;')
      if (view.kind === 'kbd') output += '<kbd class="qmd-kbd">' + label + '</kbd>'
      else if (view.kind === 'pagebreak') output += '<span class="qmd-pagebreak" role="separator">' + label + '</span>'
      else if (view.kind === 'resource') {
        const path = escapeHtml(view.path!)
        output += '<a class="qmd-resource" data-qmd-resource="' + path + '" href="' + path + '">' + label + '</a>'
      } else if (view.kind === 'literal') output += '<code class="qmd-shortcode">' + label + '</code>'
      else output += '<span class="qmd-meta">' + label + '</span>'
    } else if (p.kind === 'link' || p.kind === 'code') {
      output += p.text + '<span data-qmd-link-attrs="' + escapeHtml(text.slice(p.from + p.text.length, p.to)) + '"></span>'
    } else if (p.kind === 'raw') {
      output += p.text + '<small class="qmd-raw-format">' + escapeHtml(text.slice(p.from + p.text.length + 2, p.to - 1)) + '</small>'
    } else if (p.kind === 'span') {
      const a = p.attributes!
      if (readingVisibility(a, doc.defaults) !== false) {
        const cellAttrs = p.text ? '' : ' data-qmd-cell-attrs="' + escapeHtml(text.slice(p.from + 2, p.to)) + '"'
        output += '<span class="' + inlineClasses(a) + '" data-qmd-id="' + escapeHtml(a.id) + '" title="' + escapeHtml(a.values.title ?? conditionLabel(a, doc.language)) + '" style="' + textStyle(a) + '"' + cellAttrs + '>' + projectInline(p.text, doc) + '</span>'
      }
    } else output += '<' + p.kind + '>' + p.text + '</' + p.kind + '>'
    end = p.to
  }
  return output + text.slice(end)
}

export interface Projection {
  source: string
  text: string
  lines: string[]
  offsets: number[]
  doc: QuartoDocument
  diagramFiles: Set<string>
  visibleEquations: Set<number>
  preview(id: string): string | undefined
}

function sectionLeadEnd(doc: QuartoDocument, start: number) {
  let next = start + 1
  while (next < doc.lines.length && !doc.lines[next].trim()) next++
  let end = start
  while (next < doc.lines.length && doc.lines[next].trim() && !doc.literals.has(next) &&
    !doc.headings.has(next) && !doc.images.has(next) && !doc.tableHeaders.has(next) && !/^\s*(?:>{1,3}|:{3,}|\||[-*+]\s|\d+[.)]\s)/.test(doc.lines[next])) {
    end = next++
  }
  return end
}

function projectLine(text: string, doc: QuartoDocument, path?: string) {
  if (/^ {0,3}\[(?!\^)(?:\\.|[^\]\\])+\]:/.test(text)) return text
  const raw = text.trim()
  if (path && raw.startsWith('{{<') && shortcodeEnd(raw, 0) === raw.length) {
    const view = shortcodeView(raw, doc)
    if (view.path && !/[#[\]|\r\n]/.test(view.path)) {
      const include = view.resource === 'include' && /\.(?:qmd|md)$/i.test(view.path)
      const video = view.resource === 'video' && /\.(?:mp4|m4v|mov|webm|ogv)$/i.test(view.path)
      const target = resourcePath(view.path, path, doc.projectRoot)
      if ((include || video) && target && target !== path && !/[#[\]|]/.test(target)) return '![[/' + target + ']]'
    }
  }
  return projectInline(text, doc)
}

function referenceParagraphs(doc: QuartoDocument) {
  const projected = new Map<number, string>()
  const line = (i: number) => {
    const text = doc.lines[i]
    if (!text || doc.literals.has(i) || doc.attributes.has(i) || doc.images.has(i) || doc.headings.has(i) ||
      doc.tableCaptions.has(i) || doc.tableHeaders.has(i) || text.includes('{{<')) return
    const quote = /^ {0,3}(?:>[ \t]*)+/.exec(text)?.[0] ?? ''
    const body = text.slice(quote.length).trimStart()
    if (!body || /^(?:[#|]|:{3,}|(?:[-=]){3,}\s*$|\[(?!\^)(?:\\.|[^\]\\])+\]:)/.test(body)) return
    return { depth: quote.replace(/[^>]/g, '').length, startsItem: /^(?:(?:[-*+]|\d+[.)])\s|\[\^[^\]\s]+\]:)/.test(body) }
  }
  let start = doc.bodyStart
  let first = line(start)
  while (start < doc.lines.length) {
    if (!first) {
      first = line(++start)
      continue
    }
    let end = start + 1, next = line(end)
    while (next && !next.startsItem && next.depth === first.depth) next = line(++end)
    if (end > start + 1) {
      const paragraph = doc.lines.slice(start, end).join('\n')
      if (paragraph.includes('@')) {
        const rendered = projectInline(paragraph, doc).split('\n')
        if (rendered.length === end - start) rendered.forEach((value, i) => projected.set(start + i, value))
      }
    }
    start = end
    first = next
  }
  return projected
}

function signature(text: string) {
  if (!text) return ''
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0
  return '-' + (hash >>> 0).toString(36)
}

export function project(source: string, context?: ProjectContext, path?: string, prefs?: Pick<Preferences, 'numberReferences' | 'foldCode' | 'zoomImages'>,
  citations?: (doc: QuartoDocument) => CitationLookup | undefined): Projection {
  const doc = parseDocument(source, context, path)
  if (doc.defaults.citeproc !== false && source.includes('@') && (doc.bibliographies.length || doc.defaults.references)) doc.citation = citations?.(doc)
  if (prefs?.foldCode) doc.defaults['code-fold'] ??= true
  if (prefs?.zoomImages) doc.defaults.lightbox ??= true
  if (prefs?.numberReferences !== false && doc.defaults.crossref !== false) doc.numbering = readingNumbers(doc)
  const references = doc.numbering?.references
  const paragraphs = source.includes('@') ? referenceParagraphs(doc) : undefined
  const captionStarts = new Map<number, string>()
  const tableCaptionLines = new Set(doc.tableHeaders.values())
  for (const block of doc.divs.values()) {
    const ref = references?.get(block.attributes.id)
    if (ref && block.captionLines) captionStarts.set(block.captionLines.start, ref.caption)
  }
  const lines = doc.lines
  const offsets = [0]
  for (const m of source.matchAll(/\r\n?|\n/g)) offsets.push(m.index + m[0].length)
  const stack: DivBlock[] = []
  const output: string[] = []
  const previews = new Map<string, { start: number, end: number, depth: number }>()
  const recordPreview = (id: string | undefined, start: number, end: number) => {
    if (id && doc.defaults['crossrefs-hover'] !== false && doc.targets.get(id)?.length === 1) {
      previews.set(id, { start, end, depth: stack.length })
    }
  }
  const diagramFiles = new Set<string>()
  const visibleEquations = new Set<number>()
  const options = ['callout-icon', 'callout-appearance', 'fig-align', 'fig-cap-location', 'tbl-cap-location', 'lst-cap-location', 'cap-location',
    'code-fold', 'code-summary', 'code-overflow', 'code-line-numbers', 'lightbox'].map(key => scalar(doc.defaults[key]))
  const execution = mapping(doc.defaults.execute)
  options.push(...['echo', 'eval', 'include', 'output'].map(key => scalar(execution[key])))
  if (Array.isArray(doc.defaults['tbl-colwidths'])) options.push(doc.defaults['tbl-colwidths'].map(scalar).join(','))
  const defaults = options.some(v => v !== undefined) ? signature(JSON.stringify(options)) : ''
  const settings = defaults ? ' data-qmd-settings="' + defaults + '"' : ''
  let hiddenEnd = -1
  let shortcodeEndLine = -1
  for (let i = 0; i < lines.length; i++) {
    const block = doc.divs.get(i)
    const current = stack[stack.length - 1]
    let prefix = '> '.repeat(stack.length)
    const wrapped = doc.wrappedAttributes.get(i)
    let line = wrapped?.text ?? lines[i]
    if (block && i > hiddenEnd && readingVisibility(block.attributes, doc.defaults) === false) hiddenEnd = block.end
    const cell = doc.cells.get(i)
    if (cell?.executable && (cell.options.include ?? scalar(execution.include)) === 'false') hiddenEnd = Math.max(hiddenEnd, cell.end)
    if (i <= hiddenEnd || wrapped && i > wrapped.start) { output.push(prefix.trimEnd()); continue }
    const shortcode = doc.multilineShortcodes.get(i)
    if (shortcode) {
      shortcodeEndLine = shortcode.end
      output.push(prefix + projectLine(shortcode.source, doc, path))
      continue
    }
    if (i <= shortcodeEndLine) { output.push(prefix.trimEnd()); continue }
    if (block) {
      recordPreview(block.attributes.id, i, block.end)
      const kind = block.kind.startsWith('callout-') ? block.kind.slice(8) : 'qmd-' + block.kind
      const collapse = block.attributes.values.collapse
      const fold = collapse === 'true' ? '-' : collapse === 'false' ? '+' : ''
      const ref = references?.get(block.attributes.id)
      let title = projectInline(blockTitle(block, doc.language), doc)
      if (ref && block.kind === 'theorem') title = escapeHtml(ref.title) + (block.title ? ' (' + title + ')' : '')
      if (ref && block.kind.startsWith('callout-')) title = escapeHtml(ref.title) + (block.title ? ': ' + title : '')
      if (block.kind.startsWith('content-') && readingVisibility(block.attributes, doc.defaults) === true) title = ''
      line = '> [!' + kind + ']' + fold + ' <span data-qmd-block="' + i + '" data-qmd-source="' + escapeHtml(line) + '"' + settings + '></span>' + title
      stack.push(block)
    } else if (current?.end === i) {
      stack.pop()
      prefix = '> '.repeat(stack.length)
      line = ''
    } else if (current?.titleLine === i) line = ''
    else if (cell) {
      const { listing, result, hideCode } = cellPresentation(cell, doc)
      if (listing) recordPreview(listing.id, i, cell.end)
      if (result || !listing && !hideCode) recordPreview(cell.options.label, i, cell.end)
      if (path && cell.diagram && cell.options.file) {
        const file = resolvePath(path, cell.options.file, doc.projectRoot)
        if (file) diagramFiles.add(file)
      }
      line = line.replace(/\{.*\}\s*$/, info => {
        const captions = [listing, result].map(cap => cap && [cap.id && references?.get(cap.id)?.caption, cap.text && projectInline(cap.text, doc)])
        const key = signature((info.trim() === '{' + cell.language + '}' ? '' : info) + JSON.stringify(captions) + doc.language)
        return 'qmd-cell-' + i + '-' + (cell.language || 'text') + defaults + key
      })
    } else if (doc.literals.has(i)) {
      if (doc.equations.has(i)) visibleEquations.add(i)
      const attrs = doc.attributes.get(i)
      if (attrs) {
        const start = doc.equations.get(i)
        if (start !== undefined) recordPreview(attrs.data.id, start, i)
        line = line.slice(0, attrs.from)
        const tag = doc.numbering?.equationTags.get(i)
        if (tag) line = line.replace(/\$\$(\s*)$/, (_, spaces: string) => '\\tag{' + tag + '}$$' + spaces)
      }
    } else {
      const attrs = doc.attributes.get(i)
      const image = doc.images.get(i)
      if (doc.tableCaptions.has(i)) {
        line = tableCaptionLines.has(i) ? '' : '<span class="qmd-table-caption" data-qmd-id="' + escapeHtml(attrs?.data.id ?? '') + '">' +
          escapeHtml(references?.get(attrs?.data.id ?? '')?.caption ?? '') + doc.tableCaptions.get(i) + '</span>'
      } else if (image) {
        recordPreview(image.attributes?.id, i, i)
        const sourceAttrs = attrs ? escapeHtml(line.slice(attrs.from)) : ''
        line = attrs ? line.slice(0, attrs.from) : line
        const caption = (references?.get(image.attributes?.id ?? '')?.caption ?? '') + projectInline(image.caption, doc)
        line += '<span data-qmd-figure="' + i + '" data-qmd-source="' + sourceAttrs + signature(caption) + '"' + settings + '></span>'
      } else if (doc.headings.has(i)) {
        if (attrs?.data.id) recordPreview(attrs.data.id, i, i)
        if (attrs) line = line.slice(0, attrs.from) + '<span data-qmd-attrs="' + i + '" data-qmd-source="' + escapeHtml(line.slice(attrs.from)) + '"></span>'
        const number = doc.numbering?.headings.get(i)
        if (number) line = line.replace(/^ {0,3}(?:#{1,6}\s+)?/, start => start + number + ' ')
      }
      line = paragraphs?.get(i) ?? projectLine(line, doc, path)
      if (captionStarts.has(i)) line = escapeHtml(captionStarts.get(i)!) + line
      if (doc.tableHeaders.has(i)) {
        const caption = doc.tableHeaders.get(i)
        if (caption != null) {
          const attrs = doc.attributes.get(caption)?.data
          if (attrs?.id) {
            let end = i + 1
            while (lines[end + 1]?.trim() && lines[end + 1].includes('|')) end++
            recordPreview(attrs.id, i, end)
          }
          const captionPrefix = references?.get(attrs?.id ?? '')?.caption ?? ''
          const hash = signature(doc.lines[caption] + captionPrefix + projectInline(doc.tableCaptions.get(caption) ?? '', doc) + defaults)
          const marker = '<span data-qmd-table-caption="' + caption + '" data-qmd-source="' + hash + '"></span>'
          line = line.replace(/(\|?\s*)$/, (_, end: string) => marker + end)
        }
        const widths = (caption != null && doc.attributes.get(caption)?.data.values['tbl-colwidths']) || doc.defaults['tbl-colwidths']
        if (typeof widths === 'string' || Array.isArray(widths)) {
          const marker = '<span data-qmd-table-widths="' + escapeHtml(String(widths)) + '"></span>'
          line = line.replace(/(\|?\s*)$/, (_, end: string) => marker + end)
        }
      }
    }
    output.push(prefix + line)
  }
  const preview = (id: string) => {
    const range = previews.get(id)
    if (!range) return
    const end = doc.headings.has(range.start) ? sectionLeadEnd(doc, range.start) : range.end
    return output.slice(range.start, end + 1).map(line => line.slice(range.depth * 2)).join('\n')
  }
  return { source, text: output.join('\n'), lines, offsets, doc, diagramFiles, visibleEquations, preview }
}
