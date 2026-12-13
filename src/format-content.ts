import { diffArrays, diffChars } from 'diff'
import type { SyntaxNode } from '@lezer/common'
import { format_qmd_with_options } from '../vendor/panache/bindings.mjs'
import { documentTree, frontmatterLength, markdown, markdownContainers, replaceSpans, type Span } from './format-markdown.ts'
import { formattingStructure, wrappedBlockAttributes } from './syntax.ts'

export interface FormatEdit extends Span { insert: string }
export type FormatScope = 'document' | 'block' | 'opener' | 'line'

interface CodeGroup extends Span { blocks: Span[] }

function unfinishedMarkup(context: SyntaxNode, body: string) {
  const lines = ['']
  for (let node = context.firstChild; node; node = node.nextSibling) {
    if (markdownContainers.has(node.name) || node.name === 'ListItem') {
      if (unfinishedMarkup(node, body)) return true
      lines.push('')
      continue
    }
    if (['FencedCode', 'CodeBlock', 'ListMark', 'QuoteMark'].includes(node.name)) {
      lines.push('')
      continue
    }
    let text = body.slice(node.from, node.to)
    if (/[`~]{3}/.test(text) && node.name !== 'CommentBlock') {
      const inline: FormatEdit[] = [], offset = node.from
      node.cursor().iterate(child => {
        if (child.name === 'InlineCode' && !body.slice(child.from, child.to).includes('\n')) {
          inline.push({ from: child.from - offset, to: child.to - offset, insert: ' ' })
        }
      })
      text = replaceSpans(text, inline)
      if (/(?:^|[ \t>])(?:`{3,}[^`\n]*|~{3,}[^~\n]*)$/m.test(text)) return true
    }
    lines.push(context.name === 'Document' ? text : text.replace(/\n[ \t>]+/g, '\n'))
  }
  const markup = lines.join('\n')
  return /:{3}|\$\$|<!--|<(?:pre|script|style|textarea)\b/i.test(markup) && formattingStructure(markup).unfinished
}

function inspectMarkdown(text: string, scope: 'document' | 'block') {
  const groups: CodeGroup[] = []
  const start = frontmatterLength(text)
  let unfinished = start < 0
  if (start < 0 || start === text.length) return { groups, unfinished }
  const body = text.slice(start)
  const tree = scope === 'document' ? documentTree(body) : markdown.parse(body)
  for (let root = tree.topNode.firstChild; root; root = root.nextSibling) {
    const blocks: Span[] = []
    root.cursor().iterate(node => {
      if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return
      if (node.name === 'FencedCode' && node.node.getChildren('CodeMark').length < 2) unfinished = true
      blocks.push({ from: start + node.from, to: start + node.to })
      return false
    })
    if (blocks.length) {
      groups.push({ from: text.lastIndexOf('\n', start + root.from - 1) + 1, to: start + root.to, blocks })
    }
  }
  return { groups, unfinished: unfinished || unfinishedMarkup(tree.topNode, body) }
}

function panache(text: string) {
  return format_qmd_with_options(text, undefined, 'quarto', 'preserve', 'preserve', 'lf', 'preserve', 'verbatim',
    'preserve', undefined, undefined, undefined, undefined, 'preserve')
}

function format(text: string) {
  if (!/[^\s#]#+[ \t]*(?:\{|\r?$)|^ {0,3}#{1,6}[ \t]+[^\r\n]*\{[^}\r\n]*$/m.test(text)) return panache(text)
  const lines = text.split('\n')
  const protectedText: string[] = []
  let marker = 'quarto-adapter-heading-'
  while (text.includes(marker)) marker += marker
  const protect = (value: string) => marker + protectedText.push(value) + '-end'
  for (let i = 0; i < lines.length; i++) {
    if (!/(?:^|[ \t>])#{1,6}[ \t]+/.test(lines[i])) continue
    const prefix = /^ {0,3}#{1,6}[ \t]+/.exec(lines[i])?.[0]
    const wrapped = prefix && wrappedBlockAttributes(lines, i)
    if (prefix && wrapped) {
      const heading = lines.slice(i, wrapped.end + 1).join('\n')
      lines[i] = prefix + protect(heading.slice(prefix.length))
      for (let j = i + 1; j <= wrapped.end; j++) lines[j] = ''
      i = wrapped.end
    } else lines[i] = lines[i].replace(/([^\s#])(#+)(?=[ \t]*(?:\{|\r?$))/g,
      (_, preceding: string, hashes: string) => preceding + protect(hashes))
  }
  if (!protectedText.length) return panache(text)
  const result = panache(lines.join('\n'))
  let restored = 0
  const output = result.replace(new RegExp(marker + '(\\d+)-end', 'g'), (_, index: string) => {
    if (Number(index) !== restored + 1) return marker
    return protectedText[restored++]
  })
  return restored === protectedText.length && !output.includes(marker) ? output : text
}

function preserveAdjacentWhitespace(original: string, formatted: string, codeBefore: boolean, codeAfter: boolean) {
  if (!original.trim()) return codeBefore && codeAfter ? original : formatted
  if (codeBefore) formatted = original.slice(0, original.length - original.trimStart().length) + formatted.trimStart()
  if (codeAfter) formatted = formatted.trimEnd() + original.slice(original.trimEnd().length)
  return formatted
}

function formatWithProtectedCode(source: string, groups: CodeGroup[], tag: string, wholeGroups: boolean) {
  const masks: FormatEdit[] = []
  const fence = '```'
  for (const group of groups) {
    const first = masks.length
    for (const block of group.blocks) {
      const closingLine = source.slice(source.lastIndexOf('\n', block.to - 1) + 1, block.to)
      const close = /^([ \t>]*)(?:`{3,}|~{3,})[ \t]*$/.exec(closingLine)
      if (wholeGroups || !close || !/^(?:`{3}|~{3})/.test(source.slice(block.from, block.from + 3))) {
        masks.length = first
        masks.push({ from: group.from, to: group.to, insert: fence + '\n' + tag + first + '\n' + fence })
        break
      }
      const from = source.lastIndexOf('\n', block.from - 1) + 1
      const prefix = source.slice(from, block.from)
      const continuation = '\n' + close[1]
      masks.push({ from, to: block.to, insert: prefix + fence + continuation + tag + masks.length + continuation + fence })
    }
  }
  const formatted = format(replaceSpans(source, masks))
  const parts: string[] = []
  let originalEnd = 0, formattedEnd = 0
  for (const mask of masks) {
    const at = formatted.indexOf(mask.insert, formattedEnd), end = at + mask.insert.length
    if (at < 0 || at > 0 && formatted[at - 1] !== '\n' || end < formatted.length && formatted[end] !== '\n') return
    const between = formatted.slice(formattedEnd, at), original = source.slice(originalEnd, mask.from)
    if (between.includes(tag) || !!original.trim() !== !!between.trim()) return
    parts.push(preserveAdjacentWhitespace(original, between, formattedEnd > 0, true), source.slice(mask.from, mask.to))
    originalEnd = mask.to
    formattedEnd = end
  }
  const tail = formatted.slice(formattedEnd), original = source.slice(originalEnd)
  if (tail.includes(tag) || !!original.trim() !== !!tail.trim()) return
  return parts.join('') + preserveAdjacentWhitespace(original, tail, true, false)
}

export function formatContent(source: string, scope: FormatScope = 'document') {
  if (!source.trim()) return source
  if (scope === 'opener') {
    const fence = /^( *:{3,})/.exec(source)?.[1]
    if (!fence) return source
    const formatted = format(source + '\nquarto-body\n' + fence).split('\n')
    if (formatted.length !== 4 || formatted[1] !== 'quarto-body') return source
    return formatted[0].replace(/^ *:{3,}/, fence)
  }
  const structure = scope === 'line' ? undefined : inspectMarkdown(source, scope)
  if (structure?.unfinished) return source
  let result: string
  if (structure?.groups.length) {
    let tag = 'quarto-adapter-code-'
    while (source.includes(tag)) tag += tag
    result = formatWithProtectedCode(source, structure.groups, tag, false) ??
      formatWithProtectedCode(source, structure.groups, tag, true) ?? source
  } else result = format(source)
  if (scope !== 'document' && !source.endsWith('\n')) result = result.replace(/\n$/, '')
  if (scope === 'line' && result.includes('\n')) return source
  return result
}

function whitespaceEdits(source: string, result: string) {
  const whitespace = (text: string, at: number) => {
    const code = text.charCodeAt(at)
    return code === 32 || code === 9 || code === 10 || code === 13
  }
  const edits: FormatEdit[] = []
  let oldPos = 0, newPos = 0
  while (oldPos < source.length || newPos < result.length) {
    if (source[oldPos] === result[newPos]) { oldPos++; newPos++; continue }
    const from = oldPos, start = newPos
    while (whitespace(source, oldPos)) oldPos++
    while (whitespace(result, newPos)) newPos++
    if (source[oldPos] !== result[newPos]) return
    edits.push({ from, to: oldPos, insert: result.slice(start, newPos) })
  }
  return edits
}

function appendTextEdits(edits: FormatEdit[], original: string, formatted: string, offset: number) {
  if (original === formatted) return
  const chars = diffChars(original, formatted, { timeout: 75 })
  if (!chars) { edits.push({ from: offset, to: offset + original.length, insert: formatted }); return }
  let from = offset, to = offset, insert = ''
  const flush = () => {
    if (from !== to || insert) edits.push({ from, to, insert })
    insert = ''
  }
  for (const change of chars) {
    if (change.added) insert += change.value
    else if (change.removed) to += change.value.length
    else { flush(); to += change.value.length; from = to }
  }
  flush()
}

function lineKey(line: string) {
  return line.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim() || line.trim().replace(/(.)\1+/gu, '$1')
}

export function formatEdits(source: string, result: string): FormatEdit[] {
  if (source === result) return []
  const spaces = whitespaceEdits(source, result)
  if (spaces) return spaces
  const original = source.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const formatted = result.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const alignment = diffArrays(original.map(lineKey), formatted.map(lineKey), { timeout: 400 })
  if (!alignment) return [{ from: 0, to: source.length, insert: result }]
  const edits: FormatEdit[] = []
  let oldLine = 0, newLine = 0, oldStart = 0, newStart = 0, offset = 0
  const appendUnmatched = () => {
    if (oldLine === oldStart && newLine === newStart) return
    const removed = original.slice(oldStart, oldLine).join('')
    appendTextEdits(edits, removed, formatted.slice(newStart, newLine).join(''), offset)
    offset += removed.length
  }
  for (const change of alignment) {
    if (change.added) newLine += change.count
    else if (change.removed) oldLine += change.count
    else {
      appendUnmatched()
      for (let i = 0; i < change.count; i++) {
        const line = original[oldLine++]
        appendTextEdits(edits, line, formatted[newLine++], offset)
        offset += line.length
      }
      oldStart = oldLine
      newStart = newLine
    }
  }
  appendUnmatched()
  return edits
}
