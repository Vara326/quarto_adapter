import { around } from 'monkey-around'
import { MarkdownRenderChild, MarkdownRenderer, MarkdownView, Plugin, type Loc, type TAbstractFile } from 'obsidian'
import { renderCell } from './cells'
import { layoutBlock, tableWidths } from './layout'
import { Lightboxes } from './lightbox'
import type { ProjectFiles } from './projects'
import { scalar } from './metadata'
import { isQmd } from './indexing'
import { Navigation } from './navigation'
import { dimension, inlineClasses, project, projectInline, textStyle, type Projection } from './projection'
import { parseAttributes, readingVisibility, type Attributes } from './inline'

interface ParsedSections { sections: { pos: { start: Loc, end: Loc } }[] }
interface SectionRenderer {
  owner: { path?: string }
  text: string
  parseSync(): void
  parseAsync(): void
  parseFinish(text: string, sections: ParsedSections): void
  onRender(): void
}

function mapLocation(loc: Loc, model: Projection, end: boolean) {
  const original = model.lines[loc.line]
  if (original === undefined) return
  const col = end ? original.length : Math.min(original.length, loc.col)
  loc.col = col
  loc.offset = model.offsets[loc.line] + col
}

function patchParser(proto: SectionRenderer, modelFor: (path: string, text: string) => Projection) {
  const wrap = (parse: () => void) => function(this: SectionRenderer) {
    const renderer = this
    const path = renderer.owner?.path
    if (!path || !isQmd(path)) return parse.call(renderer)
    let model: Projection
    const parser = new Proxy(renderer, {
      get(target, property) {
        if (property === 'text') {
          model = modelFor(path, target.text)
          return model.text
        }
        if (property === 'parseFinish') return (_: string, result: ParsedSections) => {
          for (const section of result.sections) {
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
  const tabs = content.createDiv({ cls: 'qmd-tabs', attr: { role: 'tablist', 'aria-label': '选项卡' } })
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
      if (child instanceof HTMLElement && child.dataset.qmdId) panel.dataset.qmdId = child.dataset.qmdId
      panels.push(panel)
      child.remove()
    } else if (panels.length) panels.at(-1)!.append(child)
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

export function adaptReading(plugin: Plugin, navigation: Navigation, projects: ProjectFiles) {
  const models = new Map<string, Projection>()
  const tabGroups = new Map<string, TabGroup>()
  const lightboxes = new Lightboxes(plugin.app)
  const modelFor = (path: string, source: string) => {
    let model = models.get(path)
    if (model?.source !== source) {
      model = project(source, projects.forFile(path), path)
      models.delete(path)
      models.set(path, model)
      if (models.size > 6) models.delete(models.keys().next().value!)
    }
    return model
  }
  const patched = new Set<SectionRenderer>()
  let active = true
  const views = () => plugin.app.workspace.getLeavesOfType('markdown').map(leaf => leaf.view).filter(v => v instanceof MarkdownView)
  plugin.register(projects.onChange(() => {
    models.clear()
    for (const view of views()) if (isQmd(view.file?.path)) view.previewMode.rerender(true)
  }))
  const refreshDiagram = (file: TAbstractFile, oldPath?: string) => {
    if (!Array.from(models.values()).some(model => model.diagramFiles.has(file.path) || oldPath && model.diagramFiles.has(oldPath))) return
    for (const view of views()) {
      const used = view.file && models.get(view.file.path)?.diagramFiles
      if (used?.has(file.path) || (oldPath && used?.has(oldPath))) view.previewMode.rerender(true)
    }
  }
  const vault = plugin.app.vault
  plugin.registerEvent(vault.on('modify', refreshDiagram))
  plugin.registerEvent(vault.on('create', refreshDiagram))
  plugin.registerEvent(vault.on('delete', refreshDiagram))
  plugin.registerEvent(vault.on('rename', refreshDiagram))
  const attach = () => {
    if (!active) return
    for (const view of views()) {
      const renderer = (view.previewMode as unknown as { renderer?: SectionRenderer }).renderer
      if (!renderer || typeof renderer.parseFinish !== 'function' || typeof renderer.parseSync !== 'function') continue
      const proto = Object.getPrototypeOf(renderer) as SectionRenderer
      if (patched.has(proto)) continue
      patched.add(proto)
      const undo = patchParser(proto, modelFor)
      plugin.register(() => { undo(); for (const v of views()) if (isQmd(v.file?.path)) v.previewMode.rerender(true) })
      for (const v of views()) if (isQmd(v.file?.path)) v.previewMode.rerender(true)
    }
  }
  plugin.register(() => { active = false; models.clear() })
  plugin.registerEvent(plugin.app.workspace.on('layout-change', attach))
  plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', attach))
  plugin.app.workspace.onLayoutReady(attach)
  plugin.registerMarkdownPostProcessor(async (el, ctx) => {
    if (!isQmd(ctx.sourcePath)) return
    const section = ctx.getSectionInfo(el)
    const model = section ? modelFor(ctx.sourcePath, section.text) : models.get(ctx.sourcePath)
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
      link.onclick = event => {
        event.preventDefault()
        event.stopPropagation()
        const latest = ctx.getSectionInfo(el)
        const targets = latest ? modelFor(ctx.sourcePath, latest.text).doc.targets.get(id) : undefined
        navigation.follow(id, ctx.sourcePath, event.ctrlKey || event.metaKey, targets?.length === 1 ? targets[0].line : undefined)
      }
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
        if (name) {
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
      if (!image || !embed || !embed.matches('img, .internal-embed, a.image-embed, a:has(img, .image-embed)')) continue
      const figure = el.ownerDocument.createElement('figure')
      figure.className = 'qmd-figure'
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
      if (image.caption) {
        const caption = figure.createEl('figcaption')
        const child = new MarkdownRenderChild(caption)
        ctx.addChild(child)
        if ((image.attributes?.values['fig-cap-location'] ?? doc.defaults['fig-cap-location']) === 'top') figure.prepend(caption)
        await MarkdownRenderer.render(plugin.app, projectInline(image.caption, doc), caption, ctx.sourcePath, child)
      }
      const gallery = figure.closest<HTMLElement>('[data-qmd-gallery]')?.dataset.qmdGallery
      if (gallery || image.attributes?.classes.includes('lightbox') || doc.defaults.lightbox === true) {
        const description = image.attributes?.values.description || figure.querySelector('figcaption')?.textContent?.trim() || alt || ''
        lightboxes.attach(ctx, { line, figure, description }, embed, image.attributes?.values.group || gallery)
      }
      marker.remove()
    }
    if (section && el.querySelector('.math-block')) {
      const attrs = doc.attributes.get(section.lineEnd)
      if (attrs) applyAttributes(el, attrs.data)
    }
  })
}
