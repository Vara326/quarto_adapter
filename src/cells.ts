import { MarkdownRenderChild, MarkdownRenderer, type App, type MarkdownPostProcessorContext } from 'obsidian'
import type { Viz } from '@viz-js/viz'
import { resolvePath, scalar } from './metadata'
import { cellPresentation } from './crossrefs'
import { dimension, escapeHtml, projectInline, type Projection } from './projection'
import { grammarFor, loadPrism } from './prism'
import type { CodeCell } from './syntax'
import { label } from './language'

let graphviz: Promise<Viz> | undefined

async function colorCode(code: HTMLElement, cell: CodeCell, numbered: boolean, sourceLine: number) {
  const prism = await loadPrism()
  const text = code.textContent ?? ''
  const grammar = text.length < 64000 ? grammarFor(prism, cell.language) : undefined
  if (!grammar && !numbered) return
  const fragment = (code.ownerDocument.defaultView ?? window).createFragment()
  let offset = 0, line = sourceLine, lineStart = true
  for (const token of grammar ? prism.tokenize(text, grammar) : [text]) {
    const value = text.slice(offset, offset + token.length)
    for (const piece of numbered ? value.match(/[^\n]*\n|[^\n]+$/g) ?? [] : [value]) {
      if (numbered && lineStart) {
        const number = fragment.createSpan({ cls: 'qmd-line-number', attr: { 'aria-hidden': 'true' } })
        number.dataset.line = line >= cell.bodyStart ? String(line - cell.bodyStart + 1) : ''
      }
      if (typeof token === 'string') fragment.append(piece)
      else fragment.createSpan({ cls: 'token ' + token.type, text: piece })
      lineStart = piece.endsWith('\n')
      if (lineStart) line++
    }
    offset += token.length
  }
  code.replaceChildren(fragment)
}

async function drawDiagram(app: App, cell: CodeCell, model: Projection, path: string, container: HTMLElement, child: MarkdownRenderChild) {
  let source = model.lines.slice(cell.bodyStart, cell.end).join('\n')
  if (cell.options.file) {
    const target = resolvePath(path, cell.options.file, model.doc.projectRoot)
    const file = target && app.vault.getFileByPath(target)
    if (!file) throw new Error(label('找不到图形文件 ', 'Diagram file not found: ') + cell.options.file)
    source = await app.vault.cachedRead(file)
  }
  if (cell.diagram === 'dot') {
    graphviz ??= import('@viz-js/viz').then(module => module.instance()).catch(error => { graphviz = undefined; throw error })
    const svg = (await graphviz).renderString(source, { format: 'svg' })
    container.createEl('img', { attr: { src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg), alt: cell.options['fig-alt'] ?? 'Graphviz' } })
  } else {
    let length = 3
    for (const match of source.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1)
    const fence = '`'.repeat(length)
    await MarkdownRenderer.render(app, fence + 'mermaid\n' + source + '\n' + fence, container, path, child)
  }
}

export async function renderCell(app: App, code: HTMLElement, cell: CodeCell, model: Projection, ctx: MarkdownPostProcessorContext) {
  const { doc } = model
  const pre = code.parentElement!
  code.dataset.language = cell.language || 'text'
  const options = cell.options
  const option = (key: string) => options[key] ?? scalar(doc.defaults[key])
  if (option('code-overflow') === 'wrap') pre.classList.add('qmd-code-wrap')
  const { echo, diagram, hideCode, listing, result } = cellPresentation(cell, doc)
  const fold = option('code-fold')
  if (hideCode && !result) { pre.remove(); return }
  const sourceLine = echo === 'fenced' ? cell.start + 1 : cell.bodyStart
  if (sourceLine > cell.start + 1) {
    code.textContent = model.lines.slice(sourceLine, cell.end).join('\n') + '\n'
  }
  const numbered = option('code-line-numbers') === 'true'
  const highlight = () => colorCode(code, cell, numbered, sourceLine)
  if (listing || result || options.filename || fold === 'true' || fold === 'show') {
    const win = code.ownerDocument.defaultView ?? window
    const figure = win.createEl('figure', { cls: 'qmd-cell' })
    const container = listing && result ? win.createDiv({ cls: 'qmd-cell-pair' }) : figure
    pre.replaceWith(container)
    if (container !== figure) container.append(figure)
    const output = listing && result ? container.createEl('figure', { cls: 'qmd-cell' }) : figure
    const id = listing ? listing.id : options.label
    if (id) figure.dataset.qmdId = id
    if (result?.id) output.dataset.qmdId = result.id
    const child = new MarkdownRenderChild(container)
    ctx.addChild(child)
    let details: HTMLDetailsElement | undefined
    if (options.filename && !hideCode) figure.createDiv({ cls: 'qmd-filename', text: options.filename })
    if (hideCode && !diagram) pre.remove()
    else if (fold === 'true' || fold === 'show') {
      details = figure.createEl('details')
      details.open = fold === 'show'
      details.createEl('summary', { text: option('code-summary') ?? label('代码', 'Code', doc.language) })
      details.append(pre)
    } else figure.append(pre)
    if (diagram) {
      const graphic = output.createDiv({ cls: 'qmd-diagram' })
      if (options['fig-alt']) graphic.setAttribute('aria-label', options['fig-alt'])
      for (const key of ['width', 'height'] as const) {
        const value = options['fig-' + key]
        const size = dimension(options['out-' + key] ?? (value && /^\d+(?:\.\d+)?$/.test(value) ? value + 'in' : value))
        if (size) graphic.style[key] = size
      }
      try {
        await drawDiagram(app, cell, model, ctx.sourcePath, graphic, child)
        if (hideCode) {
          if (pre.parentElement?.tagName === 'DETAILS') pre.parentElement.remove()
          else pre.remove()
        }
      } catch (error) {
        graphic.replaceChildren()
        graphic.createEl('small', { text: label('图形预览失败', 'Diagram preview failed') + ' · ' + (error instanceof Error ? error.message : String(error)) })
      }
      output.dataset.qmdAlign = option('fig-align') ?? 'center'
    }
    for (const [target, caption] of [[figure, listing], [output, result]] as const) {
      if (!caption) continue
      const { kind, text, id } = caption
      const ref = id ? doc.numbering?.references.get(id) : undefined
      if (!text && !ref) continue
      const cap = target.createEl('figcaption')
      if ((option(kind + '-cap-location') ?? option('cap-location') ?? (kind === 'fig' ? 'bottom' : 'top')) === 'top') target.prepend(cap)
      const prefix = text ? ref?.caption : ref?.title
      await MarkdownRenderer.render(app, escapeHtml(prefix ?? '') + projectInline(text?.trim() ?? '', doc), cap, ctx.sourcePath, child)
    }
    if (!figure.contains(pre)) return
    if (details && !details.open) {
      child.registerDomEvent(details, 'toggle', highlight, { once: true })
      return
    }
  } else if (options.label) pre.dataset.qmdId = options.label
  await highlight()
}
