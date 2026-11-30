import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inlineParts, parseAttributes } from '../src/inline.ts'
import { dimension, project, textStyle } from '../src/projection.ts'
import { parseDocument } from '../src/syntax.ts'

const fixture = readFileSync(new URL('./fixtures/Study.qmd', import.meta.url), 'utf8')

test('保留原始行号，识别章节、插图、公式和计算单元', () => {
  const doc = parseDocument(fixture)
  for (const [id, line, title] of [
    ['sec-methods', 4, '方法'], ['fig-curve', 18, '样本分布'], ['eq-square', 20, '公式'], ['fig-plot', 26, '模拟结果']
  ]) {
    assert.equal(doc.targets.get(id)?.[0].line, line)
    assert.equal(doc.targets.get(id)?.[0].title, title)
  }
  assert.equal(doc.divs.get(8).titleLine, 10)
  assert.equal(doc.divs.get(8).end, 16)
  assert.equal(doc.cells.get(26).language, 'r')
})

test('展示文本保留行数和原始 CRLF 偏移，代码保持静态', () => {
  const source = fixture.replace(/\r?\n/g, '\r\n')
  const view = project(source)
  assert.equal(view.source, source)
  const lines = view.text.split('\n')
  assert.equal(lines.length, source.split('\r\n').length)
  assert.equal(lines[22], '$$')
  assert.match(lines[8], /^> \[!note\]- /)
  assert.match(lines[12], /data-qmd-ref="sec-methods"/)
  assert.equal(lines[26], '```qmd-cell-26-r')
  assert.equal(lines[27], '#| label: fig-plot')
  assert.equal(source.slice(view.offsets[26], view.offsets[27] - 2), '```{r}')
})

test('多层围栏、引用、代码中的伪标签和未结束的围栏', () => {
  const text = [
    ':::: {.callout-tip}', '## 标题', '::: {#thm-real}', '内容', ':::',
    '````markdown', '```{r}', '#| label: fig-fake', '```', '::: {.callout-tip}', '````', '::::',
    '~~~{python}', '#| label: fig-last', 'x = "@fig-fake"', ':::'
  ].join('\n')
  const view = project(text)
  assert.deepEqual([...view.doc.targets.keys()].sort(), ['thm-real', 'fig-last', '标题'].sort())
  assert.equal(view.doc.roots.length, 1)
  assert.deepEqual(view.doc.roots[0].children.map(b => b.kind), ['theorem'])
  assert.match(view.text.split('\n')[7], /^> #\| label: fig-fake$/)
  assert.equal(view.doc.cells.get(12).end, 16)
  assert.equal(project('::: {.callout-tip}\nunfinished').text, '::: {.callout-tip}\nunfinished')
})

test('行内属性、上标、下标和交叉引用保留代码、公式、引用键与地址', () => {
  const source = '`@fig-no` $@eq-no$ me@example.org @Smith2024 \\@fig-raw [链接](paper.qmd#sec-a){#lnk .smallcaps} [术语]{#term .underline} H~2~O x^2^ @term @fig-ok'
  const view = project(source)
  assert.equal(view.doc.targets.get('lnk').length, 1)
  assert.equal(view.doc.targets.get('term').length, 1)
  assert.equal((view.text.match(/data-qmd-ref=/g) ?? []).length, 2)
  assert.match(view.text, /<sub>2<\/sub>O x<sup>2<\/sup>/)
  assert.match(view.text, /data-qmd-link-attrs=/)
  assert.match(view.text, /class="qmd-underline"/)
  assert.match(view.text, /me@example.org @Smith2024/)
  assert.deepEqual(inlineParts('[@Smith2024, p. 4] `@fig-hide` $@fig-hide$', new Map()), [])
})

test('宽度、引号与非法属性', () => {
  const a = parseAttributes('{#fig-one .column width="47%" title=\'a b\' -}')
  assert.equal(a.id, 'fig-one')
  assert.deepEqual(a.classes, ['column', 'unnumbered'])
  assert.equal(a.values.title, 'a b')
  assert.equal(parseAttributes('{#ok standalone}'), null)
  assert.equal(parseAttributes('{.x"bad}'), null)
  assert.equal(dimension('800'), '800px')
  assert.equal(dimension('20%; color:red'), undefined)
})

test('自动标题、重复标签和多处同名目标', () => {
  const doc = parseDocument('# 1. 研究 方法\n## 研究 方法\n## 研究 方法\n# A {#alias}\n# B {#alias}')
  assert.deepEqual([...doc.targets.keys()], ['研究-方法', '研究-方法-1', '研究-方法-2', 'alias'])
  assert.deepEqual(doc.targets.get('alias').map(x => x.line), [3, 4])
})

test('YAML、代码示例、原始 HTML 与注释中的语法保持原文', () => {
  const text = '---\ntitle: "@fig-unsafe"\n---\n<!--\n# dummy {#sec-comment}\n-->\n<pre>\n::: {.callout-warning}\n@fig-test\n</pre>\n    @fig-indented\n```\n@fig-literal\n```'
  const view = project(text)
  assert.equal(view.text, text)
  assert.equal(view.doc.targets.size, 0)
  assert.match(project('---\n\n# Heading').text, /# Heading/)
})

test('图表标题、属性、嵌套页签与原生任务列表', () => {
  const text = '::: {.panel-tabset}\n## One\n- [ ] task\n## Two\n\n| a |\n|---|\n| 2 |\n\n: Results {#tbl-values}\n:::'
  const view = project(text)
  assert.equal(view.doc.targets.get('tbl-values')[0].line, 9)
  assert.equal(view.doc.tableCaptions.get(9), 'Results')
  assert.match(view.text, /^> - \[ \] task$/m)
  assert.match(view.text, /class="qmd-table-caption"/)
})

test('代码清单的属性顺序、引擎旧式命名与单行公式', () => {
  const source = '~~~{#lst-a .python lst-cap="例子"}\nprint(1)\n~~~\n```{r, fig-old, echo=FALSE}\nplot(x)\n```\n$$a=b$$ {#eq-one}\n\n@eq-one'
  const view = project(source)
  assert.equal(view.doc.targets.get('lst-a')[0].title, '例子')
  assert.equal(view.doc.targets.get('fig-old')[0].line, 3)
  assert.equal(view.text.split('\n')[6], '$$a=b$$')
  assert.match(view.text, /qmd-cell-0-python/)
})

test('同一行上的属性修改会使阅读视图刷新', () => {
  for (const source of ['![A](a.png){#fig-x width=40%}', '# Title {#sec-a .smallcaps}', '::: {.callout-tip icon=false}\nbody\n:::']) {
    const changed = source.replace('40%', '70%').replace('.smallcaps', '.underline').replace('icon=false', 'icon=true')
    assert.notEqual(project(source).text, project(changed).text)
  }
  assert.equal(textStyle(parseAttributes('{style="color: red; position:fixed; background-color:url(a)"}')), 'color:red')
})
