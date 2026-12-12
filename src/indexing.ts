import { around } from 'monkey-around'
import { iterateRefs, MarkdownView, Modal, Notice, parseLinktext, Plugin, TFile, type CachedMetadata, type Editor, type MetadataCache, type Reference } from 'obsidian'
import { parseDocument, subfigureParent, type QuartoDocument, type Target } from './syntax'
import { emptyRecord, resolvePath, resourcePath } from './metadata'
import type { ProjectFiles } from './projects'
import type { Preferences } from './settings'
import { label } from './language'

type EachRef = (ref: Reference) => void
type EachFileRef = (path: string, ref: Reference) => void

function visitReferences(cache: CachedMetadata, callback: EachRef) {
  if (!iterateRefs(cache.links ?? [], callback)) iterateRefs(cache.embeds ?? [], callback)
}

interface LinkUpdater {
  iterateReferences(callback: EachFileRef): void
  iterateReferencesForFile(path: string, callback: EachRef): void
  applyUpdates(file: TFile, updates: unknown[]): Promise<void>
  renameSubpath(file: TFile, oldName: string, newName: string): Promise<void>
}

interface HostCache extends MetadataCache {
  computeMetadataAsync(data: ArrayBuffer): Promise<CachedMetadata | null>
  getLinkpathDest(link: string, source: string): TFile[]
  iterateFileCache(callback: (path: string, cache: CachedMetadata) => void): void
  linkUpdaters: Record<string, LinkUpdater>
  updateInternalLinks(updates: Map<string, unknown[]>): Promise<void>
  queueFileForLinkResolution(file: TFile): void
  updateRelatedLinks(names: string[]): void
  isUserIgnored(path: string): boolean
}

export interface Destination extends Target { file: TFile }
type IncludedDocument = Pick<QuartoDocument, 'targets' | 'includes'>
interface ReferenceScope {
  documents: Map<TFile, IncludedDocument>
  accepts(file: TFile): boolean
}
type TargetListener = (file: TFile, before: Destination[], after: Destination[]) => void

export function isQmd(path: string | undefined) {
  return !!path && /\.qmd$/i.test(path)
}

interface HeadingChanges {
  data: Map<string, { reference: Reference }[]>
  add(path: string, change: { reference: Reference }): void
}

interface HeadingRename {
  file: TFile
  editor: Editor
  tokenRange: { start: number, end: number }
  oldHeading: string
  inputEl: HTMLTextAreaElement
  replaceHeadingText(line: string, name: string): string
  getChanges(name: string): HeadingChanges
}

function adaptHeadingRename(modal: Modal & Partial<HeadingRename>) {
  if (!isQmd(modal.file?.path) || !modal.editor || !modal.tokenRange || !modal.inputEl ||
    typeof modal.oldHeading !== 'string' || typeof modal.replaceHeadingText !== 'function' || typeof modal.getChanges !== 'function') return
  const editor = modal.editor, range = modal.tokenRange
  const line = editor.offsetToPos(range.start).line
  const source = editor.getValue(), doc = parseDocument(source)
  const heading = doc.headings.get(line), original = doc.lines[line]
  const start = /^ {0,3}#{1,6}\s+/.exec(original)?.[0].length
  if (!heading || !start || !original.startsWith(heading.text, start) || source.slice(range.start, range.end) !== original) return
  const raw = modal.oldHeading
  const replace = (name: string) => original.slice(0, start) + name + original.slice(start + heading.text.length)
  modal.inputEl.value = modal.oldHeading = heading.text
  modal.replaceHeadingText = (_, name) => replace(name)
  const identifier = (document: QuartoDocument) => {
    for (const [id, targets] of document.targets) {
      if (targets.length === 1 && !targets[0].explicit && targets[0].line === line) return id
    }
  }
  const slug = identifier(doc)
  const titles = new Set(Array.from(doc.headings.values(), h => h.text.toLowerCase()))
  const aliases = [raw, slug].filter((value): value is string => !!value && !titles.has(value.toLowerCase()))
  if (!aliases.length) return
  const getChanges = modal.getChanges
  modal.getChanges = function(name) {
    const changes = getChanges.call(this, name)
    for (const oldHeading of aliases) {
      const after = oldHeading === slug ? identifier(parseDocument(source.slice(0, range.start) + replace(name) + source.slice(range.end))) : name
      if (!after || after === oldHeading) continue
      const alias = Object.assign(Object.create(this) as HeadingRename, { oldHeading })
      const anchors = getChanges.call(alias, after)
      for (const [path, updates] of anchors.data) {
        const handled = new Set(changes.data.get(path)?.map(update => update.reference))
        for (const update of updates) if (!handled.has(update.reference)) changes.add(path, update)
      }
    }
    return changes
  }
}

export class NoteIndex {
  private includes = new WeakMap<TFile, Promise<IncludedDocument>>()
  private entries = new Map<TFile, { cache: CachedMetadata, targets: Destination[], relativeLinks: Set<string> }>()
  private byId = new Map<string, Set<Destination>>()
  private targetListeners = new Set<TargetListener>()
  private pending = new Set<TFile>()
  private versions = new WeakMap<TFile, number>()
  private revision = 0
  private related = new Set<string>()
  private relatedTimer?: number
  private running = false
  private active = true
  private host: HostCache

  constructor(private plugin: Plugin, private projects: ProjectFiles, private prefs: Preferences) {
    this.host = plugin.app.metadataCache as HostCache
  }

  start() {
    const { plugin, host } = this
    const { vault, workspace } = plugin.app
    if (typeof host.computeMetadataAsync !== 'function' || !host.linkUpdaters ||
      typeof host.getLinkpathDest !== 'function' || typeof host.queueFileForLinkResolution !== 'function') {
      new Notice(label('Quarto Adapter 无法连接此版本的 Obsidian 索引。', 'Quarto Adapter could not connect to this version of the Obsidian index.'))
      return
    }
    const entries = this.entries
    plugin.register(around(Modal.prototype, {
      open: next => function(this: Modal) {
        if (this.app === plugin.app) adaptHeadingRename(this)
        return next.call(this)
      }
    }))
    const cacheFor = (path: string) => {
      const file = vault.getFileByPath(path)
      return file ? entries.get(file)?.cache : undefined
    }
    plugin.register(around(host, {
      getCache: next => function(this: HostCache, path) { return (isQmd(path) && cacheFor(path)) || next.call(this, path) },
      getLinkpathDest: next => function(this: HostCache, link, source) {
        const origin = isQmd(source) && vault.getFileByPath(source)
        if (origin && entries.get(origin)?.relativeLinks.has(link)) {
          const relative = resolvePath(source, link)
          if (relative && vault.getFileByPath(relative)) return next.call(this, './' + link, source)
        }
        const found = next.call(this, link, source)
        if (found.length || !link || isQmd(link)) return found
        return next.call(this, link + '.qmd', source)
      },
      iterateFileCache: next => function(this: HostCache, callback) {
        next.call(this, callback)
        for (const [file, entry] of entries) if (!host.isUserIgnored(file.path)) callback(file.path, entry.cache)
      }
    }))
    const markdownUpdates = Object.create(host, { linkUpdaters: { value: emptyRecord<LinkUpdater>() } }) as HostCache
    const updater: LinkUpdater = {
      iterateReferences(callback) {
        for (const [file, entry] of entries) visitReferences(entry.cache, ref => { callback(file.path, ref) })
      },
      iterateReferencesForFile(path, callback) {
        const cache = cacheFor(path)
        if (cache) visitReferences(cache, callback)
      },
      applyUpdates(file, updates) { return markdownUpdates.updateInternalLinks(new Map([[file.path, updates]])) },
      async renameSubpath(file) {
        if (!isQmd(file.path)) return
        const view = workspace.getActiveViewOfType(MarkdownView)
        if (view?.file === file && view.getMode() === 'source') await view.save()
      }
    }
    if (!host.linkUpdaters.qmd) {
      host.linkUpdaters.qmd = updater
      plugin.register(() => { if (host.linkUpdaters.qmd === updater) delete host.linkUpdaters.qmd })
    }
    plugin.registerEvent(vault.on('create', file => {
      if (file instanceof TFile && isQmd(file.path) && workspace.layoutReady) {
        this.enqueue(file)
        this.refreshLinks(file.name, file.basename)
      } else if (file instanceof TFile && file.extension === 'md' && workspace.layoutReady) {
        this.refreshCompetingName(file.basename)
      }
    }))
    plugin.registerEvent(vault.on('modify', file => {
      if (file instanceof TFile) this.includes.delete(file)
      if (file instanceof TFile && isQmd(file.path)) this.enqueue(file)
    }))
    plugin.registerEvent(vault.on('rename', (file, before) => {
      if (!(file instanceof TFile)) return
      this.includes.delete(file)
      if (isQmd(before)) this.forget(file)
      if (isQmd(file.path)) this.enqueue(file)
      const oldName = before.split('/').pop()!
      if (isQmd(before) || isQmd(file.path)) this.refreshLinks(oldName, oldName.replace(/\.qmd$/i, ''), file.name, file.basename)
      if (/\.md$/i.test(oldName)) this.refreshCompetingName(oldName.slice(0, -3))
      if (file.extension === 'md') this.refreshCompetingName(file.basename)
    }))
    plugin.registerEvent(vault.on('delete', file => {
      if (file instanceof TFile) this.includes.delete(file)
      if (file instanceof TFile && isQmd(file.path)) {
        this.forget(file)
        this.refreshLinks(file.name, file.basename)
      } else if (file instanceof TFile && file.extension === 'md') this.refreshCompetingName(file.basename)
    }))
    plugin.register(() => {
      this.active = false
      window.clearTimeout(this.relatedTimer)
      this.related.clear()
      this.pending.clear()
      const names = []
      for (const file of entries.keys()) {
        names.push(file.name, file.basename)
        delete host.resolvedLinks[file.path]
        delete host.unresolvedLinks[file.path]
      }
      this.entries.clear()
      this.byId.clear()
      if (names.length) host.updateRelatedLinks(names)
    })
    workspace.onLayoutReady(() => {
      if (!this.active) return
      const names = []
      for (const file of vault.getFiles()) if (isQmd(file.path)) {
        this.enqueue(file)
        names.push(file.basename)
      }
      if (names.length) host.updateRelatedLinks(names)
    })
  }

  async scope(current: TFile, doc: QuartoDocument, dependencies?: Set<string>): Promise<ReferenceScope> {
    const { vault } = this.plugin.app
    const documents = new Map<TFile, IncludedDocument>([[current, doc]])
    const source = current.path, root = this.projects.forFile(source).root
    const paths = dependencies ?? new Set<string>()
    const collect = (document: IncludedDocument) => {
      for (const include of document.includes) {
        if (include.code) continue
        const path = resourcePath(include.path, source, root)
        if (path) paths.add(path)
      }
    }
    if (!dependencies) collect(doc)
    for (const path of paths) {
      if (path === source || !/\.(?:q?md|markdown)$/i.test(path)) continue
      const file = vault.getFileByPath(path)
      if (!file || documents.has(file)) continue
      let reading = this.includes.get(file)
      if (!reading) {
        reading = vault.cachedRead(file).then(text => {
          const { targets, includes } = parseDocument(text)
          return { targets, includes }
        })
        this.includes.set(file, reading)
      }
      try {
        const included = await reading
        documents.set(file, included)
        collect(included)
      } catch (error) {
        if (this.includes.get(file) === reading) this.includes.delete(file)
        console.error('Quarto Adapter', path, error)
      }
    }
    const accepts = (file: TFile) => !documents.has(file) && (this.prefs.crossProjectReferences || this.projects.forFile(file.path).root === root)
    return { documents, accepts }
  }

  find(id: string, scope: ReferenceScope) {
    const collect = (key: string, dynamic = false) => {
      const results: Destination[] = []
      for (const [file, doc] of scope.documents) {
        for (const target of doc.targets.get(key) ?? []) if (!dynamic || target.dynamicSubfigures) results.push({ ...target, file })
      }
      for (const target of this.byId.get(key) ?? []) {
        if ((!dynamic || target.dynamicSubfigures) && scope.accepts(target.file)) results.push(target)
      }
      return results
    }
    const exact = collect(id), parent = subfigureParent(id)
    return !exact.length && parent ? collect(parent, true) : exact
  }

  inFile(id: string, file: TFile) {
    return this.find(id, { documents: new Map(), accepts: other => other === file })
  }

  onTargetsChanged(listener: TargetListener) {
    this.targetListeners.add(listener)
    return () => { this.targetListeners.delete(listener) }
  }

  *all(scope?: ReferenceScope) {
    if (scope) for (const [file, doc] of scope.documents) {
      for (const targets of doc.targets.values()) for (const target of targets) yield { ...target, file }
    }
    for (const [file, entry] of this.entries) if (!scope || scope.accepts(file)) yield* entry.targets
  }

  async suggestions(query: string, current: TFile, doc: QuartoDocument, limit: number) {
    const matches: { id: string, title: string, path: string }[] = []
    const term = query.toLowerCase()
    for (const { id, title, explicit, file } of this.all(await this.scope(current, doc))) {
      if (explicit && id.toLowerCase().includes(term) && !/[{}\s]/u.test(id)) {
        matches.push({ id, title, path: file.path })
        if (matches.length === limit) break
      }
    }
    return matches
  }

  private enqueue(file: TFile) {
    this.versions.set(file, ++this.revision)
    this.pending.add(file)
    if (!this.running) void this.drain()
  }

  private refreshCompetingName(basename: string) {
    const file = this.host.getFirstLinkpathDest(basename + '.qmd', '')
    if (file) this.refreshLinks(file.name, basename, basename + '.md')
  }

  private refreshLinks(...names: string[]) {
    for (const name of names) this.related.add(name)
    if (this.relatedTimer !== undefined) return
    this.relatedTimer = window.setTimeout(() => {
      this.relatedTimer = undefined
      const pending = Array.from(this.related)
      this.related.clear()
      this.host.updateRelatedLinks(pending)
    }, 20)
  }

  private forget(file: TFile) {
    this.versions.delete(file)
    this.pending.delete(file)
    const before = this.removeTargets(file)
    this.entries.delete(file)
    for (const listener of this.targetListeners) listener(file, before, [])
  }

  private removeTargets(file: TFile) {
    const targets = this.entries.get(file)?.targets ?? []
    for (const target of targets) {
      const matches = this.byId.get(target.id)!
      matches.delete(target)
      if (!matches.size) this.byId.delete(target.id)
    }
    return targets
  }

  private async drain() {
    this.running = true
    let lastYield = performance.now()
    try {
      while (this.pending.size && this.active) {
        const current = this.plugin.app.workspace.getActiveFile()
        const file = current && this.pending.has(current) ? current : this.pending.values().next().value!
        this.pending.delete(file)
        const version = this.versions.get(file)
        const path = file.path
        const stale = () => !this.active || this.versions.get(file) !== version || file.path !== path
        try {
          const text = await this.plugin.app.vault.cachedRead(file)
          if (stale()) continue
          const metadataText = text.replace(/^([ \t]*\$\$[^\r\n]*?)([ \t]*\{[^{}\r\n]+\}[ \t]*)(?=\r?$)/gm,
            (_, math: string, attrs: string) => math + ' '.repeat(attrs.length))
          const cache = await this.host.computeMetadataAsync(new TextEncoder().encode(metadataText).buffer)
          if (!cache || stale()) continue
          const doc = parseDocument(text)
          for (const heading of cache.headings ?? []) {
            const parsed = doc.headings.get(heading.position.start.line)
            if (parsed && doc.attributes.has(heading.position.start.line)) heading.heading = parsed.text
          }
          const targets: Destination[] = []
          for (const group of doc.targets.values()) for (const target of group) targets.push({ ...target, file })
          const before = this.removeTargets(file)
          const relativeLinks = new Set<string>()
          for (const ref of [...(cache.links ?? []), ...(cache.embeds ?? [])]) {
            if (!/^!?\[(?!\[)/.test(ref.original)) continue
            const link = parseLinktext(ref.link).path
            if (/^(?![./])[^:#?]+\.[\w-]+$/u.test(link)) relativeLinks.add(link)
          }
          this.entries.set(file, { cache, targets, relativeLinks })
          for (const target of targets) {
            let matches = this.byId.get(target.id)
            if (!matches) this.byId.set(target.id, matches = new Set())
            matches.add(target)
          }
          for (const listener of this.targetListeners) listener(file, before, targets)
          this.host.queueFileForLinkResolution(file)
          this.host.trigger('changed', file, text, cache)
        } catch (error) {
          if (!stale()) console.error(label('Quarto Adapter 索引失败', 'Quarto Adapter could not index the file'), path, error)
        }
        if (performance.now() - lastYield > 16) {
          await new Promise<void>(resolve => window.setTimeout(resolve, 0))
          lastYield = performance.now()
        }
      }
    } finally { this.running = false }
  }
}
