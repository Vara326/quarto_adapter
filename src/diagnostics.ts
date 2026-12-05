import { ItemView, MarkdownView, Platform, Plugin, setIcon, TFile, type TAbstractFile, type WorkspaceLeaf } from 'obsidian'
import { isQmd, type NoteIndex } from './indexing'
import { clearDocumentTree } from './format-markdown'
import { label } from './language'
import { lintInputs, resolveLint, resourcePath, type LintInputs, type LintIssue } from './lint'
import type { ProjectContext } from './metadata'
import type { Navigation } from './navigation'
import type { ProjectFiles } from './projects'
import type { AdapterSettings } from './settings'
import { hasSourceTarget, parseDocument, subfigureParent, type QuartoDocument } from './syntax'

const viewType = 'quarto-document-diagnostics'
const title = () => label('Quarto 文档诊断', 'Quarto document diagnostics')
const checkNow = () => label('立即检查', 'Check now')
const countText = (count: number) => label(count + ' 个问题', count + (count === 1 ? ' issue' : ' issues'))
type IncludedDocument = Pick<QuartoDocument, 'targets' | 'includes'>

function message(issue: LintIssue) {
  const value = issue.value
  switch (issue.kind) {
    case 'reference': return label('找不到交叉引用 @', 'Unresolved cross-reference @') + value
    case 'duplicate': return label('重复定义标签 #', 'Duplicate label #') + value
    case 'citation': return label('参考文献中找不到 @', 'No bibliography entry for @') + value
    case 'image': return label('找不到图片 ', 'Cannot find image ') + value
    case 'resource': return label('找不到短代码引用的文件 ', 'Cannot find file used by shortcode ') + value
    case 'image-label': return label('找不到图片链接定义 ', 'No image link definition for ') + '[' + value + ']'
    case 'bibliography': return label('无法核对参考文献库 ', 'Could not check bibliography ') + value
    case 'unclosed-code': return label('代码围栏缺少结束标记', 'Unclosed code fence')
    case 'unclosed-div': return label('Quarto 围栏块缺少结束标记', 'Unclosed fenced div')
    case 'extra-div': return label('找不到与此结束标记配对的围栏块', 'Fenced div closing marker has no opener')
    case 'unclosed-math': return label('显示公式缺少结束标记 $$', 'Display equation is missing its closing $$')
    case 'unclosed-yaml': return label('YAML 文档头缺少结束标记', 'Unclosed YAML front matter')
    case 'yaml':
      if (value === 'DUPLICATE_KEY') return label('YAML 中重复使用了同一个键', 'Duplicate YAML key')
      if (value === 'BAD_INDENT' || value === 'TAB_AS_INDENT') return label('YAML 缩进有误', 'Invalid YAML indentation')
      if (value === 'EXPECTED_MAP') return label('YAML 应使用键值对', 'Expected a YAML mapping')
      if (value === 'BAD_DQ_ESCAPE') return label('YAML 双引号内的转义字符无效', 'Invalid escape in a double-quoted YAML string')
      if (value === 'MISSING_CHAR') return label('YAML 缺少分隔符或结束标记', 'Missing YAML delimiter')
      return label('YAML 语法有误', 'Invalid YAML')
  }
}

function isWarning(kind: LintIssue['kind']) {
  return kind === 'duplicate' || kind === 'citation' || kind === 'bibliography'
}

class DiagnosticsView extends ItemView {
  private limit = 50
  constructor(leaf: WorkspaceLeaf, private diagnostics: DocumentDiagnostics) { super(leaf) }
  getViewType() { return viewType }
  getDisplayText() { return title() }
  getIcon() { return 'list-checks' }
  async onOpen() {
    this.addAction('rotate-cw', checkNow(), () => this.diagnostics.schedule(true))
    this.render()
  }
  render(more = false) {
    const { file, phase, issues } = this.diagnostics
    const el = this.contentEl
    el.empty()
    el.addClass('qmd-diagnostics')
    if (!more) this.limit = 50
    if (file) el.createDiv({ cls: 'qmd-diagnostic-file', text: file.name, title: file.path })
    if (!file || phase !== 'ready' || !issues.length) {
      const text = !file ? label('打开一篇 Quarto 笔记即可查看诊断。', 'Open a Quarto note to see its diagnostics.') :
        phase === 'pending' ? label('正在检查文档…', 'Checking document…') :
        phase === 'manual' ? label('自动检查已关闭。', 'Automatic checks are off.') :
        phase === 'failed' ? label('无法完成此次检查。', 'The document check could not finish.') :
        label('未发现问题', 'No issues found')
      const state = el.createDiv({ cls: 'qmd-diagnostic-state' })
      if (phase === 'ready') setIcon(state.createSpan({ cls: 'qmd-diagnostic-ok' }), 'circle-check')
      state.createSpan({ text })
      if (file && (phase === 'manual' || phase === 'failed')) el.createEl('button', { text: checkNow() }).onclick = () => this.diagnostics.schedule(true)
      return
    }
    el.createDiv({ cls: 'qmd-diagnostic-count', text: countText(issues.length) })
    const list = el.createEl('ul', { cls: 'qmd-diagnostic-list' })
    for (const issue of issues.slice(0, this.limit)) {
      const row = list.createEl('li', { cls: 'qmd-diagnostic-row' })
      const warn = isWarning(issue.kind)
      const icon = row.createSpan({ cls: warn ? 'qmd-diagnostic-warning' : 'qmd-diagnostic-error',
        attr: { role: 'img', 'aria-label': warn ? label('警告', 'Warning') : label('错误', 'Error') } })
      setIcon(icon, warn ? 'triangle-alert' : 'circle-x')
      const description = row.createDiv()
      const name = message(issue)
      if (!issue.lines.length) { description.createSpan({ text: name }); continue }
      const jump = (line: number) => { void this.diagnostics.jump(file, line) }
      description.createEl('button', { cls: 'qmd-diagnostic-message', text: name }).onclick = () => jump(issue.lines[0])
      const locations = description.createDiv({ cls: 'qmd-diagnostic-lines' })
      const showLines = (from: number) => {
        for (const line of issue.lines.slice(from, from + 10)) {
          const number = line + 1
          locations.createEl('button', { text: label('第 ' + number + ' 行', 'Line ' + number) }).onclick = () => jump(line)
        }
        if (issue.lines.length > from + 10) {
          const next = locations.createEl('button', { text: label('更多行号', 'More lines') })
          next.onclick = () => { next.remove(); showLines(from + 10) }
        }
      }
      showLines(0)
    }
    if (this.limit < issues.length) el.createEl('button', { text: label('显示更多问题', 'Show more issues') }).onclick = () => {
      this.limit += 50
      this.render(true)
    }
  }
}

export class DocumentDiagnostics {
  file?: TFile
  phase: 'manual' | 'pending' | 'ready' | 'failed' = 'manual'
  issues: LintIssue[] = []
  private revision = 0
  private timer?: number
  private alive = true
  private snapshot?: { path: string, source: string, context: ProjectContext, doc: QuartoDocument, inputs: LintInputs, dependencies: Set<string> }
  private includes = new WeakMap<TFile, Promise<IncludedDocument>>()
  private bar?: { item: HTMLElement, button: HTMLButtonElement }

  constructor(private plugin: Plugin, private projects: ProjectFiles, private index: NoteIndex,
    private navigation: Navigation, private settings: AdapterSettings) {
    const { vault, workspace } = plugin.app
    plugin.registerView(viewType, leaf => new DiagnosticsView(leaf, this))
    const open = async () => {
      await workspace.ensureSideLeaf(viewType, 'right', { active: false })
      this.schedule(true)
    }
    plugin.addCommand({ id: 'show-diagnostics', name: label('显示 Quarto 文档诊断', 'Show Quarto document diagnostics'), callback: open })
    if (!Platform.isMobile) {
      const item = plugin.addStatusBarItem()
      const button = item.createEl('button', { cls: 'qmd-diagnostic-status' })
      button.onclick = open
      item.hide()
      this.bar = { item, button }
    }
    const follow = () => {
      const file = workspace.getActiveFile()
      if ((isQmd(file?.path) ? file : undefined) !== this.file) this.schedule()
    }
    let lastMarkdown: WorkspaceLeaf | null = null
    plugin.registerEvent(workspace.on('active-leaf-change', leaf => {
      if (leaf?.view instanceof MarkdownView && leaf !== lastMarkdown) {
        lastMarkdown = leaf
        this.schedule()
      } else follow()
    }))
    plugin.registerEvent(workspace.on('file-open', follow))
    plugin.registerEvent(workspace.on('editor-change', (_editor, info) => {
      if (info.file && info.file === this.file) this.schedule(false, true)
    }))
    const invalidate = (file: TAbstractFile) => {
      if (!(file instanceof TFile)) return
      navigation.bibliography.invalidate(file)
      this.includes.delete(file)
    }
    const changed = (file: TAbstractFile, before?: string) => {
      invalidate(file)
      if (file === this.file || [file.path, before].some(path => path && this.dependsOn(path, !(file instanceof TFile)))) this.schedule()
    }
    plugin.registerEvent(vault.on('create', file => changed(file)))
    plugin.registerEvent(vault.on('delete', file => changed(file)))
    plugin.registerEvent(vault.on('rename', changed))
    plugin.registerEvent(vault.on('modify', file => {
      invalidate(file)
      if (file === this.file) {
        if (this.documentView(this.file)?.getMode() !== 'source') this.schedule()
      } else if (this.snapshot?.doc.bibliographies.includes(file.path) || this.snapshot?.dependencies.has(file.path)) this.schedule()
    }))
    plugin.register(index.onTargetsChanged((file, before, after) => {
      const refs = this.snapshot?.inputs.references
      if (file === this.file || !refs?.size) return
      if (before.length === after.length && before.every((t, i) => t.id === after[i].id && t.dynamicSubfigures === after[i].dynamicSubfigures)) return
      const watched = new Set(refs.keys())
      for (const ref of refs.keys()) { const parent = subfigureParent(ref); if (parent) watched.add(parent) }
      if (before.some(t => watched.has(t.id)) || after.some(t => watched.has(t.id))) this.schedule()
    }))
    plugin.register(projects.onChange(() => this.schedule()))
    plugin.register(settings.onChange('editing', key => { if (key === 'autoDiagnostics') this.schedule(false, true) }))
    plugin.register(() => {
      this.alive = false
      this.revision++
      window.clearTimeout(this.timer)
      this.snapshot = undefined
      clearDocumentTree()
    })
    workspace.onLayoutReady(() => this.schedule())
  }

  private dependsOn(path: string, folder: boolean) {
    const snapshot = this.snapshot
    if (!snapshot) return false
    const { inputs, doc } = snapshot
    if (folder) return snapshot.path.startsWith(path + '/') || doc.bibliographies.some(bib => bib.startsWith(path + '/')) ||
      [inputs.images, inputs.resources, snapshot.dependencies].some(paths => Array.from(paths.keys()).some(target => target.startsWith(path + '/'))) || inputs.wikiImages.size > 0
    return doc.bibliographies.includes(path) || inputs.images.has(path) || inputs.resources.has(path) || snapshot.dependencies.has(path) ||
      !!inputs.wikiImages.size && Array.from(inputs.wikiImages.keys()).some(name => name.split('/').pop() === path.split('/').pop())
  }

  schedule(manual = false, invalidateManual = false) {
    if (!this.alive) return
    const { vault, workspace } = this.plugin.app, current = workspace.getActiveFile()
    const file = current && isQmd(current.path) && vault.getFileByPath(current.path) === current ? current : undefined
    const switched = this.file !== file || !!this.snapshot && this.snapshot.path !== file?.path
    const enabled = manual || this.settings.values.autoDiagnostics
    if (!enabled && !switched && !invalidateManual) return
    const revision = ++this.revision
    window.clearTimeout(this.timer)
    if (switched || !enabled) {
      this.snapshot = undefined
      clearDocumentTree()
    }
    this.file = file
    const phase = file && enabled ? 'pending' : 'manual'
    if (this.phase !== phase || switched) {
      this.issues = []
      this.phase = phase
      this.render()
    }
    if (file && enabled) this.timer = window.setTimeout(() => { void this.check(file, revision) }, manual ? 0 : 350)
  }

  private documentView(file: TFile) {
    const { workspace } = this.plugin.app
    const active = workspace.getActiveViewOfType(MarkdownView) ?? workspace.getMostRecentLeaf()?.view
    if (active instanceof MarkdownView && active.file === file) return active
    return workspace.getLeavesOfType('markdown').map(leaf => leaf.view).find((view): view is MarkdownView =>
      view instanceof MarkdownView && view.file === file)
  }

  private async includedDocuments(paths: ReadonlySet<string>, source: string, root: string | undefined, dependencies: Set<string>) {
    const documents: IncludedDocument[] = []
    for (const path of paths) dependencies.add(path)
    for (const path of dependencies) {
      if (path === source || !/\.(?:q?md|markdown)$/i.test(path)) continue
      const { vault } = this.plugin.app
      const file = vault.getFileByPath(path)
      if (!file) continue
      let reading = this.includes.get(file)
      if (!reading) {
        reading = vault.cachedRead(file).then(text => {
          const { targets, includes } = parseDocument(text)
          return { targets, includes }
        })
        this.includes.set(file, reading)
      }
      let included: IncludedDocument
      try { included = await reading } catch {
        if (this.includes.get(file) === reading) this.includes.delete(file)
        throw Error('Could not read ' + path)
      }
      documents.push(included)
      for (const include of included.includes) {
        if (include.code) continue
        const nested = resourcePath(include.path, source, root)
        if (nested) dependencies.add(nested)
      }
    }
    return documents
  }

  private async check(file: TFile, revision: number) {
    const { vault, metadataCache } = this.plugin.app
    try {
      const view = this.documentView(file), path = file.path
      const editor = view?.getMode() === 'source' ? view.editor : undefined
      const source = editor ? editor.getValue() : await vault.cachedRead(file)
      if (this.revision !== revision) return
      const context = this.projects.forFile(path)
      let data = this.snapshot
      if (!data || data.source !== source || data.context !== context || data.path !== path) {
        const cached = editor && this.navigation.editorDocuments.get(editor)
        const doc = cached && cached.path === path && cached.source === source && cached.context === context ?
          cached.doc : parseDocument(source, context, path)
        data = { source, path, context, doc, inputs: lintInputs(doc, path), dependencies: new Set() }
        this.snapshot = data
      }
      const dependencies = new Set<string>()
      data.dependencies = dependencies
      const [sources, included] = await Promise.all([this.navigation.bibliography.sources(data.doc, file),
        data.inputs.references.size && data.inputs.includes.size ? this.includedDocuments(data.inputs.includes, path, context.root, dependencies) : undefined])
      if (this.revision !== revision) return
      this.issues = resolveLint(data.inputs, sources,
        id => !!included?.some(doc => hasSourceTarget(doc.targets, id)) || this.index.hasTargetElsewhere(id, file, other => this.projects.forFile(other).root === context.root),
        (target, wiki) => !!(wiki ? metadataCache.getFirstLinkpathDest(target, path) : vault.getFileByPath(target)))
      this.phase = 'ready'
    } catch (error) {
      if (this.revision !== revision) return
      this.phase = 'failed'
      console.error('Quarto Adapter', error)
    }
    this.render()
  }

  async jump(file: TFile, line: number) {
    if (this.file !== file || this.phase !== 'ready') return
    const { workspace } = this.plugin.app
    const leaf = this.documentView(file)?.leaf ?? workspace.getLeaf(false)
    if (!(leaf.view instanceof MarkdownView) || leaf.view.getMode() !== 'source' || leaf.view.file !== file) {
      await leaf.setViewState({ type: 'markdown', state: { ...leaf.view.getState(), file: file.path, mode: 'source' }, active: true })
    }
    await workspace.revealLeaf(leaf)
    if (!(leaf.view instanceof MarkdownView) || leaf.view.file !== file) return
    workspace.setActiveLeaf(leaf, { focus: true })
    const editor = leaf.view.editor
    const pos = { line: Math.min(line, editor.lastLine()), ch: 0 }
    editor.setCursor(pos)
    editor.scrollIntoView({ from: pos, to: pos }, true)
    editor.focus()
  }

  private renderStatus() {
    if (!this.bar) return
    const { item, button } = this.bar
    item.toggle(!!this.file && (this.settings.values.autoDiagnostics || this.phase !== 'manual'))
    const count = this.issues.length
    const state = this.phase === 'ready' ? countText(count) :
      this.phase === 'pending' ? label('正在检查', 'Checking') : checkNow()
    button.title = title() + ' · ' + state
    button.setAttribute('aria-label', button.title)
    button.empty()
    const icon = button.createSpan()
    setIcon(icon, this.phase !== 'ready' ? 'list-checks' : count ? 'circle-alert' : 'circle-check')
    if (this.phase === 'ready' && count) icon.addClass(this.issues.some(issue => !isWarning(issue.kind)) ? 'qmd-diagnostic-error' : 'qmd-diagnostic-warning')
    button.createSpan({ text: this.phase === 'ready' ? 'Quarto · ' + count : 'Quarto' })
  }

  private render() {
    this.renderStatus()
    for (const leaf of this.plugin.app.workspace.getLeavesOfType(viewType)) {
      if (leaf.view instanceof DiagnosticsView) leaf.view.render()
    }
  }
}
