import { around } from 'monkey-around'
import { iterateRefs, Notice, parseLinktext, Plugin, TFile, type CachedMetadata, type MetadataCache, type Reference } from 'obsidian'
import { hasSourceTarget, parseDocument, type Target } from './syntax'
import { emptyRecord, resolvePath } from './metadata'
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
type TargetListener = (file: TFile, before: Destination[], after: Destination[]) => void

export function isQmd(path: string | undefined) {
  return !!path && /\.qmd$/i.test(path)
}

export class NoteIndex {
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

  constructor(private plugin: Plugin) {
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
      async renameSubpath() {}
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
      if (file instanceof TFile && isQmd(file.path)) this.enqueue(file)
    }))
    plugin.registerEvent(vault.on('rename', (file, before) => {
      if (!(file instanceof TFile)) return
      if (isQmd(before)) this.forget(file)
      if (isQmd(file.path)) this.enqueue(file)
      const oldName = before.split('/').pop()!
      if (isQmd(before) || isQmd(file.path)) this.refreshLinks(oldName, oldName.replace(/\.qmd$/i, ''), file.name, file.basename)
      if (/\.md$/i.test(oldName)) this.refreshCompetingName(oldName.slice(0, -3))
      if (file.extension === 'md') this.refreshCompetingName(file.basename)
    }))
    plugin.registerEvent(vault.on('delete', file => {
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

  find(id: string, source: string) {
    const matches = Array.from(this.byId.get(id) ?? [])
    const local = matches.filter(target => target.file.path === source)
    return local.length ? local : matches
  }

  hasTargetElsewhere(id: string, source: TFile, inScope: (path: string) => boolean) {
    return hasSourceTarget(this.byId, id, target => target.file !== source && inScope(target.file.path))
  }

  onTargetsChanged(listener: TargetListener) {
    this.targetListeners.add(listener)
    return () => { this.targetListeners.delete(listener) }
  }

  all() { return Array.from(this.entries.values()).flatMap(entry => entry.targets) }

  suggestions(query: string, current: TFile, limit: number) {
    const matches: Destination[] = []
    const term = query.toLowerCase()
    const collect = (targets: Destination[]) => {
      for (const target of targets) if (target.explicit && target.id.toLowerCase().includes(term)) {
        matches.push(target)
        if (matches.length === limit) return
      }
    }
    collect(this.entries.get(current)?.targets ?? [])
    for (const [file, entry] of this.entries) {
      if (matches.length === limit) break
      if (file !== current) collect(entry.targets)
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
        try {
          const text = await this.plugin.app.vault.cachedRead(file)
          const doc = parseDocument(text)
          const metadataText = text.replace(/^([ \t]*\$\$[^\r\n]*?)([ \t]*\{[^{}\r\n]+\}[ \t]*)(?=\r?$)/gm,
            (_, math: string, attrs: string) => math + ' '.repeat(attrs.length))
          const cache = await this.host.computeMetadataAsync(new TextEncoder().encode(metadataText).buffer)
          if (!cache || !this.active || this.versions.get(file) !== version || file.path !== path) continue
          for (const heading of cache.headings ?? []) {
            const parsed = doc.headings.get(heading.position.start.line)
            if (parsed && doc.attributes.has(heading.position.start.line)) heading.heading = parsed.text
          }
          const targets = Array.from(doc.targets.values()).flatMap(group => group.map(t => ({ ...t, file })))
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
          if (this.active && this.versions.has(file)) console.error(label('Quarto Adapter 索引失败', 'Quarto Adapter could not index the file'), path, error)
        }
        if (performance.now() - lastYield > 16) {
          await new Promise<void>(resolve => window.setTimeout(resolve, 0))
          lastYield = performance.now()
        }
      }
    } finally { this.running = false }
  }
}
