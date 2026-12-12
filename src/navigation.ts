import { around } from 'monkey-around'
import { EditorSuggest, FuzzySuggestModal, MarkdownView, Notice, parseLinktext, Plugin, TFile,
  type Editor, type EditorPosition, type EditorSuggestContext, type TAbstractFile, type Workspace } from 'obsidian'
import { isQmd, NoteIndex, type Destination } from './indexing'
import type { ProjectFiles } from './projects'
import { resourcePath, type ProjectContext } from './metadata'
import { Bibliographies, matchesCitation, shortAuthors, type Citation } from './citations'
import { bareCitationKey, citationAfterWord, inlineMatches } from './inline'
import { parseDocument, sourceTargets, type QuartoDocument } from './syntax'
import { label } from './language'
import type { Preferences } from './settings'

class DestinationPicker extends FuzzySuggestModal<Destination> {
  constructor(plugin: Plugin, private items: Destination[], private choose: (item: Destination) => void) {
    super(plugin.app)
    this.setPlaceholder(label('搜索 Quarto 标签、标题或文件名', 'Search Quarto labels, headings, or file names'))
  }
  getItems() { return this.items }
  getItemText(item: Destination) { return item.id + '　' + item.title + '　' + item.file.path }
  onChooseItem(item: Destination) { this.choose(item) }
}

interface ReferenceItem { id: string, title: string, path: string, citation?: Citation }

class ReferenceSuggest extends EditorSuggest<ReferenceItem> {
  private inserted = new WeakMap<Editor, { file: TFile, line: number, start: number, key: string }>()
  constructor(plugin: Plugin, private index: NoteIndex, private prefs: Preferences, private bibliography: Bibliographies,
    private document: (editor: Editor, file: TFile) => QuartoDocument) {
    super(plugin.app)
  }
  onTrigger(cursor: EditorPosition, editor: Editor, file: TFile | null) {
    if (!file || !isQmd(file.path) || !this.prefs.suggestLabels && !this.prefs.suggestCitations) return null
    const line = editor.getLine(cursor.line), before = line.slice(0, cursor.ch)
    const at = before.lastIndexOf('@')
    if (at < 0 || citationAfterWord(before, at)) return null
    const tail = before.slice(at + 1), selected = this.inserted.get(editor)
    if (selected?.file === file && selected.line === cursor.line && selected.start === at + 1 && tail.startsWith(selected.key) &&
      /^[\s,.)，]/.test(tail.slice(selected.key.length))) return null
    if (selected && (selected.file !== file || tail !== selected.key)) this.inserted.delete(editor)
    const query = tail.replace(/^\{/, '')
    const normalized = query.normalize('NFKC')
    if (!/^[\p{L}\p{M}\p{N}\p{Pd}\p{Pi}\p{Pf}_:.#$%&+?<>~/−'"(),、· ]*$/u.test(normalized) || /^\s/.test(normalized) ||
      !this.prefs.suggestCitations && normalized.includes(' ')) return null
    const doc = this.document(editor, file)
    if (doc.literals.has(cursor.line) || at >= (doc.attributes.get(cursor.line)?.from ?? line.length)) return null
    for (const { match, to } of inlineMatches(line, true)) {
      if (match.index >= at) break
      if (to > at) return null
    }
    return { start: { line: cursor.line, ch: at + 1 }, end: cursor, query }
  }
  async getSuggestions(context: EditorSuggestContext) {
    const { file, editor, query } = context
    const doc = this.document(editor, file)
    const labels = this.prefs.suggestLabels && !/\s/u.test(query)
      ? await this.index.suggestions(query, file, doc, 40) : []
    if (!this.prefs.suggestCitations) return labels
    const citations = await this.bibliography.suggestions(doc, file, query, 40)
    const bibliographic = new Set(citations.map(item => item.id))
    const targets = labels.filter(item => !bibliographic.has(item.id))
    return [...targets.slice(0, Math.max(20, 40 - citations.length)), ...citations].slice(0, 40)
  }
  renderSuggestion(item: ReferenceItem, el: HTMLElement) {
    if (item.citation) {
      const key = '@' + item.id
      el.addClass('qmd-citation-suggestion')
      el.title = item.path
      el.createDiv({ cls: 'qmd-citation-title', text: item.title || key })
      const details = [shortAuthors(item.citation), item.citation.year].filter(Boolean).join(' · ')
      el.createDiv({ cls: 'qmd-citation-details', text: details || item.path })
      if (item.title) el.createDiv({ cls: 'qmd-citation-key', text: key })
      return
    }
    el.createDiv({ text: '@' + item.id })
    el.createEl('small', { text: [item.title, item.path].filter(Boolean).join(' · ') })
  }
  selectSuggestion(item: ReferenceItem) {
    const ctx = this.context
    if (!ctx || !(item.citation ? this.prefs.suggestCitations : this.prefs.suggestLabels)) return
    const trigger = this.onTrigger(ctx.editor.getCursor(), ctx.editor, ctx.file)
    if (!trigger || trigger.start.line !== ctx.start.line || trigger.start.ch !== ctx.start.ch) return
    if (!(item.citation ? matchesCitation(item.citation, trigger.query) : item.id.toLowerCase().includes(trigger.query.toLowerCase()))) return
    const line = ctx.editor.getLine(ctx.start.line), braced = line[ctx.start.ch] === '{'
    const key = braced || !bareCitationKey.test(item.id) ? '{' + item.id + '}' : item.id
    const end = { ...trigger.end }
    for (const { match, to } of inlineMatches(line)) {
      if (match.index === ctx.start.ch - 1 && (match.groups?.id || match.groups?.bracedId)) end.ch = Math.max(end.ch, to)
    }
    if (braced && end.ch === trigger.end.ch && line[end.ch] === '}') end.ch++
    this.inserted.set(ctx.editor, { file: ctx.file, line: ctx.start.line, start: ctx.start.ch, key })
    ctx.editor.replaceRange(key, ctx.start, end)
  }
}

export class Navigation {
  private editorDocuments = new WeakMap<Editor, { path: string, source: string, context: ProjectContext, doc: QuartoDocument }>()
  readonly bibliography: Bibliographies
  constructor(private plugin: Plugin, private index: NoteIndex, private projects: ProjectFiles, private prefs: Preferences) {
    this.bibliography = new Bibliographies(plugin.app.vault)
  }

  invalidateEditor(editor: Editor) { this.editorDocuments.delete(editor) }

  documentFor(editor: Editor, path: string, source?: string) {
    const active = this.editorDocuments.get(editor)
    const context = this.projects.forFile(path)
    if (active?.path === path && active.context === context && (source === undefined || source === active.source)) return active.doc
    source ??= editor.getValue()
    const doc = parseDocument(source, context, path)
    this.editorDocuments.set(editor, { path, source, context, doc })
    return doc
  }

  start() {
    const { plugin, index } = this
    const invalidate = (file: TAbstractFile) => { if (file instanceof TFile) this.bibliography.invalidate(file) }
    const { vault } = plugin.app
    plugin.registerEvent(vault.on('modify', invalidate))
    plugin.registerEvent(vault.on('delete', invalidate))
    plugin.registerEvent(vault.on('rename', invalidate))
    const go = this.go.bind(this)
    plugin.registerEditorSuggest(new ReferenceSuggest(plugin, this.index, this.prefs, this.bibliography,
      (editor, file) => this.documentFor(editor, file.path)))
    plugin.addCommand({ id: 'go-to-label', name: label('跳转到 Quarto 标签', 'Go to Quarto label'), callback: async () => {
      const file = plugin.app.workspace.getActiveFile()
      const scope = file && isQmd(file.path) ? await index.scope(file, await this.currentDocument(file)) : undefined
      this.pick(Array.from(index.all(scope)), false)
    } })
    plugin.register(around(plugin.app.workspace, {
      openLinkText: next => async function(this: Workspace, link, source, newLeaf, state) {
        const parsed = parseLinktext(link)
        if (parsed.subpath.startsWith('#') && !parsed.subpath.startsWith('#^')) {
          const file = plugin.app.metadataCache.getFirstLinkpathDest(parsed.path, source)
          if (file && isQmd(file.path)) {
            const targets = index.inFile(parsed.subpath.slice(1), file)
            if (targets.length === 1) {
              await go(targets[0], newLeaf, state)
              return
            }
          }
        }
        return next.call(this, link, source, newLeaf, state)
      }
    }))
  }

  private async currentDocument(file: TFile) {
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView)
    if (view?.file === file && view.getMode() === 'source') return this.documentFor(view.editor, file.path, view.editor.getValue())
    return parseDocument(await this.plugin.app.vault.cachedRead(file), this.projects.forFile(file.path), file.path)
  }

  async follow(id: string, source: string, newLeaf = false, doc?: QuartoDocument) {
    const file = this.plugin.app.vault.getFileByPath(source)
    if (!file) return
    doc ??= await this.currentDocument(file)
    const local = sourceTargets(doc.targets, id)
    const targets = local.length ? local.map(target => ({ ...target, file })) : this.index.find(id, await this.index.scope(file, doc))
    if (!targets.length) { new Notice(label('找不到 Quarto 标签 @', 'Quarto label not found: @') + id); return }
    if (targets.length > 1) this.pick(targets, newLeaf)
    else void this.go(targets[0], newLeaf)
  }

  openResource(resource: string, source: string, newLeaf: boolean) {
    if (/^https?:\/\//i.test(resource)) { window.open(resource, '_blank', 'noopener'); return }
    const { path, subpath } = parseLinktext(resource)
    const resolved = resourcePath(path, source, this.projects.forFile(source).root)
    const file = resolved && this.plugin.app.vault.getFileByPath(resolved)
    if (!file) { new Notice(label('找不到 Quarto 引用的文件 ', 'Quarto file not found: ') + path); return }
    void this.plugin.app.workspace.openLinkText(file.path + subpath, source, newLeaf)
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
