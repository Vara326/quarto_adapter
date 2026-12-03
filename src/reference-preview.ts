import { HoverPopover, MarkdownRenderer, type App, type HoverParent } from 'obsidian'
import { label } from './language'
import type { Projection } from './projection'
import type { Preferences } from './settings'

interface PopoverControls extends HoverPopover {
  hide(): void
  onHide(): void
  setIsFocused(focused: boolean): void
  watchResize(element: HTMLElement): void
}

const ObsidianPopover = HoverPopover as new (...args: ConstructorParameters<typeof HoverPopover>) => PopoverControls

class ReferencePopover extends ObsidianPopover {
  constructor(private previews: ReferencePreviews, readonly link: HTMLAnchorElement,
    private model: Projection, private markdown: string, private path: string) {
    super(previews, link, 280)
    this.hoverEl.addClass('qmd-reference-popover')
    link.ownerDocument.addEventListener('keydown', this.dismissOnEscape, true)
  }

  private dismissOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    const path = event.composedPath()
    if (path.includes(this.link) || path.includes(this.hoverEl)) event.stopPropagation()
    this.hide()
  }

  onload() {
    const content = this.hoverEl.createDiv({ cls: 'qmd-reference-preview markdown-rendered', attr: { role: 'tooltip' } })
    content.id = 'qmd-preview-' + crypto.randomUUID()
    this.link.setAttribute('aria-describedby', content.id)
    this.previews.models.set(content, { path: this.path, model: this.model })
    this.watchResize(this.hoverEl)
    const visibility = new IntersectionObserver(entries => {
      if (!entries[0]?.isIntersecting) this.hide()
    }, { root: this.link.ownerDocument })
    visibility.observe(this.link)
    this.register(() => visibility.disconnect())
    this.register(() => {
      if (this.link.getAttribute('aria-describedby') === content.id) this.link.removeAttribute('aria-describedby')
    })
    void this.renderContent(content)
  }

  private async renderContent(content: HTMLElement) {
    try {
      await MarkdownRenderer.render(this.previews.app, this.markdown, content, this.path, this)
      if (this.previews.current !== this) return
      content.querySelector<HTMLElement>(':scope > .callout.is-collapsed > .callout-title')?.click()
      const listing = content.querySelector<HTMLDetailsElement>(':scope > .qmd-cell > details')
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
    const title = link.title
    const open = (focused: boolean) => {
      if (!this.prefs.previewReferences) {
        link.title = title
        return
      }
      if (this.current?.link !== link) {
        this.close()
        const model = getModel(), markdown = model?.preview(id)
        if (!model || !markdown) {
          link.title = model?.doc.targets.get(id)?.[0].title || id
          return
        }
        link.removeAttribute('title')
        this.current = new ReferencePopover(this, link, model, markdown, path)
      }
      if (focused) this.current.setIsFocused(true)
    }
    link.onmouseenter = () => open(false)
    link.onfocus = () => open(true)
    link.onblur = () => {
      if (this.current?.link !== link) return
      this.current.setIsFocused(false)
      if (!link.matches(':hover') && !this.current.hoverEl.matches(':hover')) this.close()
    }
  }

  close() { this.current?.hide() }
}
