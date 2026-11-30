import { loadPrism, MarkdownRenderChild, MarkdownRenderer, type App, type MarkdownPostProcessorContext } from 'obsidian'
import type { Viz } from '@viz-js/viz'
import { mapping, resolvePath, scalar } from './metadata'
import { dimension, projectInline, type Projection } from './projection'
import type { CodeCell } from './syntax'

let graphviz: Promise<Viz> | undefined

async function colorCode(code: HTMLElement, cell: CodeCell, numbered: boolean) {
  const prism = await loadPrism()
  const language = cell.language
  const grammar = prism.languages[language]
  const text = code.textContent ?? ''
  const color = Object.hasOwn(prism.languages, language) && grammar && typeof grammar === 'object' && text.length < 64000
  if (!color && !numbered) return
  const fragment = code.ownerDocument.createDocumentFragment()
  let offset = 0, line = cell.start + 1, lineStart = true
  for (const token of color ? prism.tokenize(text, grammar!) : [text]) {
    const value = text.slice(offset, offset + token.length)
    for (const piece of numbered ? value.match(/[^\n]*\n|[^\n]+$/g) ?? [] : [value]) {
      if (numbered && lineStart) {
        const number = code.ownerDocument.createElement('span')
        number.className = 'qmd-line-number'
        number.setAttribute('aria-hidden', 'true')
        number.dataset.line = line >= cell.bodyStart ? String(line - cell.bodyStart + 1) : ''
        fragment.append(number)
      }
      if (typeof token === 'string') fragment.append(piece)
      else {
        const span = code.ownerDocument.createElement('span')
        span.className = 'token ' + token.type
        span.textContent = piece
        fragment.append(span)
      }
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
    if (!file) throw new Error('找不到图形文件 ' + cell.options.file)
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
  const caption = options['fig-cap'] || options['tbl-cap'] || options['lst-cap']
  const fold = option('code-fold')
  const execute = (key: string) => options[key] ?? scalar(mapping(doc.defaults.execute)[key])
  const diagram = cell.diagram && !['eval', 'output', 'include'].some(key => execute(key) === 'false')
  if (options.label) pre.dataset.qmdId = options.label
  if (diagram || caption || options.filename || fold === 'true' || fold === 'show') {
    const figure = code.ownerDocument.createElement('figure')
    figure.className = 'qmd-cell'
    if (options.label) {
      delete pre.dataset.qmdId
      figure.dataset.qmdId = options.label
    }
    pre.replaceWith(figure)
    const child = new MarkdownRenderChild(figure)
    ctx.addChild(child)
    if (options.filename) figure.createDiv({ cls: 'qmd-filename', text: options.filename })
    if (fold === 'true' || fold === 'show') {
      const details = figure.createEl('details')
      details.open = fold === 'show'
      details.createEl('summary', { text: option('code-summary') ?? '代码' })
      details.append(pre)
    } else figure.append(pre)
    if (diagram) {
      const graphic = figure.createDiv({ cls: 'qmd-diagram' })
      if (options['fig-alt']) graphic.setAttribute('aria-label', options['fig-alt'])
      for (const key of ['width', 'height'] as const) {
        const value = options['fig-' + key]
        const size = dimension(options['out-' + key] ?? (value && /^\d+(?:\.\d+)?$/.test(value) ? value + 'in' : value))
        if (size) graphic.style[key] = size
      }
      try {
        await drawDiagram(app, cell, model, ctx.sourcePath, graphic, child)
        if (execute('echo') !== 'true' && execute('echo') !== 'fenced') {
          if (pre.parentElement?.tagName === 'DETAILS') pre.parentElement.remove()
          else pre.remove()
        }
      } catch (error) {
        graphic.replaceChildren()
        graphic.createEl('small', { text: '图形预览失败 · ' + (error instanceof Error ? error.message : String(error)) })
      }
      figure.dataset.qmdAlign = option('fig-align') ?? 'center'
    }
    if (caption) {
      const cap = figure.createEl('figcaption')
      const type = options['tbl-cap'] ? 'tbl' : options['lst-cap'] ? 'lst' : 'fig'
      if ((option(type + '-cap-location') ?? option('cap-location')) === 'top') figure.prepend(cap)
      await MarkdownRenderer.render(app, projectInline(caption.trim(), doc), cap, ctx.sourcePath, child)
    }
  }
  if (pre.parentElement) await colorCode(code, cell, option('code-line-numbers') === 'true')
}
