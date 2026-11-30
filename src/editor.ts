import { StateEffect, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { editorInfoField, editorLivePreviewField, loadPrism } from 'obsidian'
import { isQmd } from './indexing'
import { Navigation } from './navigation'
import type { ProjectFiles } from './projects'
import { dimension, inlineClasses, textStyle } from './projection'
import { conditionLabel, inlineParts } from './inline'
import { blockTitle, parseDocument, type CodeCell, type DivBlock, type QuartoDocument } from './syntax'
import { shortcodeView } from './shortcodes'

const refresh = StateEffect.define<void>()
type PrismToken = string | { type: string, length: number }
interface Prism { languages: Record<string, object>; tokenize(text: string, grammar: object): PrismToken[] }

class Label extends WidgetType {
  constructor(readonly text: string, readonly className: string, readonly follow?: (id: string, event: MouseEvent) => void,
    readonly target?: string) { super() }
  eq(other: Label) { return this.text === other.text && this.className === other.className && this.follow === other.follow && this.target === other.target }
  toDOM(view: EditorView) {
    const follow = this.follow
    const label = view.dom.ownerDocument.createElement(follow ? 'a' : 'span')
    label.className = this.className
    label.textContent = this.text
    if (follow) {
      const id = this.target!
      label.setAttribute('href', this.className === 'qmd-resource' ? id : '#' + id)
      label.onclick = event => { event.preventDefault(); event.stopPropagation(); follow(id, event) }
    }
    return label
  }
  ignoreEvent() { return !!this.follow }
}

function atLine<T>(items: T[], line: number, start: (item: T) => number, end: (item: T) => number) {
  let lo = 0, hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (start(items[mid]) <= line) lo = mid + 1
    else hi = mid
  }
  const item = items[lo - 1]
  return item && line <= end(item) ? item : undefined
}

const startLine = (item: DivBlock | CodeCell) => item.start
const endLine = (item: DivBlock | CodeCell) => item.end

function insideBlock(doc: QuartoDocument, line: number) {
  let block = atLine(doc.roots, line, startLine, endLine)
  while (block?.children.length) {
    const child = atLine(block.children, line, startLine, endLine)
    if (!child) break
    block = child
  }
  return block
}

export function quartoEditor(navigation: Navigation, projects: ProjectFiles) {
  let prism: Prism | undefined
  let loading: Promise<void> | undefined
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet = Decoration.none
    private doc?: QuartoDocument
    private cells: CodeCell[] = []
    private colors = new Map<CodeCell, Range<Decoration>[]>()
    private path = ''
    private timer?: number
    private waiting = false
    private alive = true
    private awaitingColors = false
    private followReference = (id: string, event: MouseEvent) => {
      if (this.waiting) {
        window.clearTimeout(this.timer)
        this.signal()
      }
      const local = this.doc?.targets.get(id)
      navigation.follow(id, this.path, event.metaKey || event.ctrlKey, local?.length === 1 ? local[0].line : undefined)
    }
    private openResource = (path: string, event: MouseEvent) => navigation.openResource(path, this.path, event.metaKey || event.ctrlKey)

    private unsubscribe: () => void
    constructor(private view: EditorView) {
      this.rebuild()
      this.unsubscribe = projects.onChange(() => { if (isQmd(this.path)) this.signal() })
    }

    update(update: ViewUpdate) {
      const path = update.state.field(editorInfoField, false)?.file?.path ?? ''
      if (this.path !== path || update.transactions.some(t => t.effects.some(e => e.is(refresh)))) { this.rebuild(); return }
      if (!isQmd(path)) return
      if (update.docChanged) {
        if (update.state.doc.length < 48000) this.rebuild()
        else {
          this.decorations = this.decorations.map(update.changes)
          this.waiting = true
          window.clearTimeout(this.timer)
          this.timer = window.setTimeout(() => this.signal(), 90)
        }
      } else if (!this.waiting && (update.selectionSet || update.viewportChanged ||
        update.startState.field(editorLivePreviewField, false) !== update.state.field(editorLivePreviewField, false))) this.decorate()
    }

    destroy() { this.alive = false; this.unsubscribe(); window.clearTimeout(this.timer) }
    private signal() { if (this.alive) this.view.dispatch({ effects: refresh.of() }) }

    private rebuild() {
      const state = this.view.state
      this.path = state.field(editorInfoField, false)?.file?.path ?? ''
      this.waiting = false
      this.colors.clear()
      if (!isQmd(this.path)) {
        this.doc = undefined
        this.cells = []
        this.decorations = Decoration.none
        return
      }
      this.doc = parseDocument(state.doc.toString(), projects.forFile(this.path), this.path)
      const editor = state.field(editorInfoField, false)?.editor
      if (editor) navigation.editorDocuments.set(editor, { path: this.path, doc: this.doc })
      this.cells = Array.from(this.doc.cells.values())
      if (this.cells.length && !prism && !loading) {
        loading = loadPrism().then(value => { prism = value }).catch(() => {})
      }
      if (this.cells.length && !prism && !this.awaitingColors && loading) {
        this.awaitingColors = true
        loading.then(() => { this.awaitingColors = false; if (prism) this.signal() })
      }
      this.decorate()
    }

    private highlight(cell: CodeCell, from: number, to: number, ranges: Range<Decoration>[]) {
      const grammar = prism?.languages[cell.language]
      if (!prism || !Object.hasOwn(prism.languages, cell.language) || typeof grammar !== 'object' || !grammar) return
      const text = this.view.state.doc
      if (cell.start + 2 > text.lines) return
      const begin = text.line(cell.start + 2).from
      const finish = cell.end >= text.lines ? text.length : text.line(cell.end + 1).from
      if (finish <= begin || from >= finish || to <= begin) return
      const whole = finish - begin < 32000
      let tokens = whole ? this.colors.get(cell) : undefined
      if (!tokens) {
        let offset = whole ? begin : Math.max(from, begin)
        const end = whole ? finish : Math.min(to, finish)
        tokens = []
        for (const token of prism.tokenize(text.sliceString(offset, end), grammar)) {
          const next = offset + token.length
          if (typeof token !== 'string' && next > offset) {
            tokens.push(Decoration.mark({ class: 'qmd-token token ' + token.type }).range(offset, next))
          }
          offset = next
        }
        if (whole) this.colors.set(cell, tokens)
      }
      for (const token of tokens) if (token.to > from && token.from < to) {
        ranges.push(token.value.range(Math.max(token.from, from), Math.min(token.to, to)))
      }
    }

    private decorate() {
      const doc = this.doc
      if (!doc) return
      const view = this.view, state = view.state
      const live = state.field(editorLivePreviewField, false)
      const ranges: Range<Decoration>[] = []
      const decorated = new Set<number>()
      for (const visible of view.visibleRanges) {
        const first = state.doc.lineAt(visible.from).number, last = state.doc.lineAt(visible.to).number
        const colored = new Set<CodeCell>()
        for (let number = first; number <= last; number++) {
          const i = number - 1, line = state.doc.line(number)
          const cell = atLine(this.cells, i, startLine, endLine)
          if (cell && !colored.has(cell)) {
            this.highlight(cell, visible.from, visible.to, ranges)
            colored.add(cell)
          }
          if (!live || !line.length || decorated.has(i)) continue
          decorated.add(i)
          const editing = state.selection.ranges.some(range => range.from <= line.to && range.to >= line.from)
          const replace = (from: number, to: number, widget?: Label) => {
            if (!editing && to > from) ranges.push(Decoration.replace({ widget }).range(line.from + from, line.from + to))
          }
          const attrs = doc.attributes.get(i)
          if (doc.literals.has(i)) {
            if (attrs) replace(attrs.from, line.length)
            continue
          }
          const block = insideBlock(doc, i)
          if (block) {
            ranges.push(Decoration.line({ class: 'qmd-editor-block qmd-editor-' + block.kind }).range(line.from))
            if (i === block.start || i === block.end) {
              const title = block.titleLine >= 0 ? blockTitle({ ...block, title: '' }) : blockTitle(block)
              const label = i === block.start && title ? new Label(title, 'qmd-editor-title') : undefined
              replace(0, line.length, label)
              continue
            }
          }
          const image = doc.images.get(i)
          if (doc.tableCaptions.has(i)) {
            ranges.push(Decoration.line({ class: 'qmd-table-caption' }).range(line.from))
            replace(0, /^(?:Table:|:)\s+/i.exec(line.text)?.[0].length ?? 0)
          }
          if (image) {
            const width = dimension(image.attributes?.values.width)
            ranges.push(Decoration.line({ attributes: { class: 'qmd-editor-figure', style: width ? '--qmd-width: ' + width : '' } }).range(line.from))
            if (image.caption && !editing) ranges.push(Decoration.widget({
              widget: new Label(image.caption, 'qmd-editor-caption'), side: 1
            }).range(line.to))
          }
          if (editing) continue
          const inline = inlineParts(line.text, doc.targets, doc.crossrefKinds)
          if (attrs && !inline.some(p => p.attributes && p.to === line.text.trimEnd().length)) replace(attrs.from, line.length)
          for (const part of inline) {
            if (part.kind === 'reference') {
              replace(part.from, part.to, new Label('@' + part.text, 'qmd-reference', this.followReference, part.target))
            } else if (part.kind === 'link' || part.kind === 'code' || part.kind === 'raw') {
              replace(part.from + part.text.length, part.to)
              if (part.kind === 'code' && part.attributes) ranges.push(Decoration.mark({
                class: inlineClasses(part.attributes), attributes: { style: textStyle(part.attributes) }
              }).range(line.from + part.from, line.from + part.from + part.text.length))
            } else if (part.kind === 'shortcode') {
              const value = shortcodeView(part.text, doc)
              if (value.kind === 'resource') replace(part.from, part.to, new Label(value.text, 'qmd-resource', this.openResource, value.path))
              else if (value.kind !== 'literal' || value.text !== part.text) replace(part.from, part.to, new Label(value.text, 'qmd-' + value.kind))
            } else {
              const inner = part.from + 1, end = inner + part.text.length
              replace(part.from, inner)
              replace(end, part.to)
              if (end > inner) ranges.push(Decoration.mark({ class: part.attributes ? inlineClasses(part.attributes) : 'qmd-' + part.kind,
                attributes: part.attributes ? { style: textStyle(part.attributes), title: part.attributes.values.title ?? conditionLabel(part.attributes) } : undefined }).range(line.from + inner, line.from + end))
            }
          }
        }
      }
      this.decorations = Decoration.set(ranges, true)
    }
  }, { decorations: value => value.decorations })
}
