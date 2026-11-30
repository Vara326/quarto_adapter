import { inlineParts, type Attributes } from './inline.ts'
import { blockTitle, parseDocument, type DivBlock, type QuartoDocument } from './syntax.ts'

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


function projectInline(text: string, doc: QuartoDocument) {
  if (!/[@{~^]/.test(text)) return text
  const parts = inlineParts(text, doc.targets)
  let output = '', end = 0
  for (const p of parts) {
    output += text.slice(end, p.from)
    if (p.kind === 'reference') output += '<a class="qmd-reference" data-qmd-ref="' + escapeHtml(p.text) + '" href="#' + escapeHtml(p.text) + '">@' + escapeHtml(p.text) + '</a>'
    else if (p.kind === 'link') {
      output += p.text + '<span data-qmd-link-attrs="' + escapeHtml(text.slice(p.from + p.text.length, p.to)) + '"></span>'
    } else if (p.kind === 'span') {
      const a = p.attributes!
      output += '<span class="' + inlineClasses(a) + '" data-qmd-id="' + escapeHtml(a.id) + '" title="' + escapeHtml(a.values.title ?? '') + '" style="' + textStyle(a) + '">' + p.text + '</span>'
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
}

export function project(source: string): Projection {
  const doc = parseDocument(source)
  const lines = source.split(/\r\n?|\n/)
  const offsets = [0]
  for (const m of source.matchAll(/\r\n?|\n/g)) offsets.push(m.index + m[0].length)
  const stack: DivBlock[] = []
  const output: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const block = doc.divs.get(i)
    const current = stack.at(-1)
    let prefix = '> '.repeat(stack.length)
    let line = lines[i]
    if (block) {
      const kind = block.kind.startsWith('callout-') ? block.kind.slice(8) : 'qmd-' + block.kind
      const collapse = block.attributes.values.collapse
      const fold = collapse === 'true' ? '-' : collapse === 'false' ? '+' : ''
      const title = blockTitle(block)
      line = '> [!' + kind + ']' + fold + ' <span data-qmd-block="' + i + '" data-qmd-source="' + escapeHtml(line) + '"></span>' + projectInline(title, doc)
      stack.push(block)
    } else if (current?.end === i) {
      stack.pop()
      prefix = '> '.repeat(stack.length)
      line = ''
    } else if (current?.titleLine === i) line = ''
    else if (doc.cells.has(i)) {
      line = line.replace(/\{.*\}\s*$/, 'qmd-cell-' + i + '-' + (doc.cells.get(i)!.language || 'text'))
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
        line += '<span data-qmd-figure="' + i + '" data-qmd-source="' + sourceAttrs + '"></span>'
      } else if (attrs && (doc.headings.has(i) || !/[\])]$/.test(line.slice(0, attrs.from).trimEnd()))) {
        line = line.slice(0, attrs.from) + '<span data-qmd-attrs="' + i + '" data-qmd-source="' + escapeHtml(line.slice(attrs.from)) + '"></span>'
      }
      line = projectInline(line, doc)
    }
    output.push(prefix + line)
  }
  return { source, text: output.join('\n'), lines, offsets, doc }
}
