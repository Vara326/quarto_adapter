import { MarkdownRenderChild, Modal, type App, type MarkdownPostProcessorContext } from 'obsidian'
import { label } from './language'

interface LightboxImage {
  line: number
  figure: HTMLElement
  description: string
}

export class Lightboxes {
  private groups = new Map<string, Set<LightboxImage>>()
  constructor(private app: App) {}

  attach(ctx: MarkdownPostProcessorContext, item: LightboxImage, embed: HTMLElement, group?: string) {
    const key = group && ctx.sourcePath + '\n' + group
    const items = (key && this.groups.get(key)) || new Set<LightboxImage>()
    if (key) this.groups.set(key, items)
    items.add(item)
    embed.tabIndex = 0
    embed.setAttribute('role', 'button')
    embed.setAttribute('aria-label', label('放大图片', 'Enlarge image') + (item.description ? ' ' + item.description : ''))
    embed.classList.add('qmd-zoom')
    const child = new MarkdownRenderChild(item.figure)
    let active: Modal | undefined
    ctx.addChild(child)
    child.register(() => {
      items.delete(item)
      active?.close()
      if (key && !items.size) this.groups.delete(key)
    })
    const open = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      const images = new Map<number, LightboxImage>()
      for (const entry of items) if (entry.figure.querySelector('img[src]')) images.set(entry.line, entry)
      const gallery = Array.from(images.values()).sort((a, b) => a.line - b.line)
      let index = gallery.findIndex(entry => entry.line === item.line)
      if (index < 0) return
      const modal = new Modal(this.app)
      active?.close()
      active = modal
      modal.onClose = () => { active = undefined }
      modal.setTitle(label('图片预览', 'Image preview'))
      const picture = modal.contentEl.createEl('img', { cls: 'qmd-lightbox-image' })
      const caption = modal.contentEl.createEl('p')
      const show = (step: number) => {
        index = (index + step + gallery.length) % gallery.length
        const current = gallery[index]
        const img = current.figure.querySelector('img')
        if (!img) return
        picture.src = img.currentSrc || img.src
        picture.alt = img.alt
        caption.textContent = current.description
        caption.hidden = !current.description
      }
      if (gallery.length > 1) {
        const controls = modal.contentEl.createDiv({ cls: 'qmd-lightbox-controls' })
        controls.createEl('button', { text: label('上一张', 'Previous image') }).onclick = () => show(-1)
        controls.createEl('button', { text: label('下一张', 'Next image') }).onclick = () => show(1)
        modal.scope.register([], 'ArrowLeft', () => { show(-1); return false })
        modal.scope.register([], 'ArrowRight', () => { show(1); return false })
      }
      show(0)
      modal.open()
    }
    child.registerDomEvent(embed, 'click', open)
    child.registerDomEvent(embed, 'keydown', event => { if (event.key === 'Enter' || event.key === ' ') open(event) })
  }
}
