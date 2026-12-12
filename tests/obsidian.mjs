import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { openObsidian } from './obsidian-host.mjs'

await using host = await openObsidian(process.argv[2])
const { cli, vault } = host
const scope = 'qa-' + Date.now().toString(36)
assert.equal(resolve(await cli('vault', 'info=path')), vault)
await cli('dev:debug', 'on')
const cdp = (method, params) => cli('dev:cdp', 'method=' + method, 'params=' + JSON.stringify(params))
const emulateFocus = enabled => cdp('Emulation.setFocusEmulationEnabled', { enabled })
const evaluate = async (fn, ...args) => {
  const result = await cli('eval', 'code=(async()=>JSON.stringify(await (' + fn.toString() + ')(...' + JSON.stringify(args) + ')))()')
  if (!result.startsWith('=> ')) throw new Error(result)
  return JSON.parse(result.slice(3))
}
const setOptions = options => evaluate(async options => {
  const tab = app.setting.pluginTabs.find(tab => tab.id === 'quarto-adapter')
  const before = {}
  for (const [key, value] of Object.entries(options)) {
    before[key] = tab.getControlValue(key)
    await tab.setControlValue(key, value)
  }
  return before
}, options)
let initialOptions
await using cleanup = {
  async [Symbol.asyncDispose]() {
    try {
      if (initialOptions) await setOptions(initialOptions)
      await evaluate(async scope => {
        const folder = app.vault.getFolderByPath(scope)
        if (!folder) return true
        if (folder.path !== scope || !/^qa-[a-z0-9]+$/.test(scope)) throw Error('测试目录不匹配')
        await app.vault.trash(folder, false)
        return true
      }, scope)
    } finally { await emulateFocus(false) }
  }
}
await emulateFocus(true)
initialOptions = await setOptions({ numberReferences: true, previewReferences: true, previewCitations: true, foldCode: false, zoomImages: false, suggestLabels: true, crossProjectReferences: false, suggestCitations: true, autoDiagnostics: true })
await cli('dev:errors', 'clear')
const poll = async (label, check) => {
  for (let i = 0; i < 60; i++) {
    const result = await check()
    if (result) return result
    await wait(100)
  }
  throw new Error(label)
}
const until = (label, fn, ...args) => poll(label, () => evaluate(fn, ...args))
const editorFocused = path => until('编辑器未获得输入焦点或光标尚未就绪：' + path, path => {
  const view = app.workspace.activeLeaf.view
  if (view.file?.path !== path || view.getMode() !== 'source' || !view.editor.hasFocus()) return false
  const cm = view.editor.cm, selection = cm.dom.ownerDocument.getSelection()
  return !!selection?.isCollapsed && cm.contentDOM.contains(selection.anchorNode) &&
    cm.posAtDOM(selection.anchorNode, selection.anchorOffset) === cm.state.selection.main.head
}, path)
const setMode = (file, mode, source = false) => until('测试笔记未打开到指定视图：' + file, async (file, mode, source) => {
  const leaf = app.workspace.getLeaf(false)
  await leaf.setViewState({ type: 'markdown', state: { file, mode, source }, active: true })
  const current = leaf.getViewState().state
  if (current?.file !== file || current.mode !== mode || mode === 'source' && !!current.source !== source) return false
  await app.workspace.revealLeaf(leaf)
  app.workspace.setActiveLeaf(leaf, { focus: true })
  return true
}, file, mode, source)
const readerReady = async path => until('阅读视图未绘制完成', path => {
  const view = app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.file?.path === path)?.view
  if (!view || view.getMode() !== 'preview') return false
  const r = view.previewMode.renderer
  r.onRender()
  return r.lastText === r.text && r.sections.length > 2 && r.sections.every(section => section.rendered)
}, path)
const moveMouse = (x, y) => cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
const keyPress = async (key, code, windowsVirtualKeyCode, text) => {
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text })
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode })
}
const hoverElement = (selector, path) => poll('鼠标未命中 ' + selector, async () => {
  const point = await evaluate((selector, path) => {
    const view = app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.file?.path === path)?.view
    const renderer = view?.previewMode.renderer
    if (path && !renderer) return false
    const root = renderer?.previewEl ?? document
    const target = root.querySelector(selector)
    if (!target) {
      const section = renderer?.sections.find(s => s.el.querySelector(selector))
      if (section) root.scrollTop = renderer.getSectionTop(section)
      return false
    }
    if (path) target.scrollIntoView({ behavior: 'instant', block: 'center' })
    const rect = target.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
    return target.contains(document.elementFromPoint(x, y)) && { x, y }
  }, selector, path)
  if (!point) return false
  await moveMouse(point.x, point.y)
  return evaluate((selector, path, point) => {
    const target = document.elementFromPoint(point.x, point.y)?.closest(selector)
    if (!target?.matches(':hover')) return false
    if (!path) return true
    const root = app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.file?.path === path)?.view.previewMode.renderer.previewEl
    return !!root?.contains(target) && { scroll: root.scrollTop }
  }, selector, path, point)
})
const hoverReference = async (path, id) => (await hoverElement('a[data-qmd-ref="' + id + '"]', path)).scroll
const expectDisabledPreview = async (path, id) => {
  await hoverReference(path, id)
  await wait(400)
  assert.deepEqual(await evaluate(id => [
    !!document.querySelector('a[data-qmd-ref="' + CSS.escape(id) + '"]:hover'), !!document.querySelector('.qmd-reference-popover')
  ], id), [true, false], '关闭预览后鼠标应停留在引用上且不显示浮窗')
}
const study = scope + '/Study.qmd', target = scope + '/Target.md', other = scope + '/Other.qmd'
const diagram = readFileSync(new URL('./fixtures/diagram.svg', import.meta.url), 'utf8')
const original = readFileSync(new URL('./fixtures/Study.qmd', import.meta.url), 'utf8').replace(/\r\n/g, '\n') +
  '\n[其他章节](Other.qmd#sec-other)，见 @sec-other。\n\n' +
  '::: {.panel-tabset}\n## 摘要\nA pane\n## 数据\nB pane\n:::\n\n' +
  ':::: {.columns}\n::: {.column width="45%"}\n左栏\n:::\n::: {.column width="50%"}\n右栏\n:::\n::::\n\n' +
  '样本量见 @tbl-n。\n\n| n |\n|---|\n| 2 |\n\n: 样本量 {#tbl-n}\n\n[术语]{.underline} H~2~O\n\n' +
  '::: {.callout-tip}\n- [ ] 编辑这个任务\n:::\n\n```{query}\npath:should-stay-code\n```\n'
const textToken = 'unique' + scope.slice(3)
const otherId = 'sec-other-' + scope
const content = original.replace('QuartoNeedle', textToken).replace('[[Target]]', '[[./Target]]').replaceAll('sec-other', otherId)
assert.equal(await evaluate(async (scope, content, otherId, diagram) => {
  await app.vault.createFolder(scope)
  await app.vault.create(scope + '/Target.md', '[[./Study]]\n\n[普通笔记]{.underline}\n\n![[./Other.qmd]]')
  await app.vault.create(scope + '/Other.qmd', '# 开始\n\n正文\n\n## 另一节 {#' + otherId + '}\n\n另一段')
  await app.vault.create(scope + '/Analysis.Rmd', '# 分析')
  await app.vault.create(scope + '/Legacy.rmarkdown', '# 旧稿')
  await app.vault.create(scope + '/diagram.svg', diagram)
  await app.vault.create(scope + '/Study.qmd', content)
  return true
}, scope, content, otherId, diagram), true)
await evaluate(async study => {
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
assert.deepEqual(JSON.parse(await cli('search', 'query=' + textToken, 'path=' + scope, 'format=json')), [study])
assert.equal(JSON.parse(await cli('search:context', 'query=' + textToken, 'path=' + scope, 'format=json'))[0].matches[0].line, 7)
assert.deepEqual(JSON.parse(await cli('outline', 'path=' + study, 'format=json'))[0], { level: 1, heading: '方法', line: 5 })
assert.equal(await evaluate(study => app.vault.getFileByPath(study).extension, study), 'qmd')
await setMode(study, 'source')
await until('实时预览没有代码颜色或图片标题', path => {
  const leaf = app.workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path)
  if (!leaf) return false
  if (app.workspace.activeLeaf !== leaf) app.workspace.setActiveLeaf(leaf, { focus: true })
  const el = leaf.view.contentEl
  return !!el.querySelector('.qmd-token.number') && el.querySelectorAll('.qmd-editor-caption').length === 1 && !!el.querySelector('.math:not(.math-block) mjx-math')
}, study)
assert.equal(await evaluate(() => {
  const view = app.workspace.activeLeaf.view
  view.editor.setCursor({ line: 4, ch: 3 })
  return view.contentEl.querySelector('.cm-active.cm-line')?.textContent.includes('{#sec-methods}') ??
    view.contentEl.querySelector('.cm-content').textContent.includes('{#sec-methods}')
}), true)
await setMode(study, 'source', true)
assert.equal(await evaluate(() => !app.workspace.activeLeaf.view.contentEl.querySelector('.cm-content .qmd-reference')), true)
const highlightFile = scope + '/Highlight.qmd'
const highlightText = [
  '## 方法 {#sec-methods}', '参见 @sec-methods 和 [@smith2020]。', '',
  '::: {.callout-tip collapse="true"}', '按 {{< kbd Ctrl+S >}} 保存。', ':::', '',
  '```{r}', '#| label: fig-result', '#| echo: false', 'mean(c(1, 2)) # <1>', '```', '',
  '$$', '\\mathcal{V}(X,Y)=0 \\quad\\Longleftrightarrow\\quad X\\perp Y', '$$ {#eq-result}'
].join('\n')
await evaluate(async (file, text) => { await app.vault.create(file, text); return true }, highlightFile, highlightText)
await setMode(highlightFile, 'source')
await evaluate(() => { app.workspace.activeLeaf.view.editor.setCursor({ line: 0, ch: 6 }); return true })
await until('实时预览没有在编辑标题时显示标签颜色，或丢失了未编辑行的引用和快捷键', () => {
  const el = app.workspace.activeLeaf.view.contentEl
  const id = el.querySelector('.qmd-syntax-id')
  const ref = el.querySelector('a.qmd-reference')
  return id?.textContent === '#sec-methods' && getComputedStyle(id).color !== getComputedStyle(id.parentElement).color &&
    ref?.textContent === '@sec-methods' && getComputedStyle(ref).color === getComputedStyle(id).color &&
    el.querySelector('.qmd-syntax-citation')?.textContent === '@smith2020' && el.querySelector('.qmd-kbd')?.textContent === 'Ctrl+S'
})
await evaluate(() => { app.workspace.activeLeaf.view.editor.setCursor({ line: 1, ch: 6 }); return true })
await until('光标移动后交叉引用没有切换为可编辑的着色原文', () => {
  const el = app.workspace.activeLeaf.view.contentEl
  return el.querySelector('.qmd-syntax-reference')?.textContent === '@sec-methods' &&
    !Array.from(el.querySelectorAll('.qmd-syntax-id')).some(id => id.textContent === '#sec-methods')
})
await setMode(highlightFile, 'source', true)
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
await evaluate(() => {
  const editor = app.workspace.activeLeaf.view.editor
  editor.replaceRange('\n  .unnumbered', { line: 0, ch: editor.getLine(0).lastIndexOf('}') })
  return true
})
await until('换行后的标题属性没有重新着色', () =>
  Array.from(app.workspace.activeLeaf.view.contentEl.querySelectorAll('.qmd-syntax-class')).some(el => el.textContent === '.unnumbered'))
await evaluate(original => { app.workspace.activeLeaf.view.editor.setValue(original); return true }, highlightText)
assert.equal(await evaluate(async () => {
  const view = app.workspace.activeLeaf.view
  await view.save()
  return app.vault.read(view.file)
}), highlightText)
await setMode(target, 'source', true)
assert.equal(await evaluate(() => !!app.workspace.activeLeaf.view.contentEl.querySelector('.qmd-editor, [class*="qmd-syntax-"]')), false)
await setMode(study, 'preview')
await readerReady(study)
assert.deepEqual(await evaluate(async () => {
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
}), [false, '图\u00a01: 样本分布', '40%', 'y = x^2\n\\tag{1}', 2, 'path:should-stay-code', 'true', 2, '表\u00a01: 样本量', true, true, true, '术语', '2'])
await hoverReference(study, 'tbl-n')
await until('悬停在表格编号上时未显示表题、表头和数据', () => {
  const table = document.querySelector('.qmd-reference-preview table')
  return table?.caption?.textContent === '表\u00a01: 样本量' && table.tHead?.textContent.trim() === 'n' && table.tBodies[0]?.textContent.trim() === '2'
})
await hoverElement('.qmd-reference-preview table')
await wait(400)
assert.equal(await evaluate(() => !!document.querySelector('.qmd-reference-preview table:hover')), true)
await moveMouse(1, 1)
await until('鼠标离开后表格预览未收起', () => !document.querySelector('.qmd-reference-popover'))
assert.equal(await evaluate(async () => {
  const view = app.workspace.activeLeaf.view
  await view.save()
  return app.vault.read(view.file)
}), content)
const proof = scope + '/Proof.qmd'
const proofBody = ['# 协方差与独立性', '', '由 @eq-cov 和 [-@eq-moments] 可得结论。再次引用 @eq-cov。', '',
  '$$C(X,Y)=0$$ {#eq-cov}', '', '$$a=b$$', '', '::: {.callout-note collapse="true"}', '## 计算二阶矩', '',
  '$$', '\\begin{aligned}', 'E(X)&=0 \\\\', 'E(Y)&=1', '\\end{aligned}', '$$ {#eq-moments}', '', ':::', '',
  '![示意图](diagram.svg){#fig-example}', '', '```{r}', '#| eval: false', 'rnorm(3)', '```', ''].join('\n')
const proofText = ['---', 'type: 反例', 'status: 未验证', 'lang: zh-CN', 'aliases: [协方差示例]', 'tags: [协方差, 独立性]',
  'format:', '  html:', '    toc: true', '---', '', proofBody].join('\n')
await evaluate(async (path, source) => { await app.vault.create(path, source); return true }, proof, proofText)
await cli('command', 'id=properties:open-local')
await setMode(proof, 'preview')
await until('文件属性面板未读取 Quarto 笔记的属性', path => {
  const pane = app.workspace.getLeavesOfType('file-properties')[0]?.view
  if (pane?.file?.path !== path || pane.emptyStateEl.isShown()) return false
  const data = pane.metadataEditor.serialize()
  return data.type === '反例' && data.status === '未验证' && data.aliases[0] === '协方差示例' &&
    data.tags.join() === '协方差,独立性' && data.format.html.toc
}, proof)
await readerReady(proof)
const proofState = () => evaluate(path => {
  const r = app.workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path).view.previewMode.renderer
  const all = selector => r.sections.flatMap(s => Array.from(s.el.querySelectorAll(selector)))
  return { refs: all('[data-qmd-ref]').map(el => el.textContent), labels: all('.math-block mjx-labels').map(el => el.textContent),
    anchors: all('.math-block[data-qmd-id]').map(el => el.dataset.qmdId),
    zoom: all('.qmd-zoom').length, fold: all('.qmd-cell details').length, code: all('code[data-language=r]')[0]?.textContent.trim() }
}, proof)
assert.deepEqual(await proofState(), {
  refs: ['式\u00a01', '2', '式\u00a01'], labels: ['(1)', '(2)'], anchors: ['eq-cov', 'eq-moments'],
  zoom: 0, fold: 0, code: 'rnorm(3)'
})
const proofScroll = await hoverReference(proof, 'eq-moments')
await until('多行公式预览未保留公式内容、编号、折叠状态或阅读位置', (path, scroll) => {
  const root = app.workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path).view.previewMode.renderer.previewEl
  const card = document.querySelector('.qmd-reference-preview')
  return !!card?.querySelector('mjx-math')?.getAttribute('data-latex')?.includes('\\begin{aligned}') &&
    card.querySelector('mjx-labels')?.textContent === '(2)' && root.querySelector('.callout.is-collapsed') && Math.abs(root.scrollTop - scroll) < 1
}, proof, proofScroll)
await hoverReference(proof, 'eq-cov')
await until('切换引用后浮窗仍显示上一个公式', () =>
  document.querySelectorAll('.qmd-reference-preview').length === 1 && document.querySelector('.qmd-reference-preview mjx-labels')?.textContent === '(1)')
assert.equal(await evaluate(async path => {
  const view = app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.file?.path === path).view
  const root = view.previewMode.renderer.previewEl
  const link = root.querySelector('[data-qmd-ref="eq-cov"]')
  await app.setting.pluginTabs.find(tab => tab.id === 'quarto-adapter').setControlValue('previewReferences', false)
  return !!link && root.contains(link) && !document.querySelector('.qmd-reference-popover')
}, proof), true, '关闭悬停预览时应收起浮窗并保留正在阅读的段落')
await moveMouse(1, 1)
await expectDisabledPreview(proof, 'eq-moments')
await setOptions({ previewReferences: true })
await hoverReference(proof, 'eq-cov')
await until('重新启用悬停预览后已有链接未恢复', () => document.querySelector('.qmd-reference-preview mjx-labels')?.textContent === '(1)')
await keyPress('Escape', 'Escape', 27)
await until('Esc 未关闭已显示的浮窗', () => !document.querySelector('.qmd-reference-popover'))
await moveMouse(1, 1)
assert.equal(await evaluate(() => {
  const link = app.workspace.activeLeaf.view.previewMode.renderer.previewEl.querySelector('[data-qmd-ref="eq-cov"]')
  link.focus()
  return document.activeElement === link && !document.querySelector('.qmd-reference-popover')
}), true)
await keyPress('Escape', 'Escape', 27)
await wait(400)
assert.equal(await evaluate(() => !!document.querySelector('.qmd-reference-popover')), false, 'Esc 后待显示的浮窗仍然弹出')
const vimFile = scope + '/Vim.md'
const previousVim = await evaluate(async path => {
  const previous = !!app.vault.getConfig('vimMode')
  app.vault.setConfig('vimMode', true)
  const file = await app.vault.create(path, 'ABCD'), leaf = app.workspace.getLeaf('split', 'vertical')
  await leaf.openFile(file, { active: true, state: { mode: 'source' } })
  leaf.view.editor.setCursor({ line: 0, ch: 1 })
  leaf.view.editor.focus()
  return previous
}, vimFile)
try {
  await editorFocused(vimFile)
  await keyPress('i', 'KeyI', 73, 'i')
  await keyPress('q', 'KeyQ', 81, 'q')
  await until('分栏编辑器未进入 Vim 插入模式', () => app.workspace.activeLeaf.view.editor.getValue() === 'AqBCD')
  await hoverReference(proof, 'eq-cov')
  await until('分栏悬停未打开公式预览', () => !!document.querySelector('.qmd-reference-preview mjx-math'))
  await keyPress('Escape', 'Escape', 27)
  await keyPress('x', 'KeyX', 88, 'x')
  await until('阅读浮窗截走了另一个分栏的 Esc', () =>
    !document.querySelector('.qmd-reference-popover') && app.workspace.activeLeaf.view.editor.getValue() === 'ABCD')
} finally {
  await evaluate((path, vim) => {
    app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.file?.path === path)?.detach()
    app.vault.setConfig('vimMode', vim)
    return true
  }, vimFile, previousVim)
}
await evaluate(path => {
  const leaf = app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.file?.path === path)
  app.workspace.setActiveLeaf(leaf, { focus: true })
  return true
}, proof)
await evaluate(path => {
  const view = app.workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path).view
  view.previewMode.renderer.sections.flatMap(s => Array.from(s.el.querySelectorAll('[data-qmd-ref="eq-moments"]')))[0].click()
  return true
}, proof)
await until('点击数字引用未展开公式所在的折叠块', () => {
  const v = app.workspace.activeLeaf.view
  return v.previewMode?.renderer.sections.some(s => s.el.querySelector('.callout:not(.is-collapsed) .math-block[data-qmd-id="eq-moments"]'))
})
await evaluate(() => {
  const pane = app.workspace.getLeavesOfType('file-properties')[0].view
  const field = pane.contentEl.querySelector('[data-property-key="status"] [contenteditable=true]')
  field.focus()
  field.textContent = '正确'
  field.dispatchEvent(new InputEvent('input', { bubbles: true }))
  field.blur()
  return true
})
await until('属性侧栏的修改未写回原始 Quarto 笔记', async (path, body) => {
  const file = app.vault.getFileByPath(path), text = await app.vault.read(file)
  const front = app.metadataCache.getFileCache(file)?.frontmatter
  return front?.status === '正确' && front.format.html.toc && front.tags.length === 2 && text.endsWith(body)
}, proof, proofBody)
await evaluate(async path => {
  await app.vault.process(app.vault.getFileByPath(path), s => s.replace('status: 正确', 'status: 复核').replace('$$C(X,Y)=0$$', () => '$$z=0$$ {#eq-before}\n\n$$C(X,Y)=0$$'))
  return true
}, proof)
await until('外部编辑后，侧栏属性或已有引用未随原稿更新', path => {
  const pane = app.workspace.getLeavesOfType('file-properties')[0].view
  const r = app.workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path).view.previewMode.renderer
  r.onRender()
  return pane.metadataEditor.serialize().status === '复核' && r.sections.some(s => s.el.querySelector('[data-qmd-ref="eq-cov"]')?.textContent === '式\u00a02') &&
    r.sections.some(s => s.el.querySelector('[data-qmd-id="eq-moments"] mjx-labels')?.textContent === '(3)')
}, proof)
await evaluate(async path => {
  await app.vault.process(app.vault.getFileByPath(path), text => text.replaceAll('eq-moments', 'eq-second-moment'))
  return true
}, proof)
await until('重命名公式标签后定位点没有更新', path => {
  const r = app.workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path).view.previewMode.renderer
  r.onRender()
  return r.sections.some(s => s.el.querySelector('.math-block[data-qmd-id="eq-second-moment"]')) &&
    !r.sections.some(s => s.el.querySelector('.math-block[data-qmd-id="eq-moments"]'))
}, proof)
const readingBefore = await setOptions({ numberReferences: false, previewReferences: false, foldCode: true, zoomImages: true })
try {
  await until('阅读设置未更新已打开的页面', path => {
    const r = app.workspace.getLeavesOfType('markdown').find(l => l.view.file?.path === path).view.previewMode.renderer
    r.onRender()
    return r.sections.some(s => s.el.querySelector('[data-qmd-ref="eq-cov"]')?.textContent === '@eq-cov') &&
      r.sections.some(s => s.el.querySelector('.qmd-zoom')) && r.sections.some(s => s.el.querySelector('.qmd-cell details')) &&
      !r.sections.some(s => s.el.querySelector('.math-block mjx-labels'))
  }, proof)
  await moveMouse(1, 1)
  await expectDisabledPreview(proof, 'eq-cov')
  await cli('plugin:reload', 'id=quarto-adapter')
  assert.deepEqual(await evaluate(() => {
    const t = app.setting.pluginTabs.find(t => t.id === 'quarto-adapter')
    return [t.getControlValue('numberReferences'), t.getControlValue('previewReferences'), t.getControlValue('foldCode'), t.getControlValue('zoomImages')]
  }), [false, false, true, true])
} finally { await setOptions(readingBefore) }
await setMode(target, 'source')
await until('切换为普通 Markdown 后侧栏仍显示上一份笔记的属性', path => {
  const v = app.workspace.getLeavesOfType('file-properties')[0].view
  return v.file?.path === path && !('status' in v.metadataEditor.serialize())
}, target)
await setMode(study, 'preview')
await readerReady(study)
await evaluate(async (study, content) => {
  await app.vault.modify(app.vault.getFileByPath(study), content.replace('width=40%', 'width=57%'))
  return true
}, study, content)
await until('外部修改图片宽度后阅读视图未刷新', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  r.onRender()
  return r.sizerEl.querySelector('figure')?.style.width === '57%'
})
await evaluate(async (study, content) => { await app.vault.modify(app.vault.getFileByPath(study), content); return true }, study, content)
await until('图片未按原稿恢复', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  r.onRender()
  return r.sizerEl.querySelector('figure')?.style.width === '40%'
})
await evaluate(otherId => {
  const sections = app.workspace.activeLeaf.view.previewMode.renderer.sections
  sections.flatMap(s => Array.from(s.el.querySelectorAll('a[data-qmd-ref="' + otherId + '"]')))[0].click()
  return true
}, otherId)
await until('跨文档引用未跳转', path => app.workspace.getActiveFile()?.path === path, other)
await setMode(study, 'source')
await evaluate(async (study, otherId) => { await app.workspace.openLinkText('./Other.qmd#' + otherId, study, false); return true }, study, otherId)
await until('跨文档链接未定位到对应的编辑行', path =>
  app.workspace.getActiveFile()?.path === path && app.workspace.activeLeaf.view.editor.getCursor().line === 4, other)
await setMode(study, 'source')
await evaluate(async () => { await app.workspace.revealLeaf(app.workspace.getLeavesOfType('outline')[0]); return true })
await until('原生大纲缺少章节', () => {
  const outline = app.workspace.getLeavesOfType('outline')[0]?.view
  return outline?.getHeadings?.().some(h => h.heading === '方法') ?? false
})
await cli('search:open', 'query=' + textToken)
await until('原生搜索没有正文摘要', (study, token) => {
  const view = app.workspace.getLeavesOfType('search')[0].view
  return view.dom.resultDomLookup.has(app.vault.getFileByPath(study)) && view.containerEl.textContent.includes(token)
}, study, textToken)
await setMode(target, 'preview')
await readerReady(target)
await until('QMD 嵌入没有渲染为 Markdown', () => {
  const p = app.workspace.activeLeaf.view.previewMode, r = p.renderer
  r.onRender()
  for (const child of p._children) child.previewMode?.renderer.onRender()
  return r.sections.some(s => s.el.querySelector('.markdown-embed')?.textContent.includes('另一段'))
})
assert.equal(await evaluate(() => {
  const view = app.workspace.activeLeaf.view
  return view.previewMode.renderer.sections.some(s => s.el.textContent.includes('[普通笔记]{.underline}')) &&
    !view.contentEl.querySelector('.qmd-underline')
}), true)
await evaluate(async () => { await app.workspace.revealLeaf(app.workspace.getLeavesOfType('backlink')[0]); return true })
await until('原生反向链接侧栏没有 QMD 上下文', (target, study) => {
  const b = app.workspace.getLeavesOfType('backlink')[0]?.view.backlink
  if (!b) return false
  if (b.backlinkCollapsed) b.setBacklinkCollapsed(false)
  if (b.file?.path !== target) return false
  return b.backlinkDom.resultDomLookup.has(app.vault.getFileByPath(study))
}, target, study)
await setMode(study, 'preview')
await readerReady(study)
await evaluate(() => {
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
await setMode(study, 'source')
const temporary = scope + '/Transient.qmd'
await evaluate(async path => {
  const file = await app.vault.create(path, '# 过渡 {#sec-old}')
  await app.vault.modify(file, '# 临时 {#sec-middle}')
  await app.vault.modify(file, '可编辑正文。\n\n见 @sec-new。\n\n# 最终 {#sec-new}\n\n[[./Study.qmd]]')
  return true
}, temporary)
await until('快速保存后索引未指向最后一次修改', path => app.metadataCache.getCache(path)?.headings?.[0]?.heading === '最终', temporary)
await setMode(temporary, 'source')
const editorLink = '.cm-content a.qmd-reference[href="#sec-new"]'
await until('实时预览缺少本文引用', selector => !!app.workspace.activeLeaf.view.contentEl.querySelector(selector), editorLink)
assert.equal(await evaluate(selector => {
  const view = app.workspace.activeLeaf.view
  const link = view.contentEl.querySelector(selector)
  view.editor.setCursor({ line: 0, ch: 2 })
  view.editor.replaceRange('\n', { line: 3, ch: 0 })
  if (view.contentEl.querySelector(selector) !== link) return false
  link.click()
  return true
}, editorLink), true, '移动光标或编辑其他行时替换了原有引用链接')
await until('引用未跳到移位后的标题', () => app.workspace.activeLeaf.view.editor.getCursor().line === 5)
await evaluate(() => {
  const editor = app.workspace.activeLeaf.view.editor
  editor.setValue('动态子图\n\n参见 @fig-group-2。\n\n~~~{r}\n#| label: fig-group\n#| fig-subcap: true\nplot(x)\n~~~')
  editor.setCursor({ line: 0, ch: 0 })
  return true
})
await until('动态子图引用未显示', () => {
  const link = app.workspace.activeLeaf.view.contentEl.querySelector('.cm-content a.qmd-reference[href="#fig-group-2"]')
  if (!link) return false
  link.click()
  return true
})
await until('动态子图引用未跳到生成它的代码单元', () => app.workspace.activeLeaf.view.editor.getCursor().line === 4)
await setMode(study, 'source')
await evaluate(async path => { await app.vault.trash(app.vault.getFileByPath(path), false); return true }, temporary)
await until('文件移走后仍有索引', path => !app.metadataCache.getCache(path) && !app.metadataCache.resolvedLinks[path], temporary)
await evaluate(async (scope, target) => {
  const file = app.vault.getFileByPath(target)
  await app.fileManager.renameFile(file, scope + '/Renamed.md')
  return true
}, scope, target)
await until('重命名后原生链接没有同步', async study => /\[\[[^\]]*Renamed/.test(await app.vault.read(app.vault.getFileByPath(study))), study)
const headingFile = scope + '/Heading.qmd', linkFiles = [scope + '/Links.md', scope + '/Links.qmd']
const headingLinks = '[[./Heading.qmd#Old Title|Alias]] ![[./Heading#Old Title]] [link](Heading.qmd#Old%20Title) [[./Heading.qmd#sec-stable]]\n\n' +
  '[[./Heading.qmd#Old Section]] [[./Heading.qmd#old-section]] [[./Heading.qmd#Old Title {#sec-stable .unnumbered}|Legacy]]\n\n~~~\n[[./Heading.qmd#Old Title]]\n~~~'
await evaluate(async (file, notes, links) => {
  await app.vault.create(file, '## Old Title {#sec-stable .unnumbered}\n\n[[#Old Title]]\n\n## Old Section\n')
  for (const note of notes) await app.vault.create(note, links)
  return true
}, headingFile, linkFiles, headingLinks)
await setMode(headingFile, 'source', true)
await until('标题链接尚未完成索引', notes => notes.every(path => app.metadataCache.getCache(path)?.links?.length === 6), linkFiles)
const renameHeading = (line, title) => evaluate((line, title) => {
  const editor = app.workspace.activeLeaf.view.editor
  editor.setCursor({ line, ch: 5 })
  editor.focus()
  app.commands.executeCommandById('editor:rename-heading')
  const field = document.querySelector('.modal .rename-textarea')
  const before = field.value
  field.value = title
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.closest('.modal').querySelector('.mod-cta').click()
  return before
}, line, title)
assert.equal(await renameHeading(0, 'New Name'), 'Old Title')
await until('带属性的标题重命名未同步到笔记链接', async notes => {
  const editor = app.workspace.activeLeaf.view.editor
  if (editor.getLine(0) !== '## New Name {#sec-stable .unnumbered}' || editor.getLine(2) !== '[[#New Name]]') return false
  return notes.every(path => app.metadataCache.getCache(path)?.links?.some(link => link.link.endsWith('#New Name')))
}, linkFiles)
assert.equal(await renameHeading(4, 'New Section'), 'Old Section')
await until('标题或自动锚点重命名未同步到其他笔记', async (file, notes) => {
  if (app.metadataCache.getCache(file)?.headings?.[1]?.heading !== 'New Section') return false
  if (!(await app.vault.read(app.vault.getFileByPath(file))).includes('## New Section')) return false
  const values = await Promise.all(notes.map(path => app.vault.read(app.vault.getFileByPath(path))))
  return values.every(text => text.includes('#New Name|Alias]]') && text.includes('#New Name|Legacy]]') && text.includes('#New Name]]') && text.includes('#New%20Name)') &&
    text.includes('#sec-stable]]') && text.includes('#New Section]]') && text.includes('#new-section]]') && text.endsWith('~~~\n[[./Heading.qmd#Old Title]]\n~~~'))
}, headingFile, linkFiles)
const book = scope + '/book', authoring = book + '/part/Authoring.qmd'
const authoringSource = readFileSync(new URL('./fixtures/Authoring.qmd', import.meta.url), 'utf8').replace(/\r\n/g, '\n') +
  '\n{{< var lab.name >}} {{< meta department >}} {{< include "../../Other.qmd" >}}\n\n' +
  '::: {.panel-tabset group="engine"}\n## R\nOne\n## Julia\nTwo\n:::\n\n' +
  '::: {.panel-tabset group="engine"}\n## Julia\nThree\n## R\nFour\n:::\n\n' +
  '```{dot}\n//| file: ../flow.dot\n//| fig-alt: 外部节点图\n```\n\n' +
  '```{#lst-script .python filename="fit.py" code-fold="true" code-summary="展开代码" code-line-numbers="true" lst-cap="拟合示例"}\nx = 1\n```\n\n' +
  '{{< include ../my%20piece.qmd >}}\n\n| 组 | 频数 |\n|---|---|\n| A | 10 |\n\n: 样本 {#tbl-sizes tbl-colwidths="[35,65]"}\n\n参见 @tbl-results。\n'
await evaluate(async (book, authoring, source, diagram) => {
  await app.vault.createFolder(book + '/part')
  await app.vault.create(book + '/_quarto.yml', 'project:\n  type: default\nbibliography: refs.bib\ndepartment: Lab')
  await app.vault.create(book + '/_variables.yml', 'lab:\n  name: 实验室')
  await app.vault.create(book + '/part/_metadata.yml', 'department: 统计\nformat:\n  html:\n    bibliography: extra.yaml')
  await app.vault.create(book + '/refs.bib', '@comment{ignored}@book(other, title={Other}) @inproceedings{sample:2026,\n' +
    'title={Measuring {Statistical} Dependence}, author={Gretton, Arthur and Olivier Bousquet and Alex Smola},\n' +
    'crossref={sample-proceedings}, doi={10.1000/sample}}\n' +
    '@proceedings{sample-proceedings, title={Proceedings of the Conference}, year=2005}')
  await app.vault.create(book + '/part/extra.yaml', 'references:\n  - id: sample--chapter\n    title: "A chapter – an overview：第２版"\n' +
    '    author: [{family: Doe}]\n    issued: [{year: 2021, month: 10}]')
  await app.vault.create(book + '/flow.dot', 'digraph { External -> Local }')
  await app.vault.create(book + '/my piece.qmd', '独立文件中的**方法说明**。')
  await app.vault.create(book + '/part/diagram.svg', diagram)
  await app.vault.create(authoring, source)
  return true
}, book, authoring, authoringSource, diagram)
await setMode(authoring, 'preview')
await readerReady(authoring)
await until('阅读视图未显示 Mermaid 图形', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  const section = r.sections.find(s => s.el.querySelector('[data-qmd-id="fig-flow"]'))
  if (!section) return false
  r.previewEl.scrollTop = r.getSectionTop(section)
  r.onRender()
  return !!section.el.querySelector('.mermaid svg')
})
await until('阅读视图未显示列表表格或项目变量', () => {
  const sections = app.workspace.activeLeaf.view.previewMode.renderer.sections
  return sections.some(s => s.el.querySelector('[data-qmd-id="tbl-results"] table')) && sections.some(s => s.el.textContent.includes('实验室 统计'))
})
await hoverReference(authoring, 'tbl-results')
await until('列表表格的预览未保留表题、表头或合并单元格', () => {
  const table = document.querySelector('.qmd-reference-preview table')
  return table?.caption?.textContent === '表\u00a01: 样本数量' && getComputedStyle(table.caption).captionSide === 'bottom' &&
    table.tHead.rows[0].cells[0].querySelector('strong')?.textContent === '组别' && table.tBodies[0].rows[1].cells[0].colSpan === 2
})
await moveMouse(1, 1)
await until('未加载 include 嵌入的笔记', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  const section = r.sections.find(s => s.html.includes('piece.qmd'))
  if (!section) return false
  r.previewEl.scrollTop = r.getSectionTop(section)
  r.onRender()
  return section.el.querySelector('.markdown-embed strong')?.textContent === '方法说明'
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
assert.deepEqual(await evaluate(() => {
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
    foldedMarks: all('[data-qmd-id="lst-script"] pre :is(.qmd-line-number, .token)').length,
    widths: all('colgroup').at(-1).firstElementChild.style.width,
    icon: all('.qmd-block-callout-tip')[0].classList.contains('qmd-no-icon')
  }
}), {
  ref: '图\u00a01', diagrams: [true, true], titles: ['图\u00a01: 数据处理流程', '图\u00a02: 节点关系', '代码清单\u00a01: 拟合示例'],
  table: ['表\u00a01: 样本数量', '组别', 2, 'right', '60%'],
  rows: [[2, ['2fr', '1fr', '1fr'], '3'], [1, ['1fr'], '1']],
  caption: '图\u00a03: 分组对照。', localImage: true, linkedImage: 'diagram.svg', keyboard: 'Ctrl+S', condition: false, tabs: ['Julia', 'Julia'],
  listing: ['fit.py', false, '展开代码'], foldedMarks: 0, widths: '35%', icon: true
})
await evaluate(() => {
  const sections = app.workspace.activeLeaf.view.previewMode.renderer.sections
  const details = sections.flatMap(s => Array.from(s.el.querySelectorAll('[data-qmd-id="lst-script"] details')))[0]
  details.open = true
  return true
})
await until('展开代码后没有显示语法高亮和行号', () =>
  app.workspace.activeLeaf.view.previewMode.renderer.sections.some(s => {
    const code = s.el.querySelector('[data-qmd-id="lst-script"] details[open] code')
    return code?.querySelector('.qmd-line-number')?.dataset.line === '1' && !!code.querySelector('.token')
  }))
assert.deepEqual(await evaluate(() => {
  const sections = app.workspace.activeLeaf.view.previewMode.renderer.sections
  sections.flatMap(s => Array.from(s.el.querySelectorAll('[data-qmd-id="fig-first"] .qmd-zoom')))[0].click()
  const image = document.querySelector('.modal .qmd-lightbox-image')
  const first = image.alt
  const modal = image.closest('.modal')
  modal.querySelector('.qmd-lightbox-controls button:last-child').click()
  const second = image.alt
  return [first, second]
}), ['第一组', '第二组'])
await keyPress('Escape', 'Escape', 27)
await evaluate(async (path, source) => {
  await app.vault.modify(app.vault.getFileByPath(path), source.replace('callout-icon: false', 'callout-icon: true').replace('filename="fit.py"', 'filename="model.py"'))
  return true
}, authoring, authoringSource)
await until('已打开的页面未更新 YAML 设置和清单属性', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  r.onRender()
  return r.sections.some(s => s.el.querySelector('.qmd-filename')?.textContent === 'model.py') &&
    r.sections.some(s => s.el.querySelector('.qmd-block-callout-tip:not(.qmd-no-icon)'))
})
await evaluate(async (path, source) => { await app.vault.modify(app.vault.getFileByPath(path), source); return true }, authoring, authoringSource)
await evaluate(async book => { await app.vault.modify(app.vault.getFileByPath(book + '/flow.dot'), 'digraph { Modified -> Output }'); return true }, book)
await until('外部 DOT 文件修改后图形未刷新', () => app.workspace.activeLeaf.view.previewMode.renderer.sections.some(
  s => Array.from(s.el.querySelectorAll('.qmd-diagram img')).some(img => decodeURIComponent(img.src).includes('Modified'))))
await evaluate(async book => { await app.vault.modify(app.vault.getFileByPath(book + '/_variables.yml'), 'lab:\n  name: 数据实验室'); return true }, book)
await until('变量文件修改后正文未刷新', () =>
  app.workspace.activeLeaf.view.previewMode.renderer.sections.some(s => s.el.textContent.includes('数据实验室 统计')))
await evaluate(() => {
  app.workspace.activeLeaf.view.previewMode.renderer.sections.flatMap(s => Array.from(s.el.querySelectorAll('a.qmd-resource')))[0].click()
  return true
})
await until('include 没有打开相对路径指向的文件', path => app.workspace.getActiveFile()?.path === path, other)
await setMode(authoring, 'source')
await evaluate(() => {
  const { editor } = app.workspace.activeLeaf.view
  editor.setValue('## 新标题 {#sec-new--label}\n\n')
  editor.setCursor({ line: 2, ch: 0 })
  editor.focus()
  return true
})
await editorFocused(authoring)
await cdp('Input.insertText', { text: '@sec-new' })
assert.deepEqual(await until('未能补全当前编辑器里的新标签', async original => {
  const suggest = app.workspace.editorSuggest.currentSuggest
  const option = Array.from(document.querySelectorAll('.suggestion-item')).find(el => el.textContent.includes('@sec-new--label'))
  if (!option || !suggest?.context) return false
  const context = suggest.context
  const view = app.workspace.activeLeaf.view
  option.click()
  const inserted = view.editor.getLine(2)
  app.workspace.editorSuggest.close()
  view.editor.replaceRange('## 已修改 {#sec-other--label}', { line: 0, ch: 0 }, { line: 0, ch: view.editor.getLine(0).length })
  const matches = await suggest.getSuggestions({ ...context, query: 'sec-other--label' })
  view.editor.setValue(original)
  await view.save()
  return [inserted, matches.map(item => item.id)]
}, authoringSource), ['@{sec-new--label}', ['sec-other--label']])
await evaluate(() => {
  const view = app.workspace.activeLeaf.view
  const line = view.editor.lastLine()
  view.editor.setCursor({ line, ch: 0 })
  view.editor.focus()
  return true
})
await editorFocused(authoring)
await cdp('Input.insertText', { text: '[-@Bousquet' })
await until('按合著者姓氏没有找到文献', () => !!document.querySelector('.suggestion-item.qmd-citation-suggestion'))
await cdp('Input.insertText', { text: ' measuring 2005' })
await until('未能按合著者、题名和年份查到项目文献', () =>
  Array.from(document.querySelectorAll('.suggestion-item')).some(el => el.querySelector('.qmd-citation-title')?.textContent === 'Measuring Statistical Dependence' &&
    el.querySelector('.qmd-citation-details')?.textContent === 'Gretton et al. · 2005' && el.querySelector('.qmd-citation-key')?.textContent === '@sample:2026'))
assert.deepEqual(await until('选择补全项时菜单已关闭', async (original, otherId) => {
  const suggest = app.workspace.editorSuggest.currentSuggest, context = suggest?.context
  const option = Array.from(document.querySelectorAll('.suggestion-item')).find(el => el.textContent.includes('@sample:2026'))
  if (!option || !context) return false
  option.click()
  app.workspace.editorSuggest.close()
  const view = app.workspace.activeLeaf.view
  const inserted = view.editor.getLine(view.editor.lastLine())
  const tab = app.setting.pluginTabs.find(tab => tab.id === 'quarto-adapter')
  const matches = async query => (await suggest.getSuggestions({ ...context, query })).map(item => item.id)
  try {
    const local = await matches(otherId)
    await tab.setControlValue('crossProjectReferences', true)
    const global = await matches(otherId)
    const end = view.editor.lastLine()
    view.editor.replaceRange('\n\n{{< include ../../Other.qmd >}}', { line: end, ch: view.editor.getLine(end).length })
    const includedGlobally = await matches(otherId)
    await tab.setControlValue('crossProjectReferences', false)
    const included = await matches(otherId)
    await tab.setControlValue('suggestLabels', false)
    const citations = [await matches('fig-flow'), await matches('sample:2026')]
    await tab.setControlValue('suggestCitations', false)
    const disabled = suggest.onTrigger(context.editor.getCursor(), context.editor, context.file) === null
    await tab.setControlValue('suggestLabels', true)
    return [inserted, citations, disabled, (await matches('fig-flow')).includes('fig-flow'), await matches('sample:2026'), local, included, includedGlobally, global]
  } finally {
    await tab.setControlValue('crossProjectReferences', false)
    await tab.setControlValue('suggestLabels', true)
    await tab.setControlValue('suggestCitations', true)
    app.workspace.editorSuggest.close()
    view.editor.setValue(original)
    await view.save()
  }
}, authoringSource, otherId), ['[-@sample:2026', [[], ['sample:2026']], true, true, [], [], [otherId], [otherId], [otherId]])
assert.equal(await evaluate(original => app.vault.read(app.workspace.activeLeaf.view.file).then(text => text === original), authoringSource), true)
await evaluate(() => {
  const { editor } = app.workspace.activeLeaf.view
  const line = editor.lastLine()
  editor.replaceRange('“@samle:2026, p. 3”', { line, ch: 0 })
  editor.setCursor({ line, ch: '“@sam'.length })
  editor.focus()
  return true
})
await editorFocused(authoring)
await cdp('Input.insertText', { text: 'p' })
assert.deepEqual(await until('引号内编辑既有引用时没有找到需要花括号的引用键', async original => {
  const view = app.workspace.activeLeaf.view
  const option = Array.from(document.querySelectorAll('.suggestion-item')).find(el =>
    el.querySelector('.qmd-citation-key')?.textContent === '@sample--chapter')
  if (!option) return false
  option.click()
  const inserted = view.editor.getLine(view.editor.lastLine())
  app.workspace.editorSuggest.close()
  view.editor.setValue(original)
  await view.save()
  return [inserted, await app.vault.read(view.file) === original]
}, authoringSource), ['“@{sample--chapter}, p. 3”', true])
await evaluate(() => {
  const { editor } = app.workspace.activeLeaf.view
  editor.setCursor({ line: editor.lastLine(), ch: 0 })
  editor.focus()
  return true
})
await editorFocused(authoring)
await cdp('Input.insertText', { text: '@A chapter - an overview：第２版' })
assert.deepEqual(await until('输入带全角标点的题名片段后未找到文献', async original => {
  const view = app.workspace.activeLeaf.view
  const option = Array.from(document.querySelectorAll('.suggestion-item')).find(el =>
    el.querySelector('.qmd-citation-title')?.textContent === 'A chapter – an overview：第２版')
  if (!option) return false
  option.click()
  const inserted = view.editor.getLine(view.editor.lastLine())
  app.workspace.editorSuggest.close()
  view.editor.setValue(original)
  await view.save()
  return [inserted, await app.vault.read(view.file) === original]
}, authoringSource), ['@{sample--chapter}', true])
const citationNote = book + '/part/Citations.qmd'
const citationText = '# Citations\n\n@sample:2026 and [see @sample:2026, p. 3; -@sample:2026].\n\n' +
  'Locators like @sample:2026[p. 23].\n\n' +
  '> [see @{sample--chapter},\n> p. 4; -@{sample--chapter}]\n\n[@unknown] `@sample:2026`\n'
await evaluate(async (path, source) => { await app.vault.create(path, source); return true }, citationNote, citationText)
await setMode(citationNote, 'preview')
const citeSelector = '[data-qmd-cite="sample:2026"]'
await until('阅读视图未显示作者、年份和页码', () => Array.from(app.workspace.activeLeaf.view.previewMode.containerEl.querySelectorAll('p'))
  .some(p => p.textContent === 'Gretton et al. (2005) and (see Gretton et al. 2005, p. 3; 2005).'))
await until('阅读视图未显示紧贴引用键的页码', () => Array.from(app.workspace.activeLeaf.view.previewMode.containerEl.querySelectorAll('p'))
  .some(p => p.textContent === 'Locators like Gretton et al. (2005, p. 23).'))
await until('目录 HTML 书目中的 CSL YAML 日期和跨行引用未正确显示', () =>
  Array.from(app.workspace.activeLeaf.view.previewMode.containerEl.querySelectorAll('blockquote p')).some(p =>
    p.textContent.replace(/\s+/g, ' ') === '(see Doe 2021, p. 4; 2021)'))
await hoverElement(citeSelector, citationNote)
await until('悬停文献未显示完整作者和 DOI', () => {
  const preview = document.querySelector('.qmd-citation-preview')
  return preview?.querySelector('.qmd-citation-title')?.textContent === 'Measuring Statistical Dependence' &&
    preview.querySelector('.qmd-citation-details')?.textContent === 'Arthur Gretton, Olivier Bousquet, Alex Smola · 2005' &&
    preview.querySelector('a')?.href === 'https://doi.org/10.1000/sample'
})
await hoverElement('.qmd-citation-preview a')
const doiPoint = await evaluate(() => {
  const link = document.querySelector('.qmd-citation-preview a')
  link.addEventListener('click', event => {
    event.preventDefault()
    event.stopImmediatePropagation()
    link.dataset.clickedDoi = event.currentTarget.href
  }, { capture: true, once: true })
  const rect = link.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, button: 'left', clickCount: 1 }
})
await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...doiPoint })
await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...doiPoint })
assert.equal(await evaluate(() => document.querySelector('.qmd-citation-preview a')?.dataset.clickedDoi), 'https://doi.org/10.1000/sample')
await keyPress('Escape', 'Escape', 27)
await until('Esc 没有关闭文献预览', () => !document.querySelector('.qmd-citation-preview'))
await evaluate(selector => {
  const link = app.workspace.activeLeaf.view.previewMode.containerEl.querySelector(selector)
  link.blur()
  link.focus()
  return document.activeElement === link
}, citeSelector)
await until('键盘聚焦没有打开同一条文献的预览', () => !!document.querySelector('.qmd-citation-preview'))
await setOptions({ previewCitations: false })
await moveMouse(1, 1)
await hoverElement(citeSelector, citationNote)
await wait(400)
assert.equal(await evaluate(() => !!document.querySelector('.qmd-citation-preview')), false)
await setOptions({ previewCitations: true })
await evaluate(async book => {
  const file = app.vault.getFileByPath(book + '/refs.bib')
  await app.vault.modify(file, (await app.vault.read(file)).replace('year=2005', 'year=2008'))
  return true
}, book)
await until('修改书目后已打开的笔记未更新年份或改写了原稿', async (selector, original) => {
  const view = app.workspace.activeLeaf.view
  return view.previewMode.containerEl.querySelector(selector)?.textContent === 'Gretton et al. (2008)' && await app.vault.read(view.file) === original
}, citeSelector, citationText)
const noHover = '---\nformat:\n  html:\n    citations-hover: false\n---\n\n' + citationText
await evaluate(async source => { await app.vault.modify(app.workspace.activeLeaf.view.file, source); return true }, noHover)
await until('文献预览选项未加载', source => app.workspace.activeLeaf.view.previewMode.renderer.lastText === source, noHover)
await moveMouse(1, 1)
await hoverElement(citeSelector, citationNote)
await wait(400)
assert.equal(await evaluate(() => !!document.querySelector('.qmd-citation-preview')), false)
await evaluate(async book => {
  await app.vault.rename(app.vault.getFileByPath(book + '/refs.bib'), book + '/moved.bib')
  return true
}, book)
await until('书目移走后正文未恢复引用键', () => Array.from(app.workspace.activeLeaf.view.previewMode.containerEl.querySelectorAll('p'))
  .some(p => p.textContent === '@sample:2026 and [see @sample:2026, p. 3; -@sample:2026].'))
await evaluate(async book => { await app.vault.rename(app.vault.getFileByPath(book + '/moved.bib'), book + '/refs.bib'); return true }, book)
await until('书目恢复后仍未识别引用键', selector => app.workspace.activeLeaf.view.previewMode.containerEl.querySelector(selector)?.textContent === 'Gretton et al. (2008)', citeSelector)
const readingTabs = []
try {
  for (let i = 0; i < 7; i++) {
    const path = book + '/part/Reading-' + i + '.qmd'
    readingTabs.push(path)
    await evaluate(async (path, diagram) => {
      await app.vault.create(path, '# Another reading pane\n\nSome text.' + diagram)
      const leaf = app.workspace.getLeaf('tab')
      await leaf.setViewState({ type: 'markdown', state: { file: path, mode: 'preview' }, active: true })
      await app.workspace.revealLeaf(leaf)
      return true
    }, path, i === 0 ? '\n\n~~~{dot}\n//| file: ../flow.dot\n~~~' : '')
    await until('阅读缓存测试的额外标签页未加载', path => app.workspace.activeLeaf.view.file?.path === path &&
      app.workspace.activeLeaf.view.previewMode.renderer.sections.some(s => s.el.textContent.includes('Some text.')), path)
    if (i === 0) await until('外部图形未加载', () =>
      !!app.workspace.activeLeaf.view.previewMode.containerEl.querySelector('.qmd-diagram img')?.src.includes('Modified'))
  }
  await evaluate(async (book, path) => {
    await app.vault.modify(app.vault.getFileByPath(book + '/flow.dot'), 'digraph { Updated -> Again }')
    const leaf = app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.file?.path === path)
    await app.workspace.revealLeaf(leaf)
    app.workspace.setActiveLeaf(leaf, { focus: true })
    return true
  }, book, readingTabs[0])
  await until('较早打开的阅读标签页未刷新外部图形', () =>
    !!app.workspace.activeLeaf.view.previewMode.containerEl.querySelector('.qmd-diagram img')?.src.includes('Updated'))
  await evaluate(async book => {
    const file = app.vault.getFileByPath(book + '/refs.bib')
    await app.vault.process(file, text => text.replace('year=2008', 'year=2011'))
    return true
  }, book)
  await evaluate(async path => {
    const leaf = app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.file?.path === path)
    await app.workspace.revealLeaf(leaf)
    app.workspace.setActiveLeaf(leaf, { focus: true })
    return true
  }, citationNote)
  await until('书目更新后较早打开的阅读标签页仍显示旧年份', selector =>
    app.workspace.activeLeaf.view.previewMode.containerEl.querySelector(selector)?.textContent === 'Gretton et al. (2011)', citeSelector)
} finally {
  await evaluate(paths => {
    for (const leaf of app.workspace.getLeavesOfType('markdown')) if (paths.includes(leaf.view.file?.path)) leaf.detach()
    return true
  }, readingTabs)
}
await evaluate(async path => {
  await app.vault.modify(app.vault.getFileByPath(path), '---\nbibliography: extra.yaml\n---\n\n@sample:2026 and @{sample--chapter}.')
  return true
}, citationNote)
await until('文档显式书目没有覆盖项目中的默认书目', selector => {
  const root = app.workspace.activeLeaf.view.previewMode.containerEl
  return !root.querySelector(selector) && root.querySelector('[data-qmd-cite="sample--chapter"]')?.textContent === 'Doe (2021)'
}, citeSelector)
const formatFile = scope + '/Format.qmd'
const messyHeading = '## 使用 C#    {#sec-a}', tidyHeading = '## 使用 C# {#sec-a}'
const cell = ['```{python}', '#| echo: false', 'x   =  "a   b"', '', '```'].join('\n')
const formatSource = [messyHeading, '', cell, '', '[[Target|别名]]', ''].join('\n')
await evaluate(async (path, text) => { await app.vault.create(path, text); return true }, formatFile, formatSource)
await setMode(formatFile, 'source', true)
assert.deepEqual(await evaluate(() => {
  app.setting.open()
  try {
    const tab = app.setting.pluginTabs.find(tab => tab.id === 'quarto-adapter')
    return tab.settingItems.flatMap(group => group.items).filter(item =>
      app.setting.searchIndex.search(item.name).some(group => group.tab === tab &&
        group.results.some(result => result.entry.definition.control?.key === item.control.key))
    ).map(item => item.control.key).sort()
  } finally { app.setting.close() }
}), ['autoDiagnostics', 'crossProjectReferences', 'foldCode', 'numberReferences', 'onSave', 'onType', 'previewCitations', 'previewReferences', 'suggestCitations', 'suggestLabels', 'zoomImages'])
const toggles = (values = []) => evaluate(async values => {
  app.setting.open()
  app.setting.openTabById('quarto-adapter')
  const tab = app.setting.pluginTabs.find(tab => tab.id === 'quarto-adapter')
  const definitions = tab.settingItems.flatMap(group => group.items)
  const rows = [...tab.containerEl.querySelectorAll('.setting-item')]
  const controls = ['onSave', 'onType'].map(key => {
    const name = definitions.find(item => item.control.key === key).name
    return rows.find(row => row.querySelector('.setting-item-name')?.textContent === name).querySelector('.checkbox-container')
  })
  const previous = controls.map(control => control.classList.contains('is-enabled'))
  for (const [i, value] of values.entries()) if (value !== previous[i]) controls[i].click()
  app.setting.close()
  return previous
}, values)
const originalToggles = await toggles([false, false])
try {
  await cli('command', 'id=quarto-adapter:format-qmd')
  await until('手动格式化未生效或更改了代码', expected => app.workspace.activeLeaf.view.editor.getValue() === expected,
    formatSource.replace(messyHeading, tidyHeading))
  assert.equal(await evaluate(() => { const e = app.workspace.activeLeaf.view.editor; e.undo(); return e.getValue() }), formatSource)
  assert.equal(await evaluate(async original => {
    const e = app.workspace.activeLeaf.view.editor
    app.commands.executeCommandById('quarto-adapter:format-qmd')
    e.replaceRange('继续输入', { line: e.lastLine(), ch: 0 })
    await new Promise(done => setTimeout(done, 150))
    return e.getValue() === original + '继续输入'
  }, formatSource), true)
  await toggles([true, false])
  assert.deepEqual(await evaluate(async original => {
    const v = app.workspace.activeLeaf.view
    v.editor.setValue(original + '保存和撤销')
    await v.save()
    const formatted = (await app.vault.read(v.file)).split('\n')[0]
    v.editor.undo()
    const undone = v.editor.getLine(0)
    await v.save()
    return [formatted, undone, v.editor.getLine(0), (await app.vault.read(v.file)).split('\n')[0]]
  }, formatSource), [tidyHeading, messyHeading, messyHeading, messyHeading])
  await evaluate(() => {
    const e = app.workspace.activeLeaf.view.editor
    e.replaceRange('继续写', { line: e.lastLine(), ch: 0 })
    return true
  })
  await until('Obsidian 自动保存时没有格式化', async heading => {
    const v = app.workspace.activeLeaf.view
    return (await app.vault.read(v.file)).startsWith(heading + '\n') && v.editor.getLine(0) === heading
  }, tidyHeading)
  const whileSaving = formatSource + '第一版'
  assert.deepEqual(await evaluate(async source => {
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
  assert.equal(await evaluate(async (target, source, heading) => {
    const leaf = app.workspace.activeLeaf, view = leaf.view, file = view.file
    const other = app.vault.getFileByPath(target), previous = await app.vault.read(other)
    view.editor.setValue(source + '切换前的正文')
    const saving = view.save()
    await leaf.openFile(other)
    await saving
    return (await app.vault.read(file)).startsWith(heading + '\n') &&
      (await app.vault.read(file)).endsWith('切换前的正文\n') && await app.vault.read(other) === previous
  }, study, formatSource, tidyHeading), true)
  await setMode(formatFile, 'source', true)
  await toggles([false, true])
  const unfinished = '::::   {.callout-note   collapse="true"}'
  await evaluate((heading, block) => {
    const e = app.workspace.activeLeaf.view.editor
    e.setValue(heading + '\n\n' + block)
    e.setCursor({ line: 2, ch: block.length })
    e.focus()
    return true
  }, messyHeading, unfinished)
  await editorFocused(formatFile)
  await keyPress('Enter', 'Enter', 13, '\r')
  await until('回车后没有局部格式化刚写完的围栏', (heading, block) => {
    const e = app.workspace.activeLeaf.view.editor
    return e.getLine(0) === heading && e.getLine(2) === block && e.getCursor().line === 3
  }, messyHeading, ':::: {.callout-note collapse="true"}')
  await evaluate(heading => {
    const e = app.workspace.activeLeaf.view.editor
    e.setValue([heading, '', '::::   {.callout-note}', '正文', '::::'].join('\n'))
    e.setCursor({ line: 4, ch: 4 })
    e.focus()
    return true
  }, messyHeading)
  await editorFocused(formatFile)
  await keyPress('Enter', 'Enter', 13, '\r')
  await until('闭合围栏后没有只整理当前块', heading => {
    const e = app.workspace.activeLeaf.view.editor
    return e.getValue() === [heading, '', '::: {.callout-note}', '正文', ':::', ''].join('\n') && e.getCursor().line === 5
  }, messyHeading)
  await evaluate(() => {
    const e = app.workspace.activeLeaf.view.editor
    e.setValue('## 标题    {#sec-x')
    e.setCursor({ line: 0, ch: e.getLine(0).length })
    e.focus()
    return true
  })
  await editorFocused(formatFile)
  await cdp('Input.insertText', { text: '}' })
  await until('输入右花括号后没有格式化标题', () => app.workspace.activeLeaf.view.editor.getValue() === '## 标题 {#sec-x}')
  for (const commit of ['}', '-new}', '']) {
    await evaluate(() => {
      const e = app.workspace.activeLeaf.view.editor
      e.setValue('## 输入法    {#sec-ime\n\n## 另一行    {#sec-other}')
      e.setCursor({ line: 0, ch: e.getLine(0).length })
      e.focus()
      return true
    })
    await editorFocused(formatFile)
    await cdp('Input.imeSetComposition', { text: '}', selectionStart: 1, selectionEnd: 1 })
    assert.deepEqual(await evaluate(async () => {
      await new Promise(done => setTimeout(done, 150))
      const e = app.workspace.activeLeaf.view.editor
      e.cm.contentDOM.addEventListener('compositionend', () => e.setCursor({ line: 2, ch: e.getLine(2).length }), { once: true })
      return [e.cm.composing, e.getLine(0)]
    }), [true, '## 输入法    {#sec-ime}'])
    if (commit) await cdp('Input.insertText', { text: commit })
    else await cdp('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
    await until('输入法结束后移动光标，整理了错误的标题', commit => {
      const e = app.workspace.activeLeaf.view.editor
      const first = commit ? '## 输入法 {#sec-ime' + commit : '## 输入法    {#sec-ime'
      return !e.cm.composing && e.getValue() === first + '\n\n## 另一行    {#sec-other}' && e.getCursor().line === 2
    }, commit)
  }
} finally {
  await toggles(originalToggles)
}
const large = scope + '/Large.qmd'
const perf = await evaluate(async large => {
  const source = Array.from({ length: 1500 }, (_, i) => '## 节 ' + i + ' {#sec-item-' + i + '}\n\n正文 **文字**，参见 @sec-item-0 和 $x$。' +
    (i === 0 ? '另见 @tbl-last 和 @eq-last。' : '') + '\n').join('\n') +
    '\n| 组别 |\n|----|\n| 末行样本 |\n\n: 远处的表 {#tbl-last}\n\n$$z = 42$$ {#eq-last}\n'
  const start = performance.now()
  const file = await app.vault.create(large, source)
  while (app.metadataCache.getFileCache(file)?.headings?.length !== 1500) {
    if (performance.now() - start > 15000) throw Error('索引超时')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return { lines: source.split('\n').length, bytes: new TextEncoder().encode(source).byteLength, indexMs: Math.round(performance.now() - start) }
}, large)
await setMode(large, 'preview')
await until('长文没有通过后台解析器完成分页', () => {
  const r = app.workspace.activeLeaf.view.previewMode.renderer
  r.onRender()
  return r.lastText === r.text && r.sections.length >= 3000 &&
    r.sections.some(s => s.start.line === 5996 && s.html.includes('data-qmd-attrs')) &&
    !!r.sizerEl.querySelector('[data-qmd-id="sec-item-0"]')
})
const largeScroll = await hoverReference(large, 'tbl-last')
await until('预览未显示长笔记末尾尚未挂载的表格', scroll => {
  const root = app.workspace.activeLeaf.view.previewMode.renderer.previewEl
  return !root.querySelector('[data-qmd-id="tbl-last"]') && Math.abs(root.scrollTop - scroll) < 1 &&
    document.querySelector('.qmd-reference-preview td')?.textContent === '末行样本'
}, largeScroll)
await moveMouse(1, 1)
await evaluate(() => {
  const root = app.workspace.activeLeaf.view.previewMode.renderer.previewEl
  root.querySelector('[data-qmd-ref="eq-last"]').focus()
  return true
})
await until('键盘选中引用后未预览长笔记末尾的公式', () => {
  const root = app.workspace.activeLeaf.view.previewMode.renderer.previewEl
  const link = root.querySelector('[data-qmd-ref="eq-last"]')
  const card = document.getElementById(link.getAttribute('aria-describedby'))
  return !root.querySelector('[data-qmd-id="eq-last"]') && !!card?.querySelector('mjx-math')?.getAttribute('data-latex')?.includes('z = 42')
})
await setMode(large, 'source')
perf.editMs = await evaluate(() => {
  const editor = app.workspace.activeLeaf.view.editor
  const end = editor.lastLine(), start = performance.now()
  editor.replaceRange('末尾新增', { line: end, ch: 0 })
  return Math.round((performance.now() - start) * 10) / 10
})
const firstSectionLink = '.cm-content a.qmd-reference[href="#sec-item-0"]'
await until('长文编辑器尚未显示引用', selector => !!app.workspace.activeLeaf.view.contentEl.querySelector(selector), firstSectionLink)
await evaluate(selector => {
  const view = app.workspace.activeLeaf.view
  view.editor.replaceRange('\n', { line: 0, ch: 0 })
  view.contentEl.querySelector(selector).click()
  return true
}, firstSectionLink)
await until('长文编辑后立即点击引用未跳到新行', () => app.workspace.activeLeaf.view.editor.getCursor().line === 1)
await until('长文诊断未完成或误报了有效引用', () => document.querySelector('.qmd-diagnostic-status')?.textContent === 'Quarto · 0')
perf.diagnosticsAfterEditMs = await evaluate(async () => {
  const editor = app.workspace.activeLeaf.view.editor, line = editor.lastLine()
  const start = performance.now()
  editor.replaceRange(' @eq-qa-large-missing', { line, ch: editor.getLine(line).length })
  while (document.querySelector('.qmd-diagnostic-status')?.textContent !== 'Quarto · 1') {
    if (performance.now() - start > 6000) throw Error('长文编辑后没有报告缺失引用')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return Math.round(performance.now() - start)
})
const pairFile = book + '/Pair.qmd'
const pairText = ['---', 'lang: zh-CN', '---', '![示例](part/diagram.svg){#fig-before}', '',
  '见 @lst-pair 和 @fig-pair。', '', '~~~{dot}', '//| label: fig-pair', '//| fig-cap: 计算结果', '//| fig-cap-location: top',
  '//| lst-label: lst-pair', '//| lst-cap: 绘图代码', '//| lst-cap-location: bottom', '//| echo: true', '//| code-fold: true',
  'digraph { A -> B }', '~~~', '', '见 @' + otherId + '。'].join('\n')
await evaluate(async (path, text) => { await app.vault.create(path, text); return true }, pairFile, pairText)
await setMode(pairFile, 'preview')
await readerReady(pairFile)
await until('清单标题、图题或正文引用未独立编号', () => {
  const root = app.workspace.activeLeaf.view.contentEl
  const listing = root.querySelector('[data-qmd-id="lst-pair"]')
  const result = root.querySelector('[data-qmd-id="fig-pair"]')
  return listing?.querySelector('details:not([open]) + figcaption')?.textContent.trim() === '代码清单\u00a01: 绘图代码' &&
    !!result?.querySelector('figcaption + .qmd-diagram img') && result.querySelector('figcaption')?.textContent.trim() === '图\u00a02: 计算结果' &&
    root.querySelector('[data-qmd-ref="lst-pair"]')?.textContent === '代码清单\u00a01' && root.querySelector('[data-qmd-ref="fig-pair"]')?.textContent === '图\u00a02'
})
await until('关闭跨项目引用时应提示未解析标签', () => document.querySelector('.qmd-diagnostic-status')?.textContent === 'Quarto · 1')
await evaluate(id => {
  app.workspace.activeLeaf.view.contentEl.querySelector('[data-qmd-ref="' + id + '"]').click()
  return true
}, otherId)
await until('关闭跨项目引用时仍能跳到项目外部', (file, id) => app.workspace.getActiveFile()?.path === file &&
  Array.from(document.querySelectorAll('.notice')).some(el => el.textContent.includes('@' + id)), pairFile, otherId)
await setOptions({ crossProjectReferences: true })
await until('打开跨项目引用后未重新检查标签', () => document.querySelector('.qmd-diagnostic-status')?.textContent === 'Quarto · 0')
await evaluate(id => {
  app.workspace.activeLeaf.view.contentEl.querySelector('[data-qmd-ref="' + id + '"]').click()
  return true
}, otherId)
await until('开启跨项目引用后未跳转到项目外部', path => app.workspace.getActiveFile()?.path === path, scope + '/Other.qmd')
await setOptions({ crossProjectReferences: false })
const lintFile = book + '/part/Diagnostics.qmd'
const lintText = ['## A {#sec-repeat}', '## B {#sec-repeat}', '', '参见 @eq-fix 和 @sec-flow。', '',
  '[@sample:2026; @unknown]', '', '![本地图](fixed.svg)'].join('\n')
await evaluate(async (path, source) => {
  await app.vault.create(path, source)
  return true
}, lintFile, lintText)
await setMode(lintFile, 'preview')
await until('未主动报告文档问题', () => document.querySelector('.qmd-diagnostic-status')?.textContent === 'Quarto · 4')
await evaluate(() => { document.querySelector('.qmd-diagnostic-status').click(); return true })
await until('诊断未列出引用、图像及重复标签的两处定义', () => {
  const rows = Array.from(document.querySelectorAll('.qmd-diagnostic-row'))
  const locations = rows[0]?.querySelectorAll('.qmd-diagnostic-lines button')
  if (rows.length !== 4 || locations?.length !== 2) return false
  const rect = locations[1].getBoundingClientRect()
  return locations[1].contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)) &&
    ['#sec-repeat', '@eq-fix', '@unknown', 'fixed.svg'].every(id => rows.some(row => row.textContent.includes(id)))
})
await evaluate(() => { document.querySelectorAll('.qmd-diagnostic-row .qmd-diagnostic-lines button')[1].click(); return true })
await until('点击第二处定义未从阅读视图跳到正确原稿行', path => {
  const view = app.workspace.activeLeaf.view
  return view.file?.path === path && view.getMode() === 'source' && view.editor.getCursor().line === 1
}, lintFile)
await evaluate((path, source) => {
  const view = app.workspace.activeLeaf.view
  if (view.file.path !== path) return false
  view.editor.setValue(source.replace('B {#sec-repeat}', 'B {#sec-fixed}') + '\n\n$$x$$ {#eq-fix}')
  return true
}, lintFile, lintText)
await until('编辑后侧栏诊断没有更新', () => document.querySelectorAll('.qmd-diagnostic-row').length === 2 &&
  document.querySelector('.qmd-diagnostic-status').textContent === 'Quarto · 2')
await evaluate(async (book, diagram) => {
  await app.vault.create(book + '/part/fixed.svg', diagram)
  const bib = app.vault.getFileByPath(book + '/refs.bib')
  await app.vault.append(bib, '\n@article{unknown, title={Added}}')
  return true
}, book, diagram)
await until('补齐书目及图片后没有自动清除警告', () => !!document.querySelector('.qmd-diagnostic-ok'))
await evaluate(async book => {
  const file = app.vault.getFileByPath(book + '/part/Authoring.qmd')
  await app.vault.process(file, text => text.replace('label: fig-flow', 'label: fig-revised').replace('#sec-flow', '#sec-changed'))
  return true
}, book)
await until('其他章节的标签修改后未重新检查', () => !!document.querySelector('.qmd-diagnostic-message')?.textContent.includes('@sec-flow'))
await evaluate(async book => {
  const { vault, workspace } = app
  const base = book + '/part/'
  await vault.createFolder(base + 'fragments')
  await vault.create(base + 'fragments/start.md', '{{< include end.md >}}')
  await vault.create(base + 'end.md', '## Included {#sec-from-include}\n\n{{< include fragments/start.md >}}')
  const editor = workspace.activeLeaf.view.editor
  editor.setValue(editor.getValue() + '\n\n{{< include fragments/start.md >}}\n\nSee @sec-from-include and @eq-also-missing.')
  return true
}, book)
await until('嵌套 include 没有按主文档目录解析标签', () => document.querySelectorAll('.qmd-diagnostic-row').length === 2 &&
  document.querySelector('.qmd-diagnostic-list')?.textContent.includes('@eq-also-missing'))
await evaluate(async book => {
  const file = app.vault.getFileByPath(book + '/part/end.md')
  await app.vault.modify(file, '## Replaced {#sec-replaced}')
  return true
}, book)
await until('被包含的 Markdown 标签变更后没有更新', () => document.querySelectorAll('.qmd-diagnostic-row').length === 3 &&
  document.querySelector('.qmd-diagnostic-list')?.textContent.includes('@sec-from-include'))
await evaluate(async () => {
  const view = app.workspace.activeLeaf.view
  await view.save()
  await app.vault.append(view.file, '\n\nExternal update @eq-external-edit.')
  return true
})
await until('源码编辑器外的文件修改没有更新诊断', () => !!document.querySelector('.qmd-diagnostic-list')?.textContent.includes('@eq-external-edit'))
await setOptions({ autoDiagnostics: false })
await until('关闭自动诊断后仍展示旧结果', () => !document.querySelector('.qmd-diagnostic-row') && !!document.querySelector('.qmd-diagnostic-state + button'))
await evaluate(() => app.commands.executeCommandById('quarto-adapter:show-diagnostics'))
await until('手动命令未检查当前文档', () => !!document.querySelector('.qmd-diagnostic-message')?.textContent.includes('@sec-flow'))
assert.ok(await evaluate(async () => {
  app.vault.trigger('modify', app.workspace.getActiveFile())
  await new Promise(resolve => setTimeout(resolve, 450))
  return document.querySelectorAll('.qmd-diagnostic-row').length === 4
}), '自动保存清除了刚运行的手动检查')
await setOptions({ autoDiagnostics: true })
await setMode(scope + '/Renamed.md', 'source')
await until('普通 Markdown 显示了 Quarto 诊断', () => !document.querySelector('.qmd-diagnostic-status')?.getBoundingClientRect().width &&
  !document.querySelector('.qmd-diagnostic-file'))
await evaluate(() => { app.workspace.detachLeavesOfType('quarto-document-diagnostics'); return true })
await setMode(study, 'source')
await cli('plugin:reload', 'id=quarto-adapter')
await until('重载后索引未恢复', study => app.metadataCache.getCache(study)?.headings?.[0]?.heading === '方法', study)
assert.equal(await evaluate((study, scope) => app.metadataCache.getBacklinksForFile(app.vault.getFileByPath(scope + '/Renamed.md')).get(study)?.length ?? 0, study, scope), 1)
const languages = await evaluate(async () => {
  const get = Storage.prototype.getItem, system = Object.getOwnPropertyDescriptor(navigator, 'language')
  const id = 'quarto-adapter', results = []
  const reload = async () => { await app.plugins.disablePlugin(id); await app.plugins.enablePlugin(id) }
  let preference, locale
  try {
    Storage.prototype.getItem = function(key) { return key === 'language' ? preference : get.call(this, key) }
    Object.defineProperty(navigator, 'language', { configurable: true, get: () => locale })
    for (const pair of [['en', 'zh-CN'], ['zh', 'en-US'], [null, 'zh-SG'], ['zh-TW', 'zh-CN'], [null, 'fr-FR']]) {
      [preference, locale] = pair
      await reload()
      const names = ['new-qmd', 'go-to-label', 'format-qmd', 'show-diagnostics'].map(key => app.commands.commands[id + ':' + key].name.split(': ').at(-1))
      const tab = app.setting.pluginTabs.find(tab => tab.id === id)
      app.commands.executeCommandById(id + ':new-qmd')
      const form = document.querySelector('form.qmd-new-note')
      results.push([...names, tab.getSettingDefinitions()[0].heading, form.querySelector('button').textContent, form.querySelector('input').placeholder])
      form.closest('.modal').querySelector('.modal-header-button, .modal-close-button').click()
    }
  } finally {
    Storage.prototype.getItem = get
    if (system) Object.defineProperty(navigator, 'language', system)
    else delete navigator.language
    await reload()
  }
  return results
})
const englishUI = ['New Quarto note', 'Go to Quarto label', 'Format current Quarto note', 'Show Quarto document diagnostics', 'Editing', 'Create', 'Research note.qmd']
const chineseUI = ['新建 Quarto 笔记', '跳转到 Quarto 标签', '格式化当前 Quarto 笔记', '显示 Quarto 文档诊断', '编辑', '创建', '研究笔记.qmd']
assert.deepEqual(languages, [englishUI, chineseUI, chineseUI, chineseUI, englishUI])
assert.equal(await cli('dev:errors'), 'No errors captured.')
console.log('已验证文档诊断、中英文界面、设置、阅读编号、悬停与键盘预览、引用跳转、属性面板读写、格式化与撤销、源码高亮、图表布局、短代码、文献补全、原生索引和热重载。', perf)
