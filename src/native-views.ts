import { around } from 'monkey-around'
import { type HeadingCache, Plugin, TFile, type Vault, type View } from 'obsidian'
import { isQmd } from './indexing'

interface SearchJob { generator(): AsyncGenerator<TFile> }
interface Query {
  requiredInputs: { content?: boolean }
  match(file: TFile, text: string): unknown
}
interface SearchView extends View {
  queue: { start(options: unknown): SearchJob }
  dom: { addResult(file: TFile, result: unknown, text: string, scroll?: boolean): unknown }
  searchQuery: Query | null
  startSearch(): void
}
interface OutlineView extends View {
  file: TFile | null
  getHeadings(): HeadingCache[]
  requestUpdate(): void
}
interface HostVault extends Vault {
  generateFiles(files: AsyncIterable<TFile>, cached: boolean): AsyncGenerator<{ file: TFile, content: string }>
}

interface EmbedRegistry {
  embedByExtension: Record<string, unknown>
  registerExtension(extension: string, factory: unknown): void
  unregisterExtension(extension: string): void
}

interface CliEntry { handler(options: Record<string, unknown>): unknown }
interface HostCli {
  handlers: Map<string, CliEntry>
  tryResolveFile(options: Record<string, unknown>): TFile
  registerHandler(id: string, description: string, flags: unknown, handler: CliEntry['handler']): void
}

function markdownInput(file: TFile): TFile {
  const input: unknown = Object.create(file, { extension: { value: 'md' } })
  return input instanceof TFile ? input : file
}

function adaptCli(plugin: Plugin) {
  const cli = (plugin.app as unknown as { cli?: HostCli }).cli
  if (!cli?.handlers || typeof cli.tryResolveFile !== 'function' || typeof cli.registerHandler !== 'function') return
  const vault = plugin.app.vault
  const attached = new Map<string, { entry: CliEntry, undo: () => void }>()
  const attach = (id: string) => {
    if (!['search', 'search:context', 'outline'].includes(id)) return
    const entry = cli.handlers.get(id)
    if (!entry || attached.get(id)?.entry === entry) return
    attached.get(id)?.undo()
    const undo = around(entry, {
      handler: next => function(this: CliEntry, options) {
        const restore = id === 'outline' ? around(cli, {
          tryResolveFile: resolve => function(this: HostCli, opts) {
            const file = resolve.call(this, opts)
            return isQmd(file?.path) ? markdownInput(file) : file
          }
        }) : around(vault, {
          getMarkdownFiles: list => function(this: Vault) {
            const listed = list.call(this)
            const known = new Set(listed.filter(f => isQmd(f.path)))
            const files = listed.map(file => known.has(file) ? markdownInput(file) : file)
            for (const file of this.getFiles()) if (isQmd(file.path) && !known.has(file)) files.push(markdownInput(file))
            return files
          }
        })
        try { return next.call(this, options) } finally { restore() }
      }
    })
    attached.set(id, { entry, undo })
  }
  plugin.register(around(cli, {
    registerHandler: next => function(this: HostCli, id, description, flags, handler) {
      next.call(this, id, description, flags, handler)
      attach(id)
    }
  }))
  for (const id of cli.handlers.keys()) attach(id)
  plugin.register(() => { for (const { undo } of attached.values()) undo(); attached.clear() })
}

function adaptSearch(view: SearchView, vault: Vault) {
  const source = new WeakMap<TFile, string>()
  let restoreQuery: (() => void) | undefined
  let active = true
  const undoQueue = around(view.queue, {
    start: next => function(this: SearchView['queue'], options) {
      const job = next.call(this, options)
      const query = view.searchQuery
      if (!query || typeof query.match !== 'function' || typeof job.generator !== 'function') return job
      restoreQuery?.()
      restoreQuery = around(query, {
        match: match => function(this: Query, file, text) {
          if (!isQmd(file.path)) return match.call(this, file, text)
          return match.call(this, markdownInput(file), source.get(file) ?? text)
        }
      })
      const generate = job.generator.bind(job)
      job.generator = async function*() {
        for await (const file of generate()) {
          if (active && isQmd(file.path) && query.requiredInputs.content) {
            try { source.set(file, await vault.cachedRead(file)) }
            catch { continue }
          }
          try { yield file } finally { source.delete(file) }
        }
      }
      return job
    }
  })
  const undoResults = around(view.dom, {
    addResult: next => function(this: SearchView['dom'], file, result, text, scroll) {
      return next.call(this, file, result, source.get(file) ?? text, scroll)
    }
  })
  if (view.searchQuery) view.startSearch()
  return () => { active = false; restoreQuery?.(); undoQueue(); undoResults() }
}

export function adaptNativeViews(plugin: Plugin) {
  const { workspace, metadataCache } = plugin.app
  adaptCli(plugin)
  const embeds = (plugin.app as unknown as { embedRegistry?: EmbedRegistry }).embedRegistry
  const markdownEmbed = embeds?.embedByExtension?.md
  if (embeds && typeof markdownEmbed === 'function' && !embeds.embedByExtension.qmd) {
    embeds.registerExtension('qmd', markdownEmbed)
    plugin.register(() => {
      if (embeds.embedByExtension.qmd === markdownEmbed) embeds.unregisterExtension('qmd')
    })
  }
  const vault = plugin.app.vault as HostVault
  if (typeof vault.generateFiles === 'function') plugin.register(around(vault, {
    generateFiles: next => async function*(this: HostVault, files, cached) {
      for await (const item of next.call(this, files, cached)) {
        if (isQmd(item.file.path) && !item.content) {
          try { item.content = await (cached ? this.cachedRead(item.file) : this.read(item.file)) }
          catch { continue }
        }
        yield item
      }
    }
  }))
  const attached = new Map<View, () => void>()
  let active = true
  const attach = () => {
    if (!active) return
    const leaves = [...workspace.getLeavesOfType('search'), ...workspace.getLeavesOfType('outline')]
    const live = new Set(leaves.map(leaf => leaf.view))
    for (const [view, undo] of attached) if (!live.has(view)) { undo(); attached.delete(view) }
    for (const leaf of leaves) {
      const view = leaf.view
      if (attached.has(view)) continue
      if (view.getViewType() === 'outline') {
        const outline = view as OutlineView
        if (typeof outline.getHeadings !== 'function') continue
        attached.set(view, around(outline, {
          getHeadings: next => function(this: OutlineView) {
            return this.file && isQmd(this.file.path) ? metadataCache.getFileCache(this.file)?.headings ?? [] : next.call(this)
          }
        }))
        outline.requestUpdate()
      } else {
        const search = view as SearchView
        if (typeof search.queue?.start === 'function' && typeof search.dom?.addResult === 'function') {
          attached.set(view, adaptSearch(search, vault))
        }
      }
    }
  }
  plugin.register(() => { active = false; for (const undo of attached.values()) undo(); attached.clear() })
  plugin.registerEvent(workspace.on('layout-change', attach))
  plugin.registerEvent(workspace.on('active-leaf-change', attach))
  workspace.onLayoutReady(attach)
}
