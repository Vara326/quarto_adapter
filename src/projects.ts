import { Plugin, TFile, type TAbstractFile } from 'obsidian'
import { bibliographyPaths, htmlMetadata, mergeMetadata, readYaml, type Metadata, type ProjectContext } from './metadata'

const config = /(?:^|\/)_(?:quarto|metadata|variables)\.ya?ml$/

function resolvedBibliographies(metadata: Metadata, source: string, root: string) {
  const resolve = (value: unknown) => {
    const paths = bibliographyPaths(value, source, root)
    return Array.isArray(value) ? paths : paths[0]
  }
  const bibliography = resolve(metadata.bibliography), html = resolve(htmlMetadata(metadata).bibliography)
  return { ...(bibliography !== undefined && { bibliography }), ...(html !== undefined && { html }) }
}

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
    let directoryBibliographies: Metadata = {}
    let prefix = ''
    for (const name of ['', ...parts]) {
      if (name) prefix += name + '/'
      const find = (base: string) => ['.yml', '.yaml'].map(ext => prefix + base + ext).find(p => this.files.has(p))
      const project = find('_quarto')
      if (project) {
        context.root = prefix.slice(0, -1)
        context.metadata = this.files.get(project)!
        context.variables = this.files.get(find('_variables') ?? '') ?? {}
        const { bibliography, html } = resolvedBibliographies(context.metadata, project, context.root)
        context.bibliographies = [bibliography ?? [], html ?? []].flat()
        directoryBibliographies = {}
      }
      const local = find('_metadata')
      if (local && context.root !== undefined) {
        const metadata = this.files.get(local)!
        context.metadata = mergeMetadata(context.metadata, metadata)
        directoryBibliographies = mergeMetadata(directoryBibliographies, resolvedBibliographies(metadata, local, context.root))
      }
    }
    context.bibliographies.push(...[directoryBibliographies.bibliography, directoryBibliographies.html].flat()
      .filter((path): path is string => typeof path === 'string'))
    this.contexts.set(directory, context)
    return context
  }
}
