import { TreeFragment, type Tree } from '@lezer/common'
import { parser, type BlockContext, type Line } from '@lezer/markdown'
import { exampleIndent, exampleMarker } from './inline.ts'

const definition = /^(?:\[\^[^\]\s]+\]:[ \t]*|[:~][ \t]+)/
const orderedItem = /^(?:\((?:[a-z]|[ivxlcdm]+|\d+|#)\)|(?:[a-z]|[ivxlcdm]+|#)[.)])[ \t]+/i

function pandocMarker(line: Line, context?: BlockContext) {
  if (line.indent - line.baseIndent >= 4) return
  const text = line.text.slice(line.pos)
  const marker = definition.exec(text)
  if (marker) return { length: marker[0].length, indent: 4 }
  const example = exampleMarker.exec(text)
  if (example) {
    const length = example[0].length
    return { length, indent: exampleIndent(text.slice(length), context?.peekLine() ?? '', line.countIndent(line.pos + length), line.indent) }
  }
  const item = orderedItem.exec(text)
  if (item) return { length: item[0].length, indent: line.countIndent(line.pos + item[0].length) - line.indent }
}

const quartoFence = (line: Line) => line.indent - line.baseIndent < 4 &&
  (line.text.startsWith(':::', line.pos) || line.text.startsWith('$$', line.pos))

export const markdown = parser.configure({
  defineNodes: [{
    name: 'PandocItem', block: true,
    composite(_context, line, indent) {
      if (line.pos === line.text.length) return true
      if (line.indent < line.baseIndent + indent) return false
      line.moveBaseColumn(line.baseIndent + indent)
      return true
    }
  }, { name: 'QuartoFence', block: true }],
  parseBlock: [{
    name: 'PandocItem', before: 'LinkReference',
    endLeaf: (_context, line) => !!pandocMarker(line),
    parse(context, line) {
      const marker = pandocMarker(line, context)
      if (!marker) return false
      context.startComposite('PandocItem', line.pos, marker.indent + line.indent - line.baseIndent)
      line.moveBase(line.pos + marker.length)
      return null
    }
  }, {
    name: 'QuartoFence', before: 'ATXHeading',
    endLeaf: (_context, line) => quartoFence(line),
    parse(context, line) {
      if (!quartoFence(line)) return false
      const fence = context.elt('QuartoFence', context.lineStart + line.pos, context.lineStart + line.text.length)
      context.nextLine()
      context.addElement(fence)
      return true
    }
  }]
})

let previous: { body: string, tree: Tree } | undefined

export function clearDocumentTree() { previous = undefined }

export function documentTree(body: string) {
  if (previous?.body === body) return previous.tree
  let fragments: readonly TreeFragment[] = []
  if (previous) {
    const old = previous.body
    let from = 0, oldEnd = old.length, newEnd = body.length
    while (from < oldEnd && from < newEnd && old.charCodeAt(from) === body.charCodeAt(from)) from++
    while (from < oldEnd && from < newEnd && old.charCodeAt(oldEnd - 1) === body.charCodeAt(newEnd - 1)) {
      oldEnd--
      newEnd--
    }
    const change = { fromA: from, fromB: from, toA: oldEnd, toB: newEnd }
    fragments = TreeFragment.applyChanges(TreeFragment.addTree(previous.tree), [change])
  }
  const tree = markdown.parse(body, fragments)
  previous = { body, tree }
  return tree
}

export function frontmatterLength(text: string) {
  if (!/^\uFEFF?---[ \t]*(?:\r?\n|$)/.test(text)) return 0
  const close = /\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text)
  return close ? close.index + close[0].length : -1
}

export interface Span { from: number, to: number }

export function replaceSpans(text: string, edits: (Span & { insert: string })[]) {
  const parts: string[] = []
  let pos = 0
  for (const edit of edits) {
    parts.push(text.slice(pos, edit.from), edit.insert)
    pos = edit.to
  }
  return parts.join('') + text.slice(pos)
}

export const markdownContainers = new Set(['Blockquote', 'BulletList', 'OrderedList', 'PandocItem'])
