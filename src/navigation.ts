import { around } from 'monkey-around'
import { EditorSuggest, FuzzySuggestModal, MarkdownView, Notice, parseLinktext, Plugin, TFile,
  type Editor, type EditorPosition, type EditorSuggestContext, type Workspace } from 'obsidian'
import { isQmd, NoteIndex, type Destination } from './indexing'

class DestinationPicker extends FuzzySuggestModal<Destination> {
  constructor(plugin: Plugin, private items: Destination[], private choose: (item: Destination) => void) {
    super(plugin.app)
    this.setPlaceholder('搜索 Quarto 标签、标题或文件名')
  }
  getItems() { return this.items }
  getItemText(item: Destination) { return item.id + '　' + item.title + '　' + item.file.path }
  onChooseItem(item: Destination) { this.choose(item) }
}

class ReferenceSuggest extends EditorSuggest<Destination> {
  constructor(plugin: Plugin, private index: NoteIndex) { super(plugin.app) }
  onTrigger(cursor: EditorPosition, editor: Editor, file: TFile | null) {
    if (!isQmd(file?.path)) return null
    const m = /(?:^|[\s[(，。；（])@([\p{L}\p{N}_:.-]*)$/u.exec(editor.getLine(cursor.line).slice(0, cursor.ch))
    if (!m) return null
    return { start: { line: cursor.line, ch: cursor.ch - m[1].length }, end: cursor, query: m[1] }
  }
  getSuggestions(context: EditorSuggestContext) {
    return this.index.suggestions(context.query, context.file, 40)
  }
  renderSuggestion(item: Destination, el: HTMLElement) {
    el.createDiv({ text: '@' + item.id })
    el.createEl('small', { text: [item.title, item.file.path].filter(Boolean).join(' · ') })
  }
  selectSuggestion(item: Destination) {
    const ctx = this.context
    if (ctx) ctx.editor.replaceRange(item.id, ctx.start, ctx.end)
  }
}

export class Navigation {
  constructor(private plugin: Plugin, private index: NoteIndex) {}

  start() {
    const nav = this
    const { plugin } = this
    plugin.registerEditorSuggest(new ReferenceSuggest(plugin, this.index))
    plugin.addCommand({ id: 'go-to-label', name: '跳转到 Quarto 标签', callback: () => this.pick(this.index.all(), false) })
    plugin.register(around(plugin.app.workspace, {
      openLinkText: next => async function(this: Workspace, link, source, newLeaf, state) {
        const parsed = parseLinktext(link)
        if (parsed.subpath.startsWith('#') && !parsed.subpath.startsWith('#^')) {
          const file = plugin.app.metadataCache.getFirstLinkpathDest(parsed.path, source)
          if (file && isQmd(file.path)) {
            const targets = nav.index.find(parsed.subpath.slice(1), file.path).filter(t => t.file === file)
            if (targets.length === 1) {
              await nav.go(targets[0], newLeaf, state)
              return
            }
          }
        }
        return next.call(this, link, source, newLeaf, state)
      }
    }))
  }

  follow(id: string, source: string, newLeaf = false, localLine?: number) {
    const file = this.plugin.app.vault.getFileByPath(source)
    if (file && localLine !== undefined) { void this.go({ file, line: localLine, id }, newLeaf); return }
    const targets = this.index.find(id, source)
    if (!targets.length) { new Notice('找不到 Quarto 标签 @' + id); return }
    if (targets.length > 1) this.pick(targets, newLeaf)
    else void this.go(targets[0], newLeaf)
  }

  private pick(targets: Destination[], newLeaf: boolean) {
    new DestinationPicker(this.plugin, targets, item => { void this.go(item, newLeaf) }).open()
  }

  private async go(target: Pick<Destination, 'file' | 'line' | 'id'>, newLeaf: Parameters<Workspace['getLeaf']>[0] = false,
    state?: Parameters<Workspace['openLinkText']>[3]) {
    const leaf = this.plugin.app.workspace.getLeaf(newLeaf)
    const position = { line: target.line, ch: 0 }
    const eState = { ...state?.eState, line: target.line, startLoc: { line: target.line, col: 0 } }
    await leaf.openFile(target.file, { ...state, active: true, eState })
    if (leaf.view instanceof MarkdownView && leaf.view.getMode() === 'source') {
      leaf.view.editor.setCursor(position)
      leaf.view.editor.scrollIntoView({ from: position, to: position }, true)
    } else {
      leaf.setEphemeralState(eState)
      const view = leaf.view
      if (!(view instanceof MarkdownView)) return
      const win = view.containerEl.ownerDocument.defaultView
      win?.requestAnimationFrame(() => {
        if (view.file !== target.file || view.getMode() !== 'preview') return
        const hits = view.previewMode.containerEl.querySelectorAll<HTMLElement>('[data-qmd-id="' + CSS.escape(target.id) + '"]')
        if (hits.length !== 1) return
        const element = hits[0]
        for (let p: HTMLElement | null = element; p && p !== view.previewMode.containerEl; p = p.parentElement) {
          if (p.matches('.callout.is-collapsed')) p.querySelector<HTMLElement>(':scope > .callout-title')?.click()
          if (p.matches('.qmd-tab-panel[hidden]')) {
            p.parentElement?.querySelectorAll<HTMLButtonElement>(':scope > .qmd-tabs button')[Number(p.dataset.qmdTabIndex)]?.click()
          }
        }
        element.scrollIntoView({ block: 'nearest' })
      })
    }
  }
}
