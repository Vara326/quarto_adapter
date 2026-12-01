import { parseAttributes } from './inline.ts'
import { endAttributes, formattingStructure } from './syntax.ts'
import { documentTree, frontmatterLength, markdownContainers, replaceSpans } from './format-markdown.ts'
import type { FormatScope } from './format-content.ts'

export interface TypedLine { from: number, to: number, number: number, entered: boolean }

export function typedRegion(source: string, line: TypedLine) {
  const content = source.slice(line.from, line.to)
  const opener = /^( {0,3}:{3,})[ \t]*(\{.*\})[ \t]*$/.exec(content)
  const close = line.entered && /^ {0,3}:{3,}[ \t]*$/.test(content)
  const attributed = /^(?:#{1,6}\s|!\[)/.test(content) && endAttributes(content)
  if (!(opener && parseAttributes(opener[2])) && !close && !attributed) return
  const front = frontmatterLength(source)
  if (front < 0 || line.from < front) return
  const tree = documentTree(source.slice(front))
  for (let node = tree.resolveInner(line.to - front - 1); node; node = node.parent!) {
    if (markdownContainers.has(node.name) || ['FencedCode', 'CodeBlock', 'InlineCode', 'HTMLBlock', 'CommentBlock'].includes(node.name)) return
  }
  const hidden = []
  for (let root = tree.topNode.firstChild; root; root = root.nextSibling) {
    if (markdownContainers.has(root.name) || root.name === 'FencedCode' || root.name === 'CodeBlock') {
      const from = front + root.from, to = front + root.to
      hidden.push({ from, to, insert: source.slice(from, to).replace(/[^\n]+/g, '') })
    }
  }
  const doc = formattingStructure(replaceSpans(source, hidden))
  const index = line.number - 1
  if (doc.literals.has(index)) return
  let from = line.from
  let scope: FormatScope = opener ? 'opener' : 'line'
  if (close) {
    const block = Array.from(doc.divs.values()).find(block => block.end === index)
    if (!block) return
    for (let i = index; i > block.start; i--) from = source.lastIndexOf('\n', from - 2) + 1
    scope = 'block'
  }
  return { from, to: line.to, scope }
}
