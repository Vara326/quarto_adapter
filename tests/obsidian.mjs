import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const vault = resolve(process.argv[2] ?? '.local/QuartoAdapterQA')
const scope = 'qa-' + Date.now().toString(36)
const cli = (...args) => execFileSync(process.platform === 'win32' ? 'Obsidian.com' : 'obsidian',
  ['vault=' + basename(vault), ...args], { encoding: 'utf8', timeout: 30000, windowsHide: true }).trim()
assert.equal(resolve(cli('vault', 'info=path')), vault)
cli('dev:debug', 'on')
cli('dev:cdp', 'method=Page.bringToFront')
const emulateFocus = enabled => cli('dev:cdp', 'method=Emulation.setFocusEmulationEnabled', 'params=' + JSON.stringify({ enabled }))
emulateFocus(true)
const evaluate = (fn, ...args) => {
  const result = cli('eval', 'code=(async()=>JSON.stringify(await (' + fn.toString() + ')(...' + JSON.stringify(args) + ')))()')
  if (!result.startsWith('=> ')) throw new Error(result)
  return JSON.parse(result.slice(3))
}
process.once('exit', () => {
  try {
    evaluate(async scope => {
      const folder = app.vault.getFolderByPath(scope)
      if (!folder) return false
      if (folder.path !== scope || !/^qa-[a-z0-9]+$/.test(scope)) throw Error('测试目录不匹配')
      await app.vault.trash(folder, false)
      return true
    }, scope)
  } finally { emulateFocus(false) }
})
evaluate(async () => {
  await new Promise(done => window.requestAnimationFrame(() => window.requestAnimationFrame(done)))
  return true
})
cli('dev:errors', 'clear')
const until = async (label, fn, ...args) => {
  for (let i = 0; i < 60; i++) {
    const result = evaluate(fn, ...args)
    if (result) return result
    await wait(100)
  }
  throw new Error(label)
}
const setMode = (file, mode, source = false) => evaluate(async (file, mode, source) => {
  const leaf = app.workspace.getLeaf(false)
  await leaf.openFile(app.vault.getFileByPath(file))
  await leaf.setViewState({ type: 'markdown', state: { file, mode, source }, active: true })
  return leaf.view.getViewType()
}, file, mode, source)
const readerReady = async path => until('阅读视图未绘制完成', path => {
  const view = app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.file?.path === path)?.view
  if (!view || view.getMode() !== 'preview') return false
  const r = view.previewMode.renderer
  r.onRender()
  return r.lastText === r.text && r.sections.length > 2 && r.sections.every(section => section.rendered)
}, path)
const study = scope + '/Study.qmd', target = scope + '/Target.md', other = scope + '/Other.qmd'
const diagram = readFileSync(new URL('./fixtures/diagram.svg', import.meta.url), 'utf8')
const original = readFileSync(new URL('./fixtures/Study.qmd', import.meta.url), 'utf8').replace(/\r\n/g, '\n') +
  '\n[其他章节](Other.qmd#sec-other)，见 @sec-other。\n\n' +
  '::: {.panel-tabset}\n## 摘要\nA pane\n## 数据\nB pane\n:::\n\n' +
  ':::: {.columns}\n::: {.column width="45%"}\n左栏\n:::\n::: {.column width="50%"}\n右栏\n:::\n::::\n\n' +
  '| n |\n|---|\n| 2 |\n\n: 样本量 {#tbl-n}\n\n[术语]{.underline} H~2~O\n\n' +
  '::: {.callout-tip}\n- [ ] 编辑这个任务\n:::\n\n```{query}\npath:should-stay-code\n```\n'
const textToken = 'unique' + scope.slice(3)
const otherId = 'sec-other-' + scope
const content = original.replace('QuartoNeedle', textToken).replace('[[Target]]', '[[./Target]]').replaceAll('sec-other', otherId)
assert.equal(evaluate(async (scope, content, otherId, diagram) => {
  await app.vault.createFolder(scope)
  await app.vault.create(scope + '/Target.md', '[[./Study]]\n\n[普通笔记]{.underline}\n\n![[./Other.qmd]]')
  await app.vault.create(scope + '/Other.qmd', '# 开始\n\n正文\n\n## 另一节 {#' + otherId + '}\n\n另一段')
  await app.vault.create(scope + '/Analysis.Rmd', '# 分析')
  await app.vault.create(scope + '/Legacy.rmarkdown', '# 旧稿')
  await app.vault.create(scope + '/diagram.svg', diagram)
  await app.vault.create(scope + '/Study.qmd', content)
  return true
}, scope, content, otherId, diagram), true)
evaluate(async study => {
  const leaf = app.workspace.getLeavesOfType('file-explorer')[0]
  await app.workspace.revealLeaf(leaf)
  await leaf.view.revealInFolder(app.vault.getFileByPath(study))
  return true
}, study)
const fileTags = await until('文件列表未显示测试文件', scope => {
  const names = ['Study.qmd', 'Analysis.Rmd', 'Legacy.rmarkdown', 'Target.md', 'diagram.svg']
  const rows = names.map(name => document.querySelector('.nav-files-container .nav-file-title[data-path="' + scope + '/' + name + '"]'))
  if (!rows.every(row => row?.getBoundingClientRect().height)) return false
  return rows.map(row => {
    const tag = row.querySelector('.nav-file-tag')
    if (!tag?.checkVisibility()) return []
    const label = getComputedStyle(tag, '::after')
    return [tag.checkVisibility({ visibilityProperty: true }) && tag.textContent,
      label.content === '"Quarto"' && label.visibility === 'visible' && 'Quarto'].filter(Boolean)
  })
}, scope)
assert.deepEqual(fileTags.slice(0, 3), [['Quarto'], ['Quarto'], ['Quarto']])
assert.ok(fileTags.slice(3).every(tags => !tags.includes('Quarto')))
await until('原生双向链接索引未就绪', (study, target) =>
  app.metadataCache.resolvedLinks[study]?.[target] === 1 && app.metadataCache.resolvedLinks[target]?.[study] === 1, study, target)
assert.deepEqual(JSON.parse(cli('search', 'query=' + textToken, 'path=' + scope, 'format=json')), [study])
assert.equal(JSON.parse(cli('search:context', 'query=' + textToken, 'path=' + scope, 'format=json'))[0].matches[0].line, 7)
assert.deepEqual(JSON.parse(cli('outline', 'path=' + study, 'format=json'))[0], { level: 1, heading: '方法', line: 5 })
assert.equal(evaluate(study => app.vault.getFileByPath(study).extension, study), 'qmd')
setMode(study, 'source')
await until('实时预览没有代码颜色或图片标题', () => {
  const el = app.workspace.activeLeaf.view.contentEl
  return !!el.querySelector('.qmd-token.number') && el.querySelectorAll('.qmd-editor-caption').length === 1 && !!el.querySelector('.math:not(.math-block) mjx-math')
})
assert.equal(evaluate(() => {
  const view = app.workspace.activeLeaf.view
  view.editor.setCursor({ line: 4, ch: 3 })
  return view.contentEl.querySelector('.cm-active.cm-line')?.textContent.includes('{#sec-methods}') ??
    view.contentEl.querySelector('.cm-content').textContent.includes('{#sec-methods}')
}), true)
setMode(study, 'source', true)
assert.equal(evaluate(() => !app.workspace.activeLeaf.view.contentEl.querySelector('.cm-content .qmd-reference')), true)
const highlightFile = scope + '/Highlight.qmd'
const highlightText = [
  '## 方法 {#sec-methods}', '参见 @sec-methods 和 [@smith2020]。', '',
  '::: {.callout-tip collapse="true"}', '按 {{< kbd Ctrl+S >}} 保存。', ':::', '',
  '```{r}', '#| label: fig-result', '#| echo: false', 'mean(c(1, 2)) # <1>', '```', '',
  '$$', '\\mathcal{V}(X,Y)=0 \\quad\\Longleftrightarrow\\quad X\\perp Y', '$$ {#eq-result}'
].join('\n')
evaluate(async (file, text) => { await app.vault.create(file, text); return true }, highlightFile, highlightText)
setMode(highlightFile, 'source')
evaluate(() => { app.workspace.activeLeaf.view.editor.setCursor({ line: 0, ch: 6 }); return true })
await until('实时预览没有在编辑标题时显示标签颜色，或丢失了未编辑行的引用和快捷键', () => {
  const el = app.workspace.activeLeaf.view.contentEl
  const id = el.querySelector('.qmd-syntax-id')
  const ref = el.querySelector('a.qmd-reference')
  return id?.textContent === '#sec-methods' && getComputedStyle(id).color !== getComputedStyle(id.parentElement).color &&
    ref?.textContent === '@sec-methods' && getComputedStyle(ref).color === getComputedStyle(id).color &&
    el.querySelector('.qmd-syntax-citation')?.textContent === '@smith2020' && el.querySelector('.qmd-kbd')?.textContent === 'Ctrl+S'
})
evaluate(() => { app.workspace.activeLeaf.view.editor.setCursor({ line: 1, ch: 6 }); return true })
await until('光标移动后交叉引用没有切换为可编辑的着色原文', () => {
  const el = app.workspace.activeLeaf.view.contentEl
  return el.querySelector('.qmd-syntax-reference')?.textContent === '@sec-methods' &&
    !Array.from(el.querySelectorAll('.qmd-syntax-id')).some(id => id.textContent === '#sec-methods')
})
setMode(highlightFile, 'source', true)
await until('源码模式的标签、引文、结构标记或代码单元高亮缺失', () => {
  const el = app.workspace.activeLeaf.view.contentEl.querySelector('.cm-editor.qmd-editor')
  if (!el) return false
  const has = (cls, value) => Array.from(el.querySelectorAll('.qmd-syntax-' + cls)).some(x => x.textContent === value)
  const ref = el.querySelector('.qmd-syntax-reference'), cite = el.querySelector('.qmd-syntax-citation')
  const guide = el.querySelector('.qmd-source-block'), equation = el.querySelector('.HyperMD-math')
  const annotation = el.querySelector('.qmd-syntax-annotation')
  return ref && cite && getComputedStyle(ref).color !== getComputedStyle(cite).color &&
    getComputedStyle(ref).borderBottomStyle === 'dotted' && parseFloat(getComputedStyle(ref).borderBottomWidth) > 0 &&
    guide && parseFloat(getComputedStyle(guide).borderInlineStartWidth) > 0 &&
    equation && getComputedStyle(equation).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
    annotation?.textContent === '<1>' && getComputedStyle(annotation).outlineStyle === 'solid' &&
    has('id', '#sec-methods') && has('id', '#eq-result') && has('class', '.callout-tip') && has('property', 'collapse') &&
    has('shortcode', 'kbd') && has('engine', 'r') && has('property', 'label') && has('id', 'fig-result') && has('value', 'false') &&
    !!el.querySelector('.qmd-token.number') && !el.querySelector('a.qmd-reference')
})
evaluate(() => {
  const editor = app.workspace.activeLeaf.view.editor
  editor.replaceRange('\n  .unnumbered', { line: 0, ch: editor.getLine(0).lastIndexOf('}') })
  return true
})
await until('换行后的标题属性没有重新着色', () =>
  Array.from(app.workspace.activeLeaf.view.contentEl.querySelectorAll('.qmd-syntax-class')).some(el => el.textContent === '.unnumbered'))
evaluate(original => { app.workspace.activeLeaf.view.editor.setValue(original); return true }, highlightText)
assert.equal(evaluate(async () => {
  const view = app.workspace.activeLeaf.view
  await view.save()
  return app.vault.read(view.file)
}), highlightText)
setMode(target, 'source', true)
assert.equal(evaluate(() => !!app.workspace.activeLeaf.view.contentEl.querySelector('.qmd-editor, [class*="qmd-syntax-"]')), false)
setMode(study, 'preview')
await readerReady(study)
assert.deepEqual(evaluate(async () => {
  const view = app.workspace.activeLeaf.view, sections = view.previewMode.renderer.sections
  const all = selector => sections.flatMap(s => Array.from(s.el.querySelectorAll(selector)))
  const callout = all('.qmd-block-callout-note')[0]
  callout.querySelector('.callout-title').click()
  for (let i = 0; i < 30 && callout.classList.contains('is-collapsed'); i++) await new Promise(r => setTimeout(r, 20))
  const tabs = all('.qmd-tabs button')
  tabs[1].click()
  return [callout.classList.contains('is-collapsed'), all('figure figcaption')[0].textContent.trim(),
    all('figure')[0].style.width, all('.math-block mjx-math')[0].getAttribute('data-latex').trim(),
    all('code[data-language=r] .token.number').length, all('code[data-language=query]')[0].textContent.trim(),
    tabs[1].getAttribute('aria-selected'), all('.qmd-block-column').length, all('.qmd-table-caption')[0].textContent,
    all('strong').length > 0, all('em').length > 0, all('mark').length > 0, all('.qmd-underline')[0].textContent, all('sub')[0].textContent]
}), [false, '样本分布', '40%', 'y = x^2', 2, 'path:should-stay-code', 'true', 2, '样本量', true, true, true, '术语', '2'])
assert.equal(evaluate(async () => {
  const view = app.workspace.activeLeaf.view
  await view.save()
  return app.vault.read(view.file)
}), content)
evaluate(async (study, content) => {
  await app.vault.modify(app.vault.getFileByPath(study), content.replace('width=40%', 'width=57%'))
  return true
}, study, content)
await until('外部修改图片宽度后阅读视图未刷新', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  r.onRender()
  return r.sizerEl.querySelector('figure')?.style.width === '57%'
})
evaluate(async (study, content) => { await app.vault.modify(app.vault.getFileByPath(study), content); return true }, study, content)
await until('图片未按原稿恢复', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  r.onRender()
  return r.sizerEl.querySelector('figure')?.style.width === '40%'
})
evaluate(otherId => {
  const sections = app.workspace.activeLeaf.view.previewMode.renderer.sections
  sections.flatMap(s => Array.from(s.el.querySelectorAll('a[data-qmd-ref="' + otherId + '"]')))[0].click()
  return true
}, otherId)
await until('跨文档引用未跳转', path => app.workspace.getActiveFile()?.path === path, other)
setMode(study, 'source')
evaluate(async (study, otherId) => { await app.workspace.openLinkText('./Other.qmd#' + otherId, study, false); return true }, study, otherId)
assert.equal(evaluate(() => app.workspace.activeLeaf.view.editor.getCursor().line), 4)
setMode(study, 'source')
evaluate(async () => { await app.workspace.revealLeaf(app.workspace.getLeavesOfType('outline')[0]); return true })
await until('原生大纲缺少章节', () => {
  const outline = app.workspace.getLeavesOfType('outline')[0]?.view
  return outline?.getHeadings?.().some(h => h.heading === '方法') ?? false
})
cli('search:open', 'query=' + textToken)
await until('原生搜索没有正文摘要', (study, token) => {
  const view = app.workspace.getLeavesOfType('search')[0].view
  return view.dom.resultDomLookup.has(app.vault.getFileByPath(study)) && view.containerEl.textContent.includes(token)
}, study, textToken)
setMode(target, 'preview')
await readerReady(target)
await until('QMD 嵌入没有渲染为 Markdown', () => {
  const p = app.workspace.activeLeaf.view.previewMode, r = p.renderer
  r.onRender()
  for (const child of p._children) child.previewMode?.renderer.onRender()
  return r.sections.some(s => s.el.querySelector('.markdown-embed')?.textContent.includes('另一段'))
})
assert.equal(evaluate(() => {
  const view = app.workspace.activeLeaf.view
  return view.previewMode.renderer.sections.some(s => s.el.textContent.includes('[普通笔记]{.underline}')) &&
    !view.contentEl.querySelector('.qmd-underline')
}), true)
evaluate(async () => { await app.workspace.revealLeaf(app.workspace.getLeavesOfType('backlink')[0]); return true })
await until('原生反向链接侧栏没有 QMD 上下文', (target, study) => {
  const b = app.workspace.getLeavesOfType('backlink')[0]?.view.backlink
  if (!b) return false
  if (b.backlinkCollapsed) b.setBacklinkCollapsed(false)
  if (b.file?.path !== target) return false
  return b.backlinkDom.resultDomLookup.has(app.vault.getFileByPath(study))
}, target, study)
setMode(study, 'preview')
await readerReady(study)
evaluate(() => {
  const view = app.workspace.activeLeaf.view
  const r = view.previewMode.renderer
  const s = r.sections.find(s => s.el.querySelector('.task-list-item-checkbox'))
  r.previewEl.scrollTop = r.getSectionTop(s)
  r.onRender()
  s.el.querySelector('.task-list-item-checkbox').click()
  return true
})
await until('阅读视图的任务写回改变了其他源码', async (study, expected) => (await app.vault.read(app.vault.getFileByPath(study))) === expected,
  study, content.replace('- [ ] 编辑这个任务', '- [x] 编辑这个任务'))
setMode(study, 'source')
const temporary = scope + '/Transient.qmd'
await evaluate(async path => {
  const file = await app.vault.create(path, '# 过渡 {#sec-old}')
  await app.vault.modify(file, '# 临时 {#sec-middle}')
  await app.vault.modify(file, '可编辑正文。\n\n见 @sec-new。\n\n# 最终 {#sec-new}\n\n[[./Study.qmd]]')
  return true
}, temporary)
await until('快速保存后索引未指向最后一次修改', path => app.metadataCache.getCache(path)?.headings?.[0]?.heading === '最终', temporary)
setMode(temporary, 'source')
const editorLink = '.cm-content a.qmd-reference[href="#sec-new"]'
await until('实时预览缺少本文引用', selector => !!app.workspace.activeLeaf.view.contentEl.querySelector(selector), editorLink)
assert.equal(evaluate(selector => {
  const view = app.workspace.activeLeaf.view
  const link = view.contentEl.querySelector(selector)
  view.editor.setCursor({ line: 0, ch: 2 })
  view.editor.replaceRange('\n', { line: 3, ch: 0 })
  if (view.contentEl.querySelector(selector) !== link) return false
  link.click()
  return true
}, editorLink), true, '移动光标或编辑其他行时替换了原有引用链接')
await until('引用未跳到移位后的标题', () => app.workspace.activeLeaf.view.editor.getCursor().line === 5)
setMode(study, 'source')
await evaluate(async path => { await app.vault.trash(app.vault.getFileByPath(path), false); return true }, temporary)
await until('文件移走后仍有索引', path => !app.metadataCache.getCache(path) && !app.metadataCache.resolvedLinks[path], temporary)
evaluate(async (scope, target) => {
  const file = app.vault.getFileByPath(target)
  await app.fileManager.renameFile(file, scope + '/Renamed.md')
  return true
}, scope, target)
await until('重命名后原生链接没有同步', async study => /\[\[[^\]]*Renamed/.test(await app.vault.read(app.vault.getFileByPath(study))), study)
const book = scope + '/book', authoring = book + '/part/Authoring.qmd'
const authoringSource = readFileSync(new URL('./fixtures/Authoring.qmd', import.meta.url), 'utf8').replace(/\r\n/g, '\n') +
  '\n{{< var lab.name >}} {{< meta department >}} {{< include "../../Other.qmd" >}}\n\n' +
  '::: {.panel-tabset group="engine"}\n## R\nOne\n## Julia\nTwo\n:::\n\n' +
  '::: {.panel-tabset group="engine"}\n## Julia\nThree\n## R\nFour\n:::\n\n' +
  '```{dot}\n//| file: ../flow.dot\n//| fig-alt: 外部节点图\n```\n\n' +
  '```{#lst-script .python filename="fit.py" code-fold="true" code-summary="展开代码" code-line-numbers="true" lst-cap="拟合示例"}\nx = 1\n```\n\n' +
  '{{< include ../piece.qmd >}}\n\n| 组 | 频数 |\n|---|---|\n| A | 10 |\n\n: 样本 {#tbl-sizes tbl-colwidths="[35,65]"}\n'
evaluate(async (book, authoring, source, diagram) => {
  await app.vault.createFolder(book + '/part')
  await app.vault.create(book + '/_quarto.yml', 'project:\n  type: default\nbibliography: refs.bib\ndepartment: Lab')
  await app.vault.create(book + '/_variables.yml', 'lab:\n  name: 实验室')
  await app.vault.create(book + '/part/_metadata.yml', 'department: 统计')
  await app.vault.create(book + '/refs.bib', '@comment{ignored}@book(other, title={Other}) @article{sample:2026,\n title={Sample}\n}')
  await app.vault.create(book + '/flow.dot', 'digraph { External -> Local }')
  await app.vault.create(book + '/piece.qmd', '独立文件中的**方法说明**。')
  await app.vault.create(book + '/part/diagram.svg', diagram)
  await app.vault.create(authoring, source)
  return true
}, book, authoring, authoringSource, diagram)
setMode(authoring, 'preview')
await readerReady(authoring)
await until('阅读视图未显示 Quarto 图形、项目变量或列表表格', () => {
  const renderer = app.workspace.activeLeaf.view.previewMode.renderer
  const sections = renderer.sections
  const embed = sections.find(section => section.el.querySelector('.markdown-embed'))
  if (embed && !embed.el.querySelector('.markdown-embed strong')) {
    renderer.previewEl.scrollTop = renderer.getSectionTop(embed)
    renderer.onRender()
  }
  return sections.some(s => s.el.querySelector('[data-qmd-id="fig-flow"] .mermaid svg')) &&
    sections.some(s => s.el.querySelector('[data-qmd-id="tbl-results"] table')) &&
    sections.some(s => s.el.textContent.includes('实验室 统计')) &&
    sections.some(s => s.el.querySelector('.markdown-embed strong')?.textContent === '方法说明')
})
await until('列表表题未显示在表格下方', () => {
  const renderer = app.workspace.activeLeaf.view.previewMode.renderer
  const section = renderer.sections.find(s => s.el.querySelector('[data-qmd-id="tbl-results"] table'))
  if (!section) return false
  renderer.previewEl.scrollTop = renderer.getSectionTop(section)
  renderer.onRender()
  const table = section.el.querySelector('[data-qmd-id="tbl-results"] table')
  if (!table?.caption) return false
  const caption = table.caption.getBoundingClientRect(), body = table.tBodies[0].getBoundingClientRect()
  return caption.height > 0 && body.height > 0 && caption.top >= body.bottom - 1
})
assert.deepEqual(evaluate(() => {
  const sections = app.workspace.activeLeaf.view.previewMode.renderer.sections
  const all = selector => sections.flatMap(s => Array.from(s.el.querySelectorAll(selector)))
  const table = all('[data-qmd-id="tbl-results"] table')[0]
  const tabs = all('.qmd-tabs')
  tabs[0].querySelectorAll('button')[1].click()
  return {
    ref: all('[data-qmd-ref="fig-flow"]')[0].textContent,
    diagrams: all('.qmd-diagram img').map(i => i.src.startsWith('data:image/svg+xml') && i.complete),
    titles: all('.qmd-cell figcaption').map(c => c.textContent.trim()),
    table: [table.caption.textContent, table.tHead.rows[0].cells[0].querySelector('strong')?.textContent,
      table.tBodies[0].rows[1].cells[0].colSpan, table.rows[1].cells[1].style.textAlign, table.querySelector('col').style.width],
    rows: all('.qmd-layout-row').map(r => [r.children.length, r.style.gridTemplateColumns.match(/[\d.]+fr/g), r.lastElementChild.style.gridColumn]),
    caption: all('.qmd-float-caption')[0].textContent,
    localImage: all('[data-qmd-id="fig-first"] img')[0].src.includes('/book/part/diagram.svg'),
    linkedImage: all('[data-qmd-id="fig-total"] a.internal-link')[0]?.getAttribute('data-href'),
    keyboard: all('kbd.qmd-kbd')[0].textContent,
    condition: sections.some(s => s.el.textContent.includes('打印版说明')),
    tabs: tabs.map(t => t.querySelector('[aria-selected="true"]').textContent),
    listing: [all('.qmd-filename')[0].textContent, all('.qmd-cell details')[0].open, all('.qmd-cell summary')[0].textContent],
    lineNumber: all('[data-qmd-id="lst-script"] .qmd-line-number')[0].dataset.line,
    widths: all('colgroup').at(-1).firstElementChild.style.width,
    icon: all('.qmd-block-callout-tip')[0].classList.contains('qmd-no-icon')
  }
}), {
  ref: '@Fig-flow', diagrams: [true, true], titles: ['数据处理流程', '节点关系', '拟合示例'],
  table: ['样本数量', '组别', 2, 'right', '60%'],
  rows: [[2, ['2fr', '1fr', '1fr'], '3'], [1, ['1fr'], '1']],
  caption: '分组对照。', localImage: true, linkedImage: 'diagram.svg', keyboard: 'Ctrl+S', condition: false, tabs: ['Julia', 'Julia'],
  listing: ['fit.py', false, '展开代码'], lineNumber: '1', widths: '35%', icon: true
})
assert.deepEqual(evaluate(() => {
  const sections = app.workspace.activeLeaf.view.previewMode.renderer.sections
  sections.flatMap(s => Array.from(s.el.querySelectorAll('[data-qmd-id="fig-first"] .qmd-zoom')))[0].click()
  const image = document.querySelector('.modal .qmd-lightbox-image')
  const first = image.alt
  const modal = image.closest('.modal')
  modal.querySelector('.qmd-lightbox-controls button:last-child').click()
  const second = image.alt
  return [first, second]
}), ['第一组', '第二组'])
cli('dev:cdp', 'method=Input.dispatchKeyEvent', 'params=' + JSON.stringify({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }))
cli('dev:cdp', 'method=Input.dispatchKeyEvent', 'params=' + JSON.stringify({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }))
evaluate(async (path, source) => {
  await app.vault.modify(app.vault.getFileByPath(path), source.replace('callout-icon: false', 'callout-icon: true').replace('filename="fit.py"', 'filename="model.py"'))
  return true
}, authoring, authoringSource)
await until('已打开的页面未更新 YAML 设置和清单属性', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  r.onRender()
  return r.sections.some(s => s.el.querySelector('.qmd-filename')?.textContent === 'model.py') &&
    r.sections.some(s => s.el.querySelector('.qmd-block-callout-tip:not(.qmd-no-icon)'))
})
evaluate(async (path, source) => { await app.vault.modify(app.vault.getFileByPath(path), source); return true }, authoring, authoringSource)
evaluate(async book => { await app.vault.modify(app.vault.getFileByPath(book + '/flow.dot'), 'digraph { Modified -> Output }'); return true }, book)
await until('外部 DOT 文件修改后图形未刷新', () => app.workspace.activeLeaf.view.previewMode.renderer.sections.some(
  s => Array.from(s.el.querySelectorAll('.qmd-diagram img')).some(img => decodeURIComponent(img.src).includes('Modified'))))
evaluate(async book => { await app.vault.modify(app.vault.getFileByPath(book + '/_variables.yml'), 'lab:\n  name: 数据实验室'); return true }, book)
await until('变量文件修改后正文未刷新', () =>
  app.workspace.activeLeaf.view.previewMode.renderer.sections.some(s => s.el.textContent.includes('数据实验室 统计')))
evaluate(() => {
  app.workspace.activeLeaf.view.previewMode.renderer.sections.flatMap(s => Array.from(s.el.querySelectorAll('a.qmd-resource')))[0].click()
  return true
})
await until('include 没有打开相对路径指向的文件', path => app.workspace.getActiveFile()?.path === path, other)
setMode(authoring, 'source')
evaluate(() => {
  const view = app.workspace.activeLeaf.view
  const line = view.editor.lastLine()
  view.editor.focus()
  view.editor.setCursor({ line, ch: 0 })
  return true
})
cli('dev:cdp', 'method=Input.insertText', 'params=' + JSON.stringify({ text: '[-@sample:' }))
await until('引文补全没有显示项目书目中的键', () =>
  Array.from(document.querySelectorAll('.suggestion-item')).some(el => el.textContent.includes('@sample:2026') && el.textContent.includes('/book/refs.bib')))
assert.equal(evaluate(async original => {
  const view = app.workspace.activeLeaf.view
  const option = Array.from(document.querySelectorAll('.suggestion-item')).find(el => el.textContent.includes('@sample:2026'))
  option.click()
  const inserted = view.editor.getLine(view.editor.lastLine())
  view.editor.setValue(original)
  await view.save()
  return inserted === '[-@sample:2026' && await app.vault.read(view.file) === original
}, authoringSource), true)
const formatFile = scope + '/Format.qmd'
const messyHeading = '## 方法    {#sec-a}', tidyHeading = '## 方法 {#sec-a}'
const cell = ['```{python}', '#| echo: false', 'x   =  "a   b"', '', '```'].join('\n')
const formatSource = [messyHeading, '', cell, '', '[[Target|别名]]', ''].join('\n')
evaluate(async (path, text) => { await app.vault.create(path, text); return true }, formatFile, formatSource)
setMode(formatFile, 'source', true)
assert.deepEqual(evaluate(() => {
  app.setting.open()
  try {
    const tab = app.setting.pluginTabs.find(tab => tab.id === 'quarto-adapter')
    return tab.settingItems.filter(item =>
      app.setting.searchIndex.search(item.name).some(group => group.tab === tab &&
        group.results.some(result => result.entry.definition.control?.key === item.control.key))
    ).map(item => item.control.key).sort()
  } finally { app.setting.close() }
}), ['onSave', 'onType'])
const toggles = (values = []) => evaluate(async values => {
  app.setting.open()
  app.setting.openTabById('quarto-adapter')
  const tab = app.setting.pluginTabs.find(tab => tab.id === 'quarto-adapter')
  const controls = [...tab.containerEl.querySelectorAll('.checkbox-container')]
  if (controls.length !== 2) throw Error('格式化设置缺失')
  const previous = controls.map(control => control.classList.contains('is-enabled'))
  for (const [i, value] of values.entries()) if (value !== previous[i]) controls[i].click()
  app.setting.close()
  return previous
}, values)
const originalToggles = toggles([false, false])
try {
  cli('command', 'id=quarto-adapter:format-qmd')
  await until('手动格式化未生效或更改了代码', expected => app.workspace.activeLeaf.view.editor.getValue() === expected,
    formatSource.replace(messyHeading, tidyHeading))
  assert.equal(evaluate(() => { const e = app.workspace.activeLeaf.view.editor; e.undo(); return e.getValue() }), formatSource)
  assert.equal(evaluate(async original => {
    const e = app.workspace.activeLeaf.view.editor
    app.commands.executeCommandById('quarto-adapter:format-qmd')
    e.replaceRange('继续输入', { line: e.lastLine(), ch: 0 })
    await new Promise(done => setTimeout(done, 150))
    return e.getValue() === original + '继续输入'
  }, formatSource), true)
  toggles([true, false])
  assert.equal(evaluate(async () => {
    const v = app.workspace.activeLeaf.view
    v.editor.replaceRange('正文', { line: v.editor.lastLine(), ch: 0 })
    await v.save()
    return (await app.vault.read(v.file)).split('\n')[0]
  }), tidyHeading)
  assert.equal(evaluate(async () => {
    const v = app.workspace.activeLeaf.view
    v.editor.undo()
    await v.save()
    return (await app.vault.read(v.file)).split('\n')[0]
  }), messyHeading)
  evaluate(() => {
    const e = app.workspace.activeLeaf.view.editor
    e.replaceRange('继续写', { line: e.lastLine(), ch: 0 })
    return true
  })
  await until('Obsidian 自动保存时没有格式化', async heading => {
    const v = app.workspace.activeLeaf.view
    return (await app.vault.read(v.file)).startsWith(heading + '\n') && v.editor.getLine(0) === heading
  }, tidyHeading)
  const whileSaving = formatSource + '第一版'
  assert.deepEqual(evaluate(async source => {
    const view = app.workspace.activeLeaf.view, file = view.file
    const post = Worker.prototype.postMessage
    let release, saving, persisted
    try {
      Worker.prototype.postMessage = function(message, ...options) {
        if (message?.scope === 'document' && message.source === source && !release) {
          release = () => post.call(this, message, ...options)
        } else post.call(this, message, ...options)
      }
      view.editor.setValue(source)
      saving = view.save()
      for (let i = 0; !release && i < 100; i++) await new Promise(done => setTimeout(done, 10))
      if (!release) throw Error('未收到格式化请求')
      persisted = await app.vault.adapter.read(file.path)
      view.editor.replaceRange('继续输入', view.editor.offsetToPos(source.length))
    } finally {
      Worker.prototype.postMessage = post
      release?.()
    }
    await saving
    return [persisted, view.editor.getValue(), await app.vault.adapter.read(file.path)]
  }, whileSaving), [whileSaving, whileSaving + '继续输入', whileSaving + '继续输入'])
  assert.equal(evaluate(async (target, source, heading) => {
    const leaf = app.workspace.activeLeaf, view = leaf.view, file = view.file
    const other = app.vault.getFileByPath(target), previous = await app.vault.read(other)
    view.editor.setValue(source + '切换前的正文')
    const saving = view.save()
    await leaf.openFile(other)
    await saving
    return (await app.vault.read(file)).startsWith(heading + '\n') &&
      (await app.vault.read(file)).endsWith('切换前的正文\n') && await app.vault.read(other) === previous
  }, study, formatSource, tidyHeading), true)
  setMode(formatFile, 'source', true)
  toggles([false, true])
  const unfinished = '::::   {.callout-note   collapse="true"}'
  evaluate((heading, block) => {
    const e = app.workspace.activeLeaf.view.editor
    e.setValue(heading + '\n\n' + block)
    e.setCursor({ line: 2, ch: block.length })
    e.focus()
    return true
  }, messyHeading, unfinished)
  for (const type of ['keyDown', 'keyUp']) cli('dev:cdp', 'method=Input.dispatchKeyEvent',
    'params=' + JSON.stringify({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) }))
  await until('回车后没有局部格式化刚写完的围栏', (heading, block) => {
    const e = app.workspace.activeLeaf.view.editor
    return e.getLine(0) === heading && e.getLine(2) === block && e.getCursor().line === 3
  }, messyHeading, ':::: {.callout-note collapse="true"}')
  evaluate(heading => {
    const e = app.workspace.activeLeaf.view.editor
    e.setValue([heading, '', '::::   {.callout-note}', '正文', '::::'].join('\n'))
    e.setCursor({ line: 4, ch: 4 })
    e.focus()
    return true
  }, messyHeading)
  for (const type of ['keyDown', 'keyUp']) cli('dev:cdp', 'method=Input.dispatchKeyEvent',
    'params=' + JSON.stringify({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) }))
  await until('闭合围栏后没有只整理当前块', heading => {
    const e = app.workspace.activeLeaf.view.editor
    return e.getValue() === [heading, '', '::: {.callout-note}', '正文', ':::', ''].join('\n') && e.getCursor().line === 5
  }, messyHeading)
  evaluate(() => {
    const e = app.workspace.activeLeaf.view.editor
    e.setValue('## 标题    {#sec-x')
    e.setCursor({ line: 0, ch: e.getLine(0).length })
    e.focus()
    return true
  })
  cli('dev:cdp', 'method=Input.insertText', 'params=' + JSON.stringify({ text: '}' }))
  await until('输入右花括号后没有格式化标题', () => app.workspace.activeLeaf.view.editor.getValue() === '## 标题 {#sec-x}')
  evaluate(() => {
    const e = app.workspace.activeLeaf.view.editor
    e.setValue('## 输入法    {#sec-ime')
    e.setCursor({ line: 0, ch: e.getLine(0).length })
    e.focus()
    return true
  })
  cli('dev:cdp', 'method=Input.imeSetComposition', 'params=' + JSON.stringify({ text: '}', selectionStart: 1, selectionEnd: 1 }))
  assert.equal(evaluate(async () => {
    await new Promise(done => setTimeout(done, 150))
    const e = app.workspace.activeLeaf.view.editor
    return e.cm.composing && e.getValue() === '## 输入法    {#sec-ime}'
  }), true)
  cli('dev:cdp', 'method=Input.insertText', 'params=' + JSON.stringify({ text: '}' }))
  await until('输入法提交右花括号后没有整理标题', () =>
    app.workspace.activeLeaf.view.editor.getValue() === '## 输入法 {#sec-ime}')
} finally {
  toggles(originalToggles)
}
const large = scope + '/Large.qmd'
const perf = evaluate(async large => {
  const source = Array.from({ length: 1500 }, (_, i) => '## 节 ' + i + ' {#sec-item-' + i + '}\n\n正文 **文字**，参见 @sec-item-0 和 $x$。\n').join('\n')
  const start = performance.now()
  const file = await app.vault.create(large, source)
  while (app.metadataCache.getFileCache(file)?.headings?.length !== 1500) {
    if (performance.now() - start > 15000) throw Error('索引超时')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return { lines: source.split('\n').length, bytes: new TextEncoder().encode(source).byteLength, indexMs: Math.round(performance.now() - start) }
}, large)
setMode(large, 'preview')
await until('长文没有通过后台解析器完成分页', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  r.onRender()
  return r.lastText === r.text && r.sections.length >= 3000 &&
    r.sections.some(s => s.start.line === 5996 && s.html.includes('data-qmd-attrs')) &&
    !!r.sizerEl.querySelector('[data-qmd-id="sec-item-0"]')
})
setMode(large, 'source')
perf.editMs = evaluate(() => {
  const editor = app.workspace.activeLeaf.view.editor
  const end = editor.lastLine(), start = performance.now()
  editor.replaceRange('末尾新增', { line: end, ch: 0 })
  return Math.round((performance.now() - start) * 10) / 10
})
const firstSectionLink = '.cm-content a.qmd-reference[href="#sec-item-0"]'
await until('长文编辑器尚未显示引用', selector => !!app.workspace.activeLeaf.view.contentEl.querySelector(selector), firstSectionLink)
evaluate(selector => {
  const view = app.workspace.activeLeaf.view
  view.editor.replaceRange('\n', { line: 0, ch: 0 })
  view.contentEl.querySelector(selector).click()
  return true
}, firstSectionLink)
await until('长文编辑后立即点击引用未跳到新行', () => app.workspace.activeLeaf.view.editor.getCursor().line === 1)
setMode(study, 'source')
cli('plugin:reload', 'id=quarto-adapter')
await until('重载后索引未恢复', study => app.metadataCache.getCache(study)?.headings?.[0]?.heading === '方法', study)
assert.equal(evaluate((study, scope) => app.metadataCache.getBacklinksForFile(app.vault.getFileByPath(scope + '/Renamed.md')).get(study)?.length ?? 0, study, scope), 1)
assert.equal(cli('dev:errors'), 'No errors captured.')
console.log('已验证三种格式化触发方式与撤销、预览与源码高亮、图表与布局、短代码、项目变量、文献补全、源码写回、原生索引、跳转和热重载。', perf)
