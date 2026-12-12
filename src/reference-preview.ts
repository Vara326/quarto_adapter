import { HoverPopover, MarkdownRenderer, type App, type HoverParent } from 'obsidian'
import { label } from './language'
import type { Projection } from './projection'
import type { Preferences } from './settings'
import type { Citation } from './citations'

type Preview = { model: Projection, markdown: string, path: string } | { citation: Citation }

interface PopoverControls extends HoverPopover {
  hide(): void
  onHide(): void
  setIsFocused(focused: boolean): void
  watchResize(element: HTMLElement): void
}

const ObsidianPopover = HoverPopover as new (...args: ConstructorParameters<typeof HoverPopover>) => PopoverControls

class ReferencePopover extends ObsidianPopover {
  constructor(private previews: ReferencePreviews, readonly link: HTMLElement, private preview: Preview) {
    super(previews, link, 280)
    this.hoverEl.addClass('qmd-reference-popover')
    link.ownerDocument.addEventListener('keydown', this.dismissOnEscape, true)
  }

  private dismissOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    const path = event.composedPath()
    if (path.includes(this.link) || path.includes(this.hoverEl)) event.stopPropagation()
    if (this.hoverEl.contains(this.link.ownerDocument.activeElement)) this.link.focus({ preventScroll: true })
    this.hide()
  }

  onload() {
    const content = this.hoverEl.createDiv({ cls: 'qmd-reference-preview markdown-rendered', attr: { role: 'tooltip' } })
    content.id = 'qmd-preview-' + crypto.randomUUID()
    this.link.setAttribute('aria-describedby', content.id)
    this.watchResize(this.hoverEl)
    const visibility = new IntersectionObserver(entries => {
      if (!entries[0]?.isIntersecting) this.hide()
    }, { root: this.link.ownerDocument })
    visibility.observe(this.link)
    this.register(() => visibility.disconnect())
    this.register(() => {
      if (this.link.getAttribute('aria-describedby') === content.id) this.link.removeAttribute('aria-describedby')
    })
    if ('citation' in this.preview) {
      const { citation } = this.preview
      content.addClass('qmd-citation-preview')
      content.createDiv({ cls: 'qmd-citation-title', text: citation.title || '@' + citation.id })
      const details = [citation.authors.map(a => a.name).join(', '), citation.year].filter(Boolean).join(' · ')
      if (details) content.createDiv({ cls: 'qmd-citation-details', text: details })
      if (citation.title) content.createDiv({ cls: 'qmd-citation-key', text: '@' + citation.id })
      if (citation.doi) {
        content.setAttribute('role', 'dialog')
        content.setAttribute('aria-label', label('文献详情', 'Citation details'))
        content.createEl('a', { cls: 'external-link', text: citation.doi, href: citation.doi,
          attr: { target: '_blank', rel: 'noopener noreferrer' } })
        this.registerDomEvent(content, 'focusin', () => this.setIsFocused(true))
        this.registerDomEvent(content, 'focusout', event => {
          if (event.relatedTarget !== this.link && !content.contains(event.relatedTarget as Node | null)) this.setIsFocused(false)
        })
      }
    } else {
      this.previews.models.set(content, this.preview)
      void this.renderContent(content, this.preview)
    }
  }

  private async renderContent(content: HTMLElement, { markdown, path }: { markdown: string, path: string }) {
    try {
      await MarkdownRenderer.render(this.previews.app, markdown, content, path, this)
      if (this.previews.current !== this) return
      content.querySelector<HTMLElement>(':scope > .callout.is-collapsed > .callout-title')?.click()
      const listing = content.querySelector<HTMLDetailsElement>(':scope > .qmd-cell > details, :scope > .qmd-cell-pair > .qmd-cell > details')
      if (listing) listing.open = true
    } catch {
      if (this.previews.current === this) content.setText(label('无法预览此引用。', 'This reference could not be previewed.'))
    }
  }

  onHide() {
    this.link.ownerDocument.removeEventListener('keydown', this.dismissOnEscape, true)
    super.onHide()
    if (this.previews.current === this) this.previews.current = null
  }
}

export class ReferencePreviews implements HoverParent {
  hoverPopover: HoverPopover | null = null
  current: ReferencePopover | null = null
  readonly models = new WeakMap<HTMLElement, { path: string, model: Projection }>()

  constructor(readonly app: App, private prefs: Preferences) {}

  attach(link: HTMLAnchorElement, id: string, path: string, getModel: () => Projection | undefined) {
    this.bind(link, () => this.prefs.previewReferences, () => {
      const model = getModel(), markdown = model?.preview(id)
      if (model && markdown) return { model, markdown, path }
    })
  }

  attachCitation(link: HTMLElement, id: string, getModel: () => Projection | undefined) {
    link.tabIndex = 0
    this.bind(link, () => this.prefs.previewCitations, () => {
      const doc = getModel()?.doc
      const citation = doc?.defaults['citations-hover'] !== false && doc?.citation?.(id)
      if (citation) return { citation }
    })
  }

  private bind(link: HTMLElement, enabled: () => boolean, getPreview: () => Preview | undefined) {
    const title = link.title
    const open = (focused: boolean) => {
      if (!enabled()) {
        link.title = title
        return
      }
      if (this.current?.link !== link) {
        this.close()
        const preview = getPreview()
        if (!preview) {
          link.title = title
          return
        }
        link.removeAttribute('title')
        this.current = new ReferencePopover(this, link, preview)
      }
      if (focused) this.current.setIsFocused(true)
    }
    link.onmouseenter = () => open(false)
    link.onfocus = () => open(true)
    link.onblur = event => {
      if (this.current?.link !== link) return
      if (this.current.hoverEl.contains(event.relatedTarget as Node | null)) return
      this.current.setIsFocused(false)
      if (!link.matches(':hover') && !this.current.hoverEl.matches(':hover')) this.close()
    }
  }

  close() { this.current?.hide() }
}
