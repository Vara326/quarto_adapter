import { around } from 'monkey-around'
import { loadPrism, MarkdownRenderChild, MarkdownRenderer, MarkdownView, Plugin, type Loc } from 'obsidian'
import { isQmd } from './indexing'
import { Navigation } from './navigation'
import { dimension, inlineClasses, project, textStyle, type Projection } from './projection'
import { parseAttributes, type Attributes } from './inline'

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

function tabset(callout: HTMLElement) {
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
  for (const child of children) {
    if (child.tagName === first.tagName) {
      const index = panels.length
      const btn = tabs.createEl('button', { text: child.textContent ?? '', attr: { type: 'button', role: 'tab' } })
      btn.onclick = () => select(index)
      btn.onkeydown = event => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (!step) return
        event.preventDefault()
        const next = (index + step + buttons.length) % buttons.length
        select(next)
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
}

export function adaptReading(plugin: Plugin, navigation: Navigation) {
  const models = new Map<string, Projection>()
  const modelFor = (path: string, source: string) => {
    let model = models.get(path)
    if (model?.source !== source) {
      model = project(source)
      models.delete(path)
      models.set(path, model)
      if (models.size > 6) models.delete(models.keys().next().value!)
    }
    return model
  }
  const patched = new Set<SectionRenderer>()
  let active = true
  const views = () => plugin.app.workspace.getLeavesOfType('markdown').map(leaf => leaf.view).filter(v => v instanceof MarkdownView)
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
      const language = info[2], cell = doc.cells.get(Number(info[1]))
      code.dataset.language = language
      if (cell?.options.label) code.dataset.qmdId = cell.options.label
      const prism = await loadPrism()
      const grammar = prism.languages[language]
      const text = code.textContent ?? ''
      if (Object.hasOwn(prism.languages, language) && typeof grammar === 'object' && grammar && text.length < 64000) {
        const fragment = el.ownerDocument.createDocumentFragment()
        let offset = 0
        for (const token of prism.tokenize(text, grammar)) {
          if (typeof token === 'string') fragment.append(token)
          else {
            const span = el.ownerDocument.createElement('span')
            span.className = 'token ' + token.type
            span.textContent = text.slice(offset, offset + token.length)
            fragment.append(span)
          }
          offset += token.length
        }
        code.replaceChildren(fragment)
      }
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
    for (const marker of el.querySelectorAll<HTMLElement>('[data-qmd-block]')) {
      const block = doc.divs.get(Number(marker.dataset.qmdBlock))
      const callout = marker.closest<HTMLElement>('.callout')
      if (!block || !callout) continue
      callout.classList.add('qmd-block', 'qmd-block-' + block.kind)
      applyAttributes(callout, block.attributes)
      if (block.attributes.values.icon === 'false') callout.classList.add('qmd-no-icon')
      if (['simple', 'minimal'].includes(block.attributes.values.appearance)) callout.classList.add('qmd-' + block.attributes.values.appearance)
      if (block.kind === 'panel-tabset') tabset(callout)
      marker.remove()
    }
    for (const marker of el.querySelectorAll<HTMLElement>('[data-qmd-figure]')) {
      const image = doc.images.get(Number(marker.dataset.qmdFigure))
      const embed = marker.previousElementSibling
      if (!image || !embed || !embed.matches('img, .internal-embed, a.image-embed')) continue
      const figure = el.ownerDocument.createElement('figure')
      figure.className = 'qmd-figure'
      applyAttributes(figure, image.attributes)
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
        await MarkdownRenderer.render(plugin.app, image.caption, caption, ctx.sourcePath, child)
      }
      marker.remove()
    }
    if (section && el.querySelector('.math-block')) {
      const attrs = doc.attributes.get(section.lineEnd)
      if (attrs) applyAttributes(el, attrs.data)
    }
  })
}
