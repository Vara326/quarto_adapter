import { Plugin, TFile, type TAbstractFile } from 'obsidian'
import { bibliographyPaths, mergeMetadata, readYaml, type Metadata, type ProjectContext } from './metadata'

const config = /(?:^|\/)_(?:quarto|metadata|variables)\.ya?ml$/

export class ProjectFiles {
  private files = new Map<string, Metadata>()
  private contexts = new Map<string, ProjectContext>()
  private revisions = new Map<string, number>()
  private listeners = new Set<() => void>()
  private revision = 0
  private refresh?: number

  constructor(plugin: Plugin) {
    const vault = plugin.app.vault
    const changed = () => {
      this.contexts.clear()
      window.clearTimeout(this.refresh)
      this.refresh = window.setTimeout(() => { for (const listener of this.listeners) listener() }, 0)
    }
    const load = async (file: TFile) => {
      const path = file.path
      if (!config.test(path)) return
      const revision = ++this.revision
      this.revisions.set(path, revision)
      try {
        const metadata = readYaml(await vault.cachedRead(file))
        if (this.revisions.get(path) !== revision) return
        this.files.set(path, metadata)
        changed()
      } catch {
        if (this.revisions.get(path) === revision && this.files.delete(path)) changed()
      }
    }
    const forget = (path: string) => {
      this.revisions.delete(path)
      if (this.files.delete(path)) changed()
    }
    const reread = (file: TAbstractFile) => { if (file instanceof TFile) void load(file) }
    plugin.registerEvent(vault.on('create', reread))
    plugin.registerEvent(vault.on('modify', reread))
    plugin.registerEvent(vault.on('delete', file => forget(file.path)))
    plugin.registerEvent(vault.on('rename', (file, oldPath) => { forget(oldPath); if (file instanceof TFile) void load(file) }))
    let active = true
    plugin.app.workspace.onLayoutReady(() => {
      if (active) for (const file of vault.getFiles()) if (config.test(file.path)) void load(file)
    })
    plugin.register(() => { active = false; this.revisions.clear(); window.clearTimeout(this.refresh); this.listeners.clear() })
  }

  onChange(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  forFile(path: string): ProjectContext {
    const parts = path.split('/').slice(0, -1)
    const directory = parts.join('/')
    const cached = this.contexts.get(directory)
    if (cached) return cached
    const context: ProjectContext = { metadata: {}, variables: {}, bibliographies: [] }
    let prefix = ''
    for (const name of ['', ...parts]) {
      if (name) prefix += name + '/'
      const find = (base: string) => ['.yml', '.yaml'].map(ext => prefix + base + ext).find(p => this.files.has(p))
      const project = find('_quarto')
      if (project) {
        context.root = prefix.slice(0, -1)
        context.metadata = this.files.get(project)!
        context.variables = this.files.get(find('_variables') ?? '') ?? {}
        context.bibliographies = bibliographyPaths(context.metadata.bibliography, project, context.root)
      }
      const local = find('_metadata')
      if (local && context.root !== undefined) {
        const metadata = this.files.get(local)!
        context.metadata = mergeMetadata(context.metadata, metadata)
        context.bibliographies.push(...bibliographyPaths(metadata.bibliography, local, context.root))
      }
    }
    this.contexts.set(directory, context)
    return context
  }
}
