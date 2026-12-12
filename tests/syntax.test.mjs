import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inlineParts, parseAttributes } from '../src/inline.ts'
import { dimension, project, textStyle } from '../src/projection.ts'
import { openBlockAttribute, parseDocument, sourceTargets } from '../src/syntax.ts'
import { resolveLanguage } from '../src/language.ts'

const fixture = readFileSync(new URL('./fixtures/Study.qmd', import.meta.url), 'utf8')

test('界面语言优先使用 Obsidian 的选择，再按系统的文字和地区选择简体中文或英文', () => {
  for (const locale of ['zh', 'zh-CN', 'zh_SG', 'zh-Hans', 'zh-Hans-TW', 'zh-TW', 'zh_HK', 'zh-MO', 'zh-Hant-CN'])
    assert.equal(resolveLanguage(locale, 'en-US'), 'zh')
  for (const locale of ['en', 'ja', 'fr'])
    assert.equal(resolveLanguage(locale, 'zh-CN'), 'en')
  for (const preference of [undefined, null, '', 'system', 'auto', 'default'])
    assert.equal(resolveLanguage(preference, 'zh-CN'), 'zh')
  assert.equal(resolveLanguage(undefined, 'zh-Hant'), 'zh')
})

test('阅读编号与前向、重复和省略前缀的引用一致，忽略代码示例、隐藏内容和无标签公式', () => {
  const source = ['---', 'lang: zh-CN', '---', '[@Eq-second; -@eq-first] / @eq-second / @eq-missing.',
    '$$x$$', '```markdown', '$$a$$ {#eq-fake}', '```', '::: {.content-hidden when-format="html"}',
    '$$h$$ {#eq-hidden}', ':::', '$$a$$ {#eq-first}', '$$', '\\begin{aligned}x&=y\\end{aligned}', '$$ {#eq-second}'].join('\r\n')
  const view = project(source)
  assert.deepEqual([...view.doc.numbering.references.keys()], ['eq-first', 'eq-second'])
  assert.deepEqual([...view.text.matchAll(/data-qmd-ref="([^"]+)"[^>]*>([^<]+)</g)].map(m => m.slice(1)),
    [['eq-second', '式\u00a02'], ['eq-first', '1'], ['eq-second', '式\u00a02'], ['eq-missing', '@eq-missing']])
  assert.equal(view.text.split('\n')[4], '$$x$$')
  assert.equal(view.text.split('\n')[6], '$$a$$ {#eq-fake}')
  assert.equal(view.text.split('\n').at(-1), '\\tag{2}$$')
  assert.equal(view.offsets.length, source.split('\r\n').length)
  const changed = project(source.replace('$$x$$', () => '$$x$$ {#eq-new}'))
  assert.match(changed.text, /href="#eq-second">式\u00a03</)
  assert.equal(changed.text.split('\n').at(-1), '\\tag{3}$$')
  const raw = project(source, undefined, undefined, { numberReferences: false })
  assert.match(raw.text, /href="#eq-second">@Eq-second</)
  assert.doesNotMatch(raw.text, /\\tag\{/)
  assert.equal(raw.source, source)
})

test('悬停预览按目标截取阅读内容，保留文档编号，排除隐藏目标和重复标签', () => {
  const source = ['---', 'lang: zh-CN', '---', '## 样本 {#sec-model}', '', '见 @eq-b。', '',
    '$$a$$ {#eq-a}', '', '::: {.callout-note collapse="true"}', '$$', 'b = a + 1', '$$ {#eq-b}', '',
    ': 上表题 {#tbl-above}', '', '| X |', '|---|', '| 1 |', '', ':::', '',
    '| Y |', '|---|', '| 2 |', '', ': 下表题 {#tbl-below}', '', '![样本](p.svg){#fig-data}', '',
    '::: {.content-hidden when-format="html"}', '$$h$$ {#eq-hidden}', ':::', '',
    '$$d$$ {#eq-dup}', '$$e$$ {#eq-dup}'].join('\r\n')
  const view = project(source)
  assert.equal(view.preview('eq-b'), '$$\nb = a + 1\n\\tag{2}$$')
  assert.match(view.preview('sec-model'), /见 <a [^>]*>式\u00a02<\/a>。$/)
  for (const [id, header, value] of [['tbl-above', 'X', '1'], ['tbl-below', 'Y', '2']]) {
    const rows = view.preview(id).split('\n')
    assert.ok(rows[0].startsWith('| ' + header) && rows[0].includes('data-qmd-table-caption='))
    assert.deepEqual(rows.slice(1), ['|---|', '| ' + value + ' |'])
  }
  assert.match(view.preview('fig-data'), /^!\[样本\]\(p.svg\)<span data-qmd-figure=/)
  for (const id of ['eq-hidden', 'eq-dup', 'eq-missing']) assert.equal(view.preview(id), undefined)
  assert.equal(project(source, undefined, undefined, { numberReferences: false }).preview('eq-b'), '$$\nb = a + 1\n$$')
  const disabled = project(source.replace('lang: zh-CN', 'format:\n  html:\n    crossrefs-hover: false'))
  assert.equal(disabled.preview('eq-b'), undefined)
  assert.equal(disabled.doc.numbering.references.get('eq-b').number, '2')
})

test('图、子图、表、定理和章节的标题与引用共用文档的语言和编号设置', () => {
  const text = ['---', 'lang: en', 'number-sections: true', 'crossref:', '  fig-prefix: Fig.', '  fig-title: Illustration',
    '  chapters: true', '---', '# Introduction {#sec-intro}', '## Data {#sec-data}', '::: {#fig-set layout-ncol=2}',
    '', '![First](a.png){#fig-first}', '', '![Second](b.png){#fig-second}', '', 'Pair', ':::',
    '::: {#thm-main}', '## Limit', '', 'Proof here.', ':::', '', '| A |', '|---|', '| B |', '', ': Values {#tbl-data}',
    'See @fig-set, @fig-second, @tbl-data, @thm-main, @sec-data.'].join('\n')
  const view = project(text)
  assert.deepEqual([...view.doc.numbering.references].map(([id, ref]) => [id, ref.number]), [
    ['sec-intro', '1'], ['sec-data', '1.1'], ['fig-set', '1.1'], ['fig-first', '1.1 (a)'], ['fig-second', '1.1 (b)'],
    ['thm-main', '1.1'], ['tbl-data', '1.1']
  ])
  assert.match(view.text, /## 1\.1 Data/)
  assert.match(view.text, /Illustration\u00a01\.1: Pair/)
  assert.match(view.text, /Theorem\u00a01\.1 \(Limit\)/)
  assert.match(view.text, /href="#fig-second">Fig\.\u00a01\.1 \(b\)</)
  assert.equal(view.doc.numbering.references.get('fig-first').caption, '(a) ')
  assert.equal(project('## Data {#sec-data}').doc.numbering.references.get('sec-data').number, '1')
  const figures = project('---\ncrossref:\n  fig-title: Illustration\n---\n![A](a.png){#fig-a}\n\n@fig-a').doc.numbering.references
  assert.equal(figures.get('fig-a').caption, 'Illustration\u00a01: ')
  assert.equal(figures.get('fig-a').prefix, 'Figure')
  const tabs = project('::: {.panel-tabset}\n## Tab\n### Topic {#sec-inside}\n:::\n\n## After {#sec-after}').doc.numbering.references
  assert.equal(tabs.get('sec-inside').number, '0.1')
  assert.equal(tabs.get('sec-after').number, '1')
})

test('标题保留名称里的井号和转义花括号，带下划线的标题也显示章节编号', () => {
  const source = ['---', 'number-sections: true', '---', '# C# {#sec-csharp}', '',
    '语法 {#sec-syntax}', '---', '', '## C# ##', '', '## 示例 \\{#sec-example}'].join('\n')
  const view = project(source)
  assert.equal(view.doc.targets.get('sec-csharp')[0].title, 'C#')
  assert.equal(view.doc.headings.get(8).text, 'C#')
  assert.equal(view.doc.targets.has('sec-example'), false)
  assert.match(view.text, /^1\.1 语法<span /m)
  assert.equal(view.doc.numbering.references.get('sec-syntax').number, '1.1')
  assert.equal(view.text.split('\n').length, view.lines.length)
})

test('隐藏内容、提示框和页签的一级标题不引入额外的章节层级', () => {
  for (const block of ['.content-hidden when-format="html"', '.callout-note', '.panel-tabset']) {
    const view = project(['::: {' + block + '}', '# Title', '', 'Body', ':::', '', '## Start {#sec-start}'].join('\n'))
    assert.equal(view.doc.numbering.references.get('sec-start').number, '1', block)
  }
  const preface = project('# 前言 {.unnumbered}\n\n## 方法 {#sec-methods}')
  assert.equal(preface.doc.numbering.references.get('sec-methods').number, '0.1')
})

test('省略交叉引用前缀时保留单词尾部和转义的连字符', () => {
  const view = project('## Test {#sec-a}\n\nword-@sec-a \\-@sec-a -@sec-a')
  assert.equal(view.text.split('\n').at(-1).replace(/<[^>]+>/g, ''), 'word-Section\u00a01 \\-Section\u00a01 1')
})

test('章节编号使用安全整数偏移，并在上级章节切换时重置子章节', () => {
  const view = project([
    '---', 'number-sections: true', 'number-offset: [2, 3, "9", 1.5, 9007199254740992, -1]', '---',
    '# First {#sec-first}', '## Topic {#sec-topic}', '### Detail {#sec-detail}',
    '#### Step {#sec-step}', '##### Item {#sec-item}', '###### Remark {#sec-remark}',
    '# Second {#sec-second}', '## Next {#sec-next}'
  ].join('\n'))
  const numbers = ['3', '3.4', '3.4.1', '3.4.1.1', '3.4.1.1.1', '3.4.1.1.1.0', '4', '4.4']
  assert.deepEqual([...view.doc.numbering.headings.values()], numbers)
  assert.deepEqual([...view.doc.numbering.references.values()].map(ref => ref.number), numbers)
})

test('保留作者指定的公式编号，并忽略 TeX 注释中的编号', () => {
  const source = ['$$a=b\\tag{S1}$$ {#eq-special}', '', '$$', 'x=y % \\tag{example}', '$$ {#eq-next}', '', '@eq-special @eq-next'].join('\n')
  const view = project(source)
  assert.equal(view.text.split('\n')[0], '$$a=b\\tag{S1}$$')
  assert.equal(view.text.split('\n')[4], '\\tag{2}$$')
  assert.match(view.text, /href="#eq-special">Equation\u00a0S1</)
  assert.match(view.text, /href="#eq-next">Equation\u00a02</)
})

test('阅读设置提供默认值，文档和代码单元显式指定的选项仍然生效', () => {
  const prefs = { numberReferences: true, foldCode: true, zoomImages: true }
  const source = ['```{r}', '#| include: false', '#| label: fig-hidden', '#| fig-cap: Hidden', 'hidden()', '```',
    '![A](a.png){#fig-a}', '@fig-a'].join('\n')
  const view = project(source, undefined, undefined, prefs)
  assert.equal(view.doc.defaults['code-fold'], true)
  assert.equal(view.doc.defaults.lightbox, true)
  assert.doesNotMatch(view.text, /hidden\(\)|Hidden/)
  assert.match(view.text, /Figure\u00a01</)
  const overridden = project('---\nformat:\n  html:\n    code-fold: false\n    lightbox: false\ncrossref: false\n---\n' + source, undefined, undefined, prefs)
  assert.equal(overridden.doc.defaults['code-fold'], false)
  assert.equal(overridden.doc.defaults.lightbox, false)
  assert.match(overridden.text, /href="#fig-a">@fig-a</)
})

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
  assert.equal(lines[22], '\\tag{1}$$')
  assert.match(lines[8], /^> \[!note\]- /)
  assert.match(lines[12], /data-qmd-ref="sec-methods"/)
  assert.match(lines[26], /^```qmd-cell-26-r-[a-z0-9]+$/)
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

test('交叉引用和上下标保留 Unicode 边界、嵌套标记和原文位置', () => {
  const source = [
    '𠮷@fig-letter', 'e\u0301@fig-mark', '.@fig-dot', '@@fig-double', '🧪@fig-emoji',
    '`@fig-code`@fig-after', '``x` @fig-hidden``', '$x\\$ @fig-math$', '^^@fig-inside^', 'H~2~', 'x^3^'
  ].join(' ')
  const expected = ['@fig-emoji', '@fig-after', '@fig-inside', '~2~', '^3^']
  const parts = inlineParts(source, new Map())
  assert.deepEqual(parts.map(({ from, to }) => [from, source.slice(from, to)]), expected.map(value => [source.indexOf(value), value]))
})

test('跨行属性和显示公式按反斜杠与美元符号的位置解析', () => {
  const line = '## 🧪 标题 {#sec-a'
  assert.equal(openBlockAttribute(line), line.indexOf('{'))
  assert.equal(openBlockAttribute('## 标题 \\{#escaped'), -1)
  assert.equal(openBlockAttribute('::: ${#expression'), -1)
  const doc = parseDocument(['$$', 'x\\$$ {#eq-escaped}', 'x\\\\$$ {#eq-end}', '$$y\\\\$$ {#eq-inline}', '# Next'].join('\n'))
  assert.equal(doc.targets.has('eq-escaped'), false)
  assert.equal(doc.targets.get('eq-end')[0].line, 0)
  assert.equal(doc.targets.get('eq-inline')[0].line, 3)
  assert.equal(doc.headings.get(4).text, 'Next')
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

test('没有书目时也保留 HTML 链接、代码和跨行示例内的引用原文', () => {
  const lines = ['<a href="p">@fig-link</a> <CODE>@fig-code</code>', '', '示例 `开始', '@fig-example`，<!-- 注释',
    '@fig-comment --> 见 @fig-real。', '', '[跨行链接', '@fig-text](url)']
  const view = project(lines.join('\r\n'))
  assert.deepEqual(view.text.split('\n').map(line => line.replace(/<a class="qmd-reference"[^>]*>([^<]+)<\/a>/g, '$1')), lines)
  assert.deepEqual([...view.text.matchAll(/data-qmd-ref="([^"]+)"/g)].map(match => match[1]), ['fig-real'])
})

test('图表标题、属性、嵌套页签与原生任务列表', () => {
  const text = '::: {.panel-tabset}\n## One\n- [ ] task\n## Two\n\n| a |\n|---|\n| 2 |\n\n: Results {#tbl-values}\n:::'
  const view = project(text)
  assert.equal(view.doc.targets.get('tbl-values')[0].line, 9)
  assert.equal(view.doc.tableCaptions.get(9), 'Results')
  assert.match(view.text, /^> - \[ \] task$/m)
  assert.match(view.text, /data-qmd-table-caption="9"/)
})

test('代码清单的属性顺序、引擎旧式命名与单行公式', () => {
  const source = '~~~{#lst-a .python lst-cap="例子"}\nprint(1)\n~~~\n```{r, fig-old, echo=FALSE}\nplot(x)\n```\n$$a=b$$ {#eq-one}\n\n@eq-one'
  const view = project(source)
  assert.equal(view.doc.targets.get('lst-a')[0].title, '例子')
  assert.equal(view.doc.targets.get('fig-old')[0].line, 3)
  assert.equal(view.text.split('\n')[6], '$$a=b\\tag{1}$$')
  assert.match(view.text, /qmd-cell-0-python/)
})

test('代码清单和计算结果分别编号、预览并遵守显示选项', () => {
  const source = ['![First](one.svg){#fig-one}', '', '@lst-fit and @fig-fit.', '',
    '~~~{r}', '#| label: fig-fit', '#| fig-cap: Fit', '#| lst-label: lst-fit', '#| lst-cap: Code', 'plot(x)', '~~~',
    '', '~~~{#lst-next .python lst-cap="Next"}', 'x = 1', '~~~'].join('\n')
  const view = project(source)
  assert.deepEqual([...view.doc.numbering.references.values()].map(ref => ref.title),
    ['Figure\u00a01', 'Listing\u00a01', 'Figure\u00a02', 'Listing\u00a02'])
  assert.match(view.text, /href="#lst-fit">Listing\u00a01<\/a> and .*href="#fig-fit">Figure\u00a02</)
  for (const id of ['lst-fit', 'fig-fit']) assert.match(view.preview(id), /plot\(x\)/)
  const hidden = project(source.replace('plot(x)', '#| include: false\nplot(x)'))
  assert.equal(hidden.doc.numbering.references.get('lst-next').number, '1')
  for (const id of ['lst-fit', 'fig-fit']) assert.equal(hidden.preview(id), undefined)
  const output = project(source.replace('plot(x)', '#| echo: false\nplot(x)'))
  assert.equal(output.preview('lst-fit'), undefined)
  assert.equal(output.doc.numbering.references.get('fig-fit').number, '2')
  assert.equal(output.doc.numbering.references.get('lst-next').number, '1')
  const raw = project(source, undefined, undefined, { numberReferences: false })
  assert.match(raw.text, /href="#lst-fit">@lst-fit<\/a> and .*href="#fig-fit">@fig-fit</)
})

test('同一行上的属性修改会使阅读视图刷新', () => {
  for (const source of ['![A](a.png){#fig-x width=40%}', '# Title {#sec-a .smallcaps}', '::: {.callout-tip icon=false}\nbody\n:::']) {
    const changed = source.replace('40%', '70%').replace('.smallcaps', '.underline').replace('icon=false', 'icon=true')
    assert.notEqual(project(source).text, project(changed).text)
  }
  assert.equal(textStyle(parseAttributes('{style="color: red; position:fixed; background-color:url(a)"}')), 'color:red')
})

test('动态子图回到生成它的单元，显式标签优先，固定数量的子图不越界', () => {
  const doc = parseDocument(['~~~{r}', '#| label: fig-group', '#| fig-subcap: true', '~~~',
    '![显式](a.svg){#fig-group-1}', '~~~{r}', '#| label: fig-pair', '#| fig-subcap: [A, B]', '~~~'].join('\n'))
  const lines = id => sourceTargets(doc.targets, id).map(target => target.line)
  assert.deepEqual(lines('fig-group-1'), [4])
  assert.deepEqual(lines('fig-group-2'), [0])
  assert.deepEqual(lines('fig-pair-2'), [5])
  assert.deepEqual(lines('fig-pair-3'), [])
})

test('图形单元解析各自的 YAML 选项，首字母大写的引用指向原标签', () => {
  const view = project([
    '---', 'crossref:', '  custom:', '    - key: mov', '---',
    '```{mermaid}', '%%| label: fig-flow', '%%| fig-cap: >-', '%%|   Two stage', '%%|   process', 'flowchart LR', 'A-->B', '```',
    '```{dot}', '//| label: fig-dot', 'digraph { A -> B }', '//| label: fig-late', '```',
    '[-@Fig-flow; @Fig-dot] @Mov-Intro [@Author2024]', '```{.mermaid}', 'flowchart TD', '```'
  ].join('\n'))
  assert.equal(view.doc.targets.get('fig-flow')[0].title, 'Two stage process')
  assert.equal(view.doc.cells.get(5).bodyStart, 10)
  assert.equal(view.doc.cells.get(13).diagram, 'dot')
  assert.equal(view.doc.cells.get(19).diagram, undefined)
  assert.equal(view.doc.targets.has('fig-late'), false)
  assert.match(view.text, /data-qmd-ref="fig-flow" href="#fig-flow">1<\/a>, <a[^>]+>Figure\u00a02</)
  assert.match(view.text, /data-qmd-ref="mov-Intro"/)
  assert.match(view.text, /\[@Author2024\]/)
})

test('在正文展开静态短代码，保留源稿行数、转义和运行时短代码', () => {
  const source = [
    '---', 'params:', '  label: "A & B"', '---',
    '{{< meta params.label >}} {{< var item.name >}} {{< kbd Ctrl+S >}}',
    '{{{< kbd Esc >}}} `{{< kbd Tab >}}` {{< env HOME >}} {{< extension @fig-x >}}',
    '{{< video "media/a b.mp4"', 'title="本地演示"', '>}}', '{{< pagebreak >}}',
    '```{.markdown shortcodes=false}', '{{< kbd Ctrl+S >}}', '```'
  ].join('\r\n')
  const view = project(source, { metadata: {}, variables: { item: { name: '变量' } }, bibliographies: [] })
  const lines = view.text.split('\n')
  assert.equal(lines.length, source.split('\r\n').length)
  assert.match(lines[4], /A &amp; B.*变量.*<kbd[^>]*>Ctrl\+S<\/kbd>/)
  assert.match(lines[5], /\{\{&lt; kbd Esc &gt;\}\}/)
  assert.match(lines[5], /`\{\{< kbd Tab >\}\}`/)
  assert.doesNotMatch(lines[5], /data-qmd-ref/)
  assert.match(lines[6], /data-qmd-resource="media\/a b.mp4".*>本地演示</)
  assert.deepEqual(lines.slice(7, 9), ['', ''])
  assert.match(lines[9], /role="separator"/)
  assert.equal(lines[11], '{{< kbd Ctrl+S >}}')
  assert.equal(view.source, source)
})

test('阅读视图识别嵌套 HTML 和元数据条件，未知配置保留说明', () => {
  const source = [
    '---', 'params:', '  draft: true', '---', '::: {.content-visible when-format="html"}',
    '[公开]{.content-hidden when-meta="params.draft"} [草稿]{.content-visible when-meta="params.draft"}',
    '::: {.content-visible unless-format="html"}', '打印版', ':::', ':::',
    '::: {.content-hidden when-profile="dev"}', '部署相关', ':::'
  ].join('\n')
  const view = project(source)
  assert.match(view.text, /草稿/)
  assert.doesNotMatch(view.text, /公开|打印版/)
  assert.match(view.text, /Hide when · when-profile=dev/)
  assert.equal(view.doc.divs.size, 3)
  assert.equal(view.text.split('\n').length, source.split('\n').length)
})

test('普通花括号和转义示例保留原文，行内代码可附加属性和原始格式', () => {
  const source = ['普通文本 {#not-an-anchor}', '\\[示例]{#not-a-span}', '`@fig-raw`{#snippet .mark}',
    '换行 `<br>`{=html}', '![图][plot]{#fig-plot}', '', '[plot]: diagram.svg'].join('\n')
  const view = project(source)
  assert.deepEqual([...view.doc.targets.keys()], ['snippet', 'fig-plot'])
  assert.equal(view.text.split('\n')[0], '普通文本 {#not-an-anchor}')
  assert.match(view.text, /`@fig-raw`<span data-qmd-link-attrs/)
  assert.match(view.text, /`<br>`<small class="qmd-raw-format">html<\/small>/)
  assert.doesNotMatch(view.text, /data-qmd-ref=/)
})

test('独立文件嵌入、图形与书目路径使用当前文档和最近项目', () => {
  const context = { metadata: { format: { html: { 'code-fold': true } } }, variables: {}, root: 'Book', bibliographies: ['Book/refs.bib'] }
  const source = ['---', 'format: html', 'bibliography: local.yaml', '---', '{{< include ../piece.qmd >}}',
    '{{< video /clips/demo.mp4 >}}', '{{< embed ../notebook.ipynb#cell >}}',
    '```{dot}', '//| file: /diagrams/flow.dot', '```'].join('\n')
  const view = project(source, context, 'Book/part/note.qmd')
  assert.equal(view.doc.defaults['code-fold'], true)
  assert.deepEqual(view.doc.bibliographies, ['Book/part/local.yaml'])
  assert.deepEqual([...view.diagramFiles], ['Book/diagrams/flow.dot'])
  assert.match(view.text, /!\[\[\/Book\/piece.qmd\]\]/)
  assert.match(view.text, /!\[\[\/Book\/clips\/demo.mp4\]\]/)
  assert.match(view.text, /data-qmd-resource="..\/notebook.ipynb#cell"/)
})

test('短代码按库内路径嵌入带空格的文件，编码后的特殊字符不会改变行数或嵌入边界', () => {
  const source = ['{{< include ../my%20note.qmd >}}', '{{< video a%20clip.mp4 >}}',
    '{{< include break%0Aline.md >}}', '{{< include a%5D%5D.md >}}', '{{< video https://example.org/v.mp4 >}}']
  const lines = project(source.join('\n'), undefined, 'part/note.qmd').text.split('\n')
  assert.equal(lines.length, source.length)
  assert.deepEqual(lines.slice(0, 2), ['![[/my note.qmd]]', '![[/part/a clip.mp4]]'])
  for (const line of lines.slice(2)) assert.match(line, /^<a class="qmd-resource"/)
})

test('书目路径遵循文档声明及 HTML 格式选项，在需要时继承项目书目', () => {
  const context = { metadata: {}, variables: {}, root: 'Book', bibliographies: ['Book/refs.bib', 'Book/part/shared.yaml'] }
  const libraries = yaml => parseDocument('---\n' + yaml + '\n---', context, 'Book/part/note.qmd').bibliographies
  assert.deepEqual(libraries('title: Example'), context.bibliographies)
  assert.deepEqual(libraries('bibliography: [local.json, ../local.bib]'), ['Book/part/local.json', 'Book/local.bib'])
  assert.deepEqual(libraries("bibliography: 'resources\\refs.bib'"), ['Book/part/resources/refs.bib'])
  assert.deepEqual(libraries('bibliography: []'), [])
  assert.deepEqual(libraries('bibliography: local.bib\nformat:\n  html:\n    bibliography: html.yaml'),
    [...context.bibliographies, 'Book/part/local.bib', 'Book/part/html.yaml'])
})
