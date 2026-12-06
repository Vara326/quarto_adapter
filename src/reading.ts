import { around } from 'monkey-around'
import { MarkdownRenderChild, MarkdownRenderer, MarkdownView, Plugin, TFolder, type Loc, type MarkdownPostProcessorContext, type TAbstractFile } from 'obsidian'
import { renderCell } from './cells'
import { layoutBlock, tableWidths } from './layout'
import { Lightboxes } from './lightbox'
import type { ProjectFiles } from './projects'
import { scalar } from './metadata'
import { isQmd } from './indexing'
import { Navigation } from './navigation'
import { dimension, escapeHtml, inlineClasses, project, projectInline, textStyle, type Projection } from './projection'
import { parseAttributes, readingVisibility, type Attributes } from './inline'
import { label } from './language'
import type { AdapterSettings } from './settings'
import { ReferencePreviews } from './reference-preview'
import { isBibliographyPath } from './citations'

interface ParsedSection { pos: { start: Loc, end: Loc }, html?: string }
interface ParsedSections { sections: ParsedSection[] }
interface ReadingContext extends MarkdownPostProcessorContext { containerEl?: HTMLElement }
interface SectionRenderer {
  owner: { path?: string, docId?: string }
  sizerEl?: HTMLElement
  lastText?: string | null
  text: string
  parseSync(): void
  parseAsync(): void
  parseFinish(text: string, sections: ParsedSections): void
  onRender(): void
}
interface ReadingState {
  renderer: SectionRenderer
  path: string
  bibliographies: readonly string[]
}

function mapLocation(loc: Loc, model: Projection, end: boolean) {
  const original = model.lines[loc.line]
  if (original === undefined) return
  const col = end ? original.length : Math.min(original.length, loc.col)
  loc.col = col
  loc.offset = model.offsets[loc.line] + col
}

function markEquations(section: ParsedSection, model: Projection) {
  if (!section.html?.includes('math-block')) return
  const lines: number[] = []
  for (let i = section.pos.start.line; i <= section.pos.end.line; i++) if (model.visibleEquations.has(i)) lines.push(i)
  let index = 0
  const html = section.html.replace(/<(?:div|span) class="math math-block"/g, opening => {
    const line = lines[index++], attrs = model.doc.attributes.get(line)
    if (!attrs) return opening
    return opening + ' data-qmd-equation="' + line + '" data-qmd-source="' + escapeHtml(model.lines[line].slice(attrs.from)) + '"'
  })
  if (index === lines.length) section.html = html
}

function patchParser(proto: SectionRenderer, modelFor: (path: string, text: string) => Projection,
  renderers: WeakMap<HTMLElement, ReadingState>) {
  const wrap = (parse: () => void) => function(this: SectionRenderer) {
    const path = this.owner?.path
    if (!path || !isQmd(path)) return parse.call(this)
    let model: Projection
    const parser = new Proxy(this, {
      get(target, property): unknown {
        if (property === 'text') {
          model = modelFor(path, target.text)
          if (target.sizerEl) renderers.set(target.sizerEl, { renderer: target, path, bibliographies: model.doc.bibliographies })
          return model.text
        }
        if (property === 'parseFinish') return (_: string, result: ParsedSections) => {
          for (const section of result.sections) {
            markEquations(section, model)
            mapLocation(section.pos.start, model, false)
            mapLocation(section.pos.end, model, true)
          }
          target.parseFinish(model.source, result)
        }
        if (property === 'onRender' || property === 'parseSync') return target[property].bind(target)
        return Reflect.get(target, property)
      }
    })
    return parse.call(parser)
  }
  return around(proto, { parseSync: wrap, parseAsync: wrap })
}

function applyAttributes(el: HTMLElement, a?: Attributes) {
  if (!a) return
  if (a.id) el.dataset.qmdId = a.id
  if (a.classes.length) el.classList.add(...inlineClasses(a).split(' '))
  if (a.values.title) el.title = a.values.title
  const styles = textStyle(a)
  if (styles) el.style.cssText += ';' + styles
  const width = dimension(a.values.width), height = dimension(a.values.height)
  if (width) el.style.width = width
  if (height) el.style.height = height
  const align = a.values['fig-align'] ?? a.values.align
  if (align && ['left', 'right', 'center'].includes(align)) el.dataset.qmdAlign = align
}

interface TabGroup {
  active?: string
  select: Set<(title: string) => void>
}

function tabset(callout: HTMLElement, group?: TabGroup) {
  const content = callout.querySelector<HTMLElement>(':scope > .callout-content')
  if (!content) return
  const children = Array.from(content.children)
  const first = children.find(el => /^H[1-6]$/.test(el.tagName))
  if (!first) return
  const tabs = content.createDiv({ cls: 'qmd-tabs', attr: { role: 'tablist', 'aria-label': label('选项卡', 'Tabs') } })
  content.insertBefore(tabs, first)
  const panels: HTMLElement[] = [], buttons: HTMLButtonElement[] = []
  const select = (index: number) => {
    panels.forEach((panel, i) => {
      panel.hidden = i !== index
      buttons[i].setAttribute('aria-selected', String(i === index))
      buttons[i].tabIndex = i === index ? 0 : -1
    })
  }
  const activate = (index: number) => {
    select(index)
    if (!group) return
    group.active = buttons[index].textContent ?? ''
    for (const change of group.select) change(group.active)
  }
  for (const child of children) {
    if (child.tagName === first.tagName) {
      const index = panels.length
      const btn = tabs.createEl('button', { text: child.textContent ?? '', attr: { type: 'button', role: 'tab' } })
      btn.onclick = () => activate(index)
      btn.onkeydown = event => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (!step) return
        event.preventDefault()
        const next = (index + step + buttons.length) % buttons.length
        activate(next)
        buttons[next].focus()
      }
      buttons.push(btn)
      const panel = content.createDiv({ cls: 'qmd-tab-panel', attr: { role: 'tabpanel', 'aria-label': btn.textContent ?? '' } })
      panel.dataset.qmdTabIndex = String(index)
      if (child.instanceOf(HTMLElement) && child.dataset.qmdId) panel.dataset.qmdId = child.dataset.qmdId
      panels.push(panel)
      child.remove()
    } else if (panels.length) panels[panels.length - 1].append(child)
  }
  select(0)
  if (group) {
    const sync = (title: string) => {
      const index = buttons.findIndex(button => button.textContent === title)
      if (index >= 0) select(index)
    }
    group.select.add(sync)
    if (group.active !== undefined) sync(group.active)
    return () => { group.select.delete(sync) }
  }
}

export function adaptReading(plugin: Plugin, navigation: Navigation, projects: ProjectFiles, settings: AdapterSettings) {
  const models = new Map<string, Projection>()
  const renderers = new WeakMap<HTMLElement, ReadingState>()
  const tabGroups = new Map<string, TabGroup>()
  const lightboxes = new Lightboxes(plugin.app)
  const previews = new ReferencePreviews(plugin.app, settings.values)
  let active = true
  plugin.register(() => previews.close())
  plugin.registerEvent(plugin.app.workspace.on('file-open', () => previews.close()))
  const views = () => plugin.app.workspace.getLeavesOfType('markdown').map(leaf => leaf.view).filter(v => v instanceof MarkdownView)
  const rendererFor = (view: MarkdownView) => (view.previewMode as unknown as { renderer?: SectionRenderer }).renderer
  const refreshPaths = (paths: Set<string>) => {
    if (!paths.size) return
    previews.close()
    for (const view of views()) {
      const embedded = () => Array.from(view.previewMode.containerEl.querySelectorAll<HTMLElement>('.markdown-preview-sizer'))
        .some(el => paths.has(renderers.get(el)?.renderer.owner.path ?? ''))
      if (paths.has(view.file?.path ?? '') || embedded()) view.previewMode.rerender(true)
    }
  }
  const modelFor = (path: string, source: string) => {
    let model = models.get(path)
    if (model?.source !== source) {
      model = project(source, projects.forFile(path), path, settings.values, doc => navigation.bibliography.forReading(doc, path, () => {
        const cached = models.get(path)
        if (!active || cached && cached !== model) return
        models.delete(path)
        refreshPaths(new Set([path]))
      }))
      models.delete(path)
      models.set(path, model)
      if (models.size > 6) models.delete(models.keys().next().value!)
    }
    return model
  }
  const patched = new Set<SectionRenderer>()
  const refresh = (force = true) => {
    previews.close()
    models.clear()
    for (const view of views()) if (isQmd(view.file?.path)) view.previewMode.rerender(force)
  }
  plugin.register(projects.onChange(refresh))
  plugin.register(settings.onChange('reading', key => {
    if (key === 'previewReferences' || key === 'previewCitations') previews.close()
    else refresh(false)
  }))
  const refreshResource = (file: TAbstractFile, oldPath?: string) => {
    const paths = new Set<string>()
    const folder = file instanceof TFolder
    const usesBibliography = (bibliographies: readonly string[]) => bibliographies.some(bib => bib === file.path || bib === oldPath ||
      folder && (bib.startsWith(file.path + '/') || oldPath && bib.startsWith(oldPath + '/')))
    const mark = (path: string) => { models.delete(path); paths.add(path) }
    for (const [path, model] of models) {
      if (usesBibliography(model.doc.bibliographies)) mark(path)
      else if (model.diagramFiles.has(file.path) || oldPath && model.diagramFiles.has(oldPath)) paths.add(path)
    }
    if (folder || isBibliographyPath(file.path) || oldPath && isBibliographyPath(oldPath)) {
      const inspect = (el: HTMLElement) => {
        const state = renderers.get(el)
        if (state && state.path === state.renderer.owner.path && usesBibliography(state.bibliographies)) mark(state.path)
      }
      for (const view of views()) {
        const sizer = rendererFor(view)?.sizerEl
        if (sizer) inspect(sizer)
        view.previewMode.containerEl.querySelectorAll<HTMLElement>('.markdown-preview-sizer').forEach(inspect)
      }
    }
    refreshPaths(paths)
  }
  const vault = plugin.app.vault
  plugin.registerEvent(vault.on('modify', refreshResource))
  plugin.registerEvent(vault.on('create', refreshResource))
  plugin.registerEvent(vault.on('delete', refreshResource))
  plugin.registerEvent(vault.on('rename', refreshResource))
  const attach = () => {
    if (!active) return
    for (const view of views()) {
      const renderer = rendererFor(view)
      if (!renderer || typeof renderer.parseFinish !== 'function' || typeof renderer.parseSync !== 'function') continue
      const proto = Object.getPrototypeOf(renderer) as SectionRenderer
      if (patched.has(proto)) continue
      patched.add(proto)
      const undo = patchParser(proto, modelFor, renderers)
      plugin.register(() => { undo(); for (const v of views()) if (isQmd(v.file?.path)) v.previewMode.rerender(true) })
      for (const v of views()) if (isQmd(v.file?.path)) v.previewMode.rerender(true)
    }
  }
  plugin.register(() => { active = false; models.clear() })
  plugin.registerEvent(plugin.app.workspace.on('layout-change', attach))
  plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', attach))
  plugin.app.workspace.onLayoutReady(attach)
  plugin.registerMarkdownPostProcessor(async (el, ctx: ReadingContext) => {
    if (!isQmd(ctx.sourcePath)) return
    const container = el.closest<HTMLElement>('.qmd-reference-preview')
    const preview = container && previews.models.get(container)
    const currentModel = () => {
      if (preview?.path === ctx.sourcePath) return preview.model
      const renderer = ctx.containerEl && renderers.get(ctx.containerEl)?.renderer
      if (renderer && renderer.owner.docId === ctx.docId && renderer.owner.path === ctx.sourcePath && typeof renderer.lastText === 'string') {
        return modelFor(ctx.sourcePath, renderer.lastText)
      }
      const section = ctx.getSectionInfo(el)
      return section ? modelFor(ctx.sourcePath, section.text) : models.get(ctx.sourcePath)
    }
    const model = currentModel()
    if (!model) return
    const { doc } = model
    for (const code of el.querySelectorAll<HTMLElement>('pre > code[class*="language-qmd-cell-"]')) {
      const info = /(?:^|\s)language-qmd-cell-(\d+)-([\w+#.-]+)/.exec(code.className)
      if (!info) continue
      const cell = doc.cells.get(Number(info[1]))
      if (cell) await renderCell(plugin.app, code, cell, model, ctx)
    }
    for (const link of el.querySelectorAll<HTMLAnchorElement>('a[data-qmd-ref]')) {
      const id = link.dataset.qmdRef!
      const local = doc.targets.get(id)
      link.title = local?.[0].title || id
      if (!container) previews.attach(link, id, ctx.sourcePath, currentModel)
      link.onclick = event => {
        event.preventDefault()
        event.stopPropagation()
        previews.close()
        const targets = currentModel()?.doc.targets.get(id)
        navigation.follow(id, ctx.sourcePath, event.ctrlKey || event.metaKey, targets?.length === 1 ? targets[0].line : undefined)
      }
    }
    if (!container) for (const link of el.querySelectorAll<HTMLElement>('[data-qmd-cite]')) {
      previews.attachCitation(link, link.dataset.qmdCite!, currentModel)
    }
    for (const link of el.querySelectorAll<HTMLAnchorElement>('a[data-qmd-resource]')) {
      link.onclick = event => {
        event.preventDefault()
        event.stopPropagation()
        navigation.openResource(link.dataset.qmdResource!, ctx.sourcePath, event.ctrlKey || event.metaKey)
      }
    }
    for (const marker of el.querySelectorAll<HTMLElement>('[data-qmd-attrs]')) {
      const line = Number(marker.dataset.qmdAttrs)
      const parent = marker.parentElement
      if (parent) {
        applyAttributes(parent, doc.attributes.get(line)?.data)
        if (doc.headings.has(line)) parent.dataset.heading = doc.headings.get(line)!.text
      }
      marker.remove()
    }
    for (const marker of el.querySelectorAll<HTMLElement>('[data-qmd-link-attrs]')) {
      const attrs = parseAttributes(marker.dataset.qmdLinkAttrs!)
      const link = marker.previousElementSibling as HTMLElement | null
      if (attrs && link) applyAttributes(link, attrs)
      marker.remove()
    }
    for (const marker of el.querySelectorAll<HTMLElement>('[data-qmd-table-widths]')) {
      const table = marker.closest('table')
      if (table) tableWidths(table, marker.dataset.qmdTableWidths)
      marker.remove()
    }
    for (const marker of el.querySelectorAll<HTMLElement>('[data-qmd-table-caption]')) {
      const line = Number(marker.dataset.qmdTableCaption)
      const table = marker.closest('table')
      const text = doc.tableCaptions.get(line)
      if (!table || text === undefined) continue
      const attrs = doc.attributes.get(line)?.data
      applyAttributes(table, attrs)
      const caption = table.createCaption()
      caption.classList.add('qmd-table-caption')
      caption.style.captionSide = (attrs?.values['tbl-cap-location'] ?? doc.defaults['tbl-cap-location'] ?? doc.defaults['cap-location']) === 'bottom' ? 'bottom' : 'top'
      const child = new MarkdownRenderChild(caption)
      ctx.addChild(child)
      const prefix = doc.numbering?.references.get(attrs?.id ?? '')?.caption ?? ''
      await MarkdownRenderer.render(plugin.app, escapeHtml(prefix) + projectInline(text, doc), caption, ctx.sourcePath, child)
      marker.remove()
    }
    for (const marker of el.querySelectorAll<HTMLElement>('[data-qmd-block]')) {
      const block = doc.divs.get(Number(marker.dataset.qmdBlock))
      const callout = marker.closest<HTMLElement>('.callout')
      if (!block || !callout) continue
      callout.classList.add('qmd-block', 'qmd-block-' + block.kind)
      if (block.kind.startsWith('content-') && readingVisibility(block.attributes, doc.defaults) === true) callout.classList.add('qmd-block-div')
      applyAttributes(callout, block.attributes)
      if (block.attributes.classes.includes('lightbox')) callout.dataset.qmdGallery = block.attributes.values.group || String(block.start)
      if (block.kind.startsWith('callout-')) {
        if ((block.attributes.values.icon ?? scalar(doc.defaults['callout-icon'])) === 'false') callout.classList.add('qmd-no-icon')
        const appearance = block.attributes.values.appearance ?? scalar(doc.defaults['callout-appearance'])
        if (appearance === 'simple' || appearance === 'minimal') callout.classList.add('qmd-' + appearance)
      }
      if (block.kind === 'panel-tabset') {
        const name = block.attributes.values.group
        if (name && !container) {
          const key = ctx.sourcePath + '\n' + name
          const group = tabGroups.get(key) ?? { select: new Set() }
          tabGroups.set(key, group)
          const detach = tabset(callout, group)
          const child = new MarkdownRenderChild(callout)
          ctx.addChild(child)
          child.register(() => { detach?.(); if (!group.select.size) tabGroups.delete(key) })
        } else tabset(callout)
      }
      else {
        const content = callout.querySelector<HTMLElement>(':scope > .callout-content')
        if (content) layoutBlock(content, block, doc.defaults)
      }
      marker.remove()
    }
    for (const marker of el.querySelectorAll<HTMLElement>('[data-qmd-figure]')) {
      const line = Number(marker.dataset.qmdFigure)
      const image = doc.images.get(line)
      const embed = marker.previousElementSibling as HTMLElement | null
      if (!image || !embed?.matches('img, .internal-embed, a')) continue
      const figure = (el.ownerDocument.defaultView ?? window).createEl('figure', { cls: 'qmd-figure' })
      applyAttributes(figure, image.attributes)
      const height = dimension(image.attributes?.values.height)
      if (height) {
        figure.style.removeProperty('height')
        figure.style.setProperty('--qmd-image-height', height)
      }
      if (!figure.dataset.qmdAlign && ['left', 'right', 'center'].includes(String(doc.defaults['fig-align']))) {
        figure.dataset.qmdAlign = String(doc.defaults['fig-align'])
      }
      embed.replaceWith(figure)
      figure.append(embed)
      const alt = image.attributes?.values['fig-alt']
      if (alt) {
        embed.setAttribute('alt', alt)
        embed.querySelector('img')?.setAttribute('alt', alt)
      }
      const ref = doc.numbering?.references.get(image.attributes?.id ?? '')
      if (image.caption || ref) {
        const caption = figure.createEl('figcaption')
        const child = new MarkdownRenderChild(caption)
        ctx.addChild(child)
        if ((image.attributes?.values['fig-cap-location'] ?? doc.defaults['fig-cap-location']) === 'top') figure.prepend(caption)
        const prefix = image.caption ? ref?.caption : ref?.title
        await MarkdownRenderer.render(plugin.app, escapeHtml(prefix ?? '') + projectInline(image.caption, doc), caption, ctx.sourcePath, child)
      }
      const gallery = figure.closest<HTMLElement>('[data-qmd-gallery]')?.dataset.qmdGallery
      if (!container && !image.attributes?.classes.includes('nolightbox') && (gallery || image.attributes?.classes.includes('lightbox') || doc.defaults.lightbox === true)) {
        const description = image.attributes?.values.description || figure.querySelector('figcaption')?.textContent?.trim() || alt || ''
        lightboxes.attach(ctx, { line, figure, description }, embed, image.attributes?.values.group || gallery)
      }
      marker.remove()
    }
    for (const math of el.querySelectorAll<HTMLElement>('.math-block[data-qmd-equation]')) {
      applyAttributes(math, doc.attributes.get(Number(math.dataset.qmdEquation))?.data)
    }
  })
}
