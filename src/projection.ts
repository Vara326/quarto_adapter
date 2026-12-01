import { conditionLabel, inlineParts, readingVisibility, type Attributes } from './inline.ts'
import { blockTitle, parseDocument, type DivBlock, type QuartoDocument } from './syntax.ts'
import { mapping, resolvePath, scalar, type ProjectContext } from './metadata.ts'
import { shortcodeEnd, shortcodeView } from './shortcodes.ts'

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


export function projectInline(text: string, doc: QuartoDocument) {
  if (!/[@{~^]/.test(text)) return text
  const parts = inlineParts(text, doc.targets, doc.crossrefKinds)
  let output = '', end = 0
  for (const p of parts) {
    output += text.slice(end, p.from)
    if (p.kind === 'reference') output += '<a class="qmd-reference" data-qmd-ref="' + escapeHtml(p.target!) + '" href="#' + escapeHtml(p.target!) + '">@' + escapeHtml(p.text) + '</a>'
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
        output += '<span class="' + inlineClasses(a) + '" data-qmd-id="' + escapeHtml(a.id) + '" title="' + escapeHtml(a.values.title ?? conditionLabel(a)) + '" style="' + textStyle(a) + '"' + cellAttrs + '>' + projectInline(p.text, doc) + '</span>'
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
}

function projectLine(text: string, doc: QuartoDocument, path?: string) {
  const raw = text.trim()
  if (path && raw.startsWith('{{<') && shortcodeEnd(raw, 0) === raw.length) {
    const view = shortcodeView(raw, doc)
    if (view.path && !/[#[\]|\r\n]/.test(view.path)) {
      const include = view.resource === 'include' && /\.(?:qmd|md)$/i.test(view.path)
      const video = view.resource === 'video' && /\.(?:mp4|m4v|mov|webm|ogv)$/i.test(view.path)
      const target = resolvePath(path, view.path, doc.projectRoot)
      if ((include || video) && target && target !== path && !/[[\]|]/.test(target)) return '![[/' + target + ']]'
    }
  }
  return projectInline(text, doc)
}

function signature(text: string) {
  if (!text) return ''
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0
  return '-' + (hash >>> 0).toString(36)
}

export function project(source: string, context?: ProjectContext, path?: string): Projection {
  const doc = parseDocument(source, context, path)
  const lines = doc.lines
  const offsets = [0]
  for (const m of source.matchAll(/\r\n?|\n/g)) offsets.push(m.index + m[0].length)
  const stack: DivBlock[] = []
  const output: string[] = []
  const diagramFiles = new Set<string>()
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
    if (i <= hiddenEnd || wrapped && i > wrapped.start) { output.push(prefix.trimEnd()); continue }
    const shortcode = doc.multilineShortcodes.get(i)
    if (shortcode) {
      shortcodeEndLine = shortcode.end
      output.push(prefix + projectLine(shortcode.source, doc, path))
      continue
    }
    if (i <= shortcodeEndLine) { output.push(prefix.trimEnd()); continue }
    if (block) {
      const kind = block.kind.startsWith('callout-') ? block.kind.slice(8) : 'qmd-' + block.kind
      const collapse = block.attributes.values.collapse
      const fold = collapse === 'true' ? '-' : collapse === 'false' ? '+' : ''
      const title = block.kind.startsWith('content-') && readingVisibility(block.attributes, doc.defaults) === true ? '' : blockTitle(block)
      line = '> [!' + kind + ']' + fold + ' <span data-qmd-block="' + i + '" data-qmd-source="' + escapeHtml(line) + '"' + settings + '></span>' + projectInline(title, doc)
      stack.push(block)
    } else if (current?.end === i) {
      stack.pop()
      prefix = '> '.repeat(stack.length)
      line = ''
    } else if (current?.titleLine === i) line = ''
    else if (doc.cells.has(i)) {
      const cell = doc.cells.get(i)!
      if (path && cell.diagram && cell.options.file) {
        const file = resolvePath(path, cell.options.file, doc.projectRoot)
        if (file) diagramFiles.add(file)
      }
      line = line.replace(/\{.*\}\s*$/, info => {
        const caption = cell.options['fig-cap'] ?? cell.options['tbl-cap'] ?? cell.options['lst-cap'] ?? ''
        const key = signature((info.trim() === '{' + cell.language + '}' ? '' : info) + (caption.includes('{{<') ? projectInline(caption, doc) : ''))
        return 'qmd-cell-' + i + '-' + (cell.language || 'text') + defaults + key
      })
    } else if (doc.literals.has(i)) {
      const attrs = doc.attributes.get(i)
      if (attrs) line = line.slice(0, attrs.from)
    } else {
      const attrs = doc.attributes.get(i)
      const image = doc.images.get(i)
      if (doc.tableCaptions.has(i)) {
        line = '<span class="qmd-table-caption" data-qmd-id="' + escapeHtml(attrs?.data.id ?? '') + '">' + doc.tableCaptions.get(i) + '</span>'
      } else if (image) {
        const sourceAttrs = attrs ? escapeHtml(line.slice(attrs.from)) : ''
        line = attrs ? line.slice(0, attrs.from) : line
        line += '<span data-qmd-figure="' + i + '" data-qmd-source="' + sourceAttrs + '"' + settings + '></span>'
      } else if (attrs && doc.headings.has(i)) {
        line = line.slice(0, attrs.from) + '<span data-qmd-attrs="' + i + '" data-qmd-source="' + escapeHtml(line.slice(attrs.from)) + '"></span>'
      }
      line = projectLine(line, doc, path)
      if (doc.tableHeaders.has(i)) {
        const caption = doc.tableHeaders.get(i)
        const widths = (caption != null && doc.attributes.get(caption)?.data.values['tbl-colwidths']) || doc.defaults['tbl-colwidths']
        if (typeof widths === 'string' || Array.isArray(widths)) {
          const marker = '<span data-qmd-table-widths="' + escapeHtml(String(widths)) + '"></span>'
          line = line.replace(/(\|?\s*)$/, (_, end: string) => marker + end)
        }
      }
    }
    output.push(prefix + line)
  }
  return { source, text: output.join('\n'), lines, offsets, doc, diagramFiles }
}
