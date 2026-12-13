import assert from 'node:assert/strict'
import test from 'node:test'
import { Bibliographies } from '../src/citations.ts'
import { lintInputs, resolveLint } from '../src/lint.ts'
import { parseDocument } from '../src/syntax.ts'

const path = 'book/chapters/test.qmd'
const context = { root: 'book', metadata: {}, variables: {}, bibliographies: [] }
const scan = lines => lintInputs(parseDocument(lines.join('\r\n'), context, path), path)
const no = () => false

test('报告缺失引用及重复定义的原稿行，尊重引用前缀大小写和明确声明的文献库', () => {
  const inputs = scan(['---', 'crossref:', '  custom: [{key: mov}]', '---',
    '参见 @Eq-ok、@eq-lost 和 @Mov-lost。另见 [@Smith:2024; @missing]。',
    '$$', 'x=1', '$$ {#eq-ok}', '', '$$x=2$$ {#eq-ok}', '',
    '::: {#thm-a}', ':::', '::: {#thm-a}', ':::'])
  const sources = [{ path: 'refs.json', entries: new Map([['Smith:2024', '']]) }]
  const results = resolveLint(inputs, sources, id => id === 'mov-lost', no)
  assert.deepEqual(results.map(({ kind, value, lines }) => [kind, value, lines]), [
    ['reference', 'eq-lost', [4]], ['citation', 'missing', [4]],
    ['duplicate', 'eq-ok', [7, 9]], ['duplicate', 'thm-a', [11, 13]]
  ])
  assert.ok(!resolveLint(inputs, [...sources, { path: 'unreadable.bib' }], no, no).some(issue => issue.kind === 'citation'))
  assert.ok(!resolveLint(inputs, [], no, no).some(issue => issue.kind === 'citation'))
})

test('识别行内图像、引用式图像、嵌套链接、根路径和 Obsidian 图片嵌入', () => {
  const inputs = scan(['![一](../figs/a%20b.png "标题") 和 [![二](</figs/round (1).svg>)](index.html)',
    '![三][REF]、![REF][] 和 ![REF]。![[p.png|80]] ![[Note#heading]]', '',
    '[ref]: ../figs/c.png', '', '![X][absent]', '![远程](https://example.org/i.png) ![锚点](#somewhere)',
    '![外部](../../../../outside.png) ![手稿]({{< var path >}})', '![动态](`r filename`)',
    '![空格](my figure.png "图片说明")'])
  assert.deepEqual([...inputs.images.keys()], ['book/figs/a b.png', 'book/figs/round (1).svg', 'book/chapters/my figure.png', 'book/figs/c.png'])
  assert.deepEqual([...inputs.wikiImages.keys()], ['p.png'])
  const issues = resolveLint(inputs, [], no, (id, wiki) => wiki || id !== 'book/figs/c.png')
  assert.deepEqual(issues.map(({ kind, value, lines }) => [kind, value, lines]), [
    ['image', 'book/figs/c.png', [1]], ['image-label', 'absent', [5]]
  ])
})

test('图片路径中的百分号无法解码时保留原文件名', () => {
  const inputs = scan(['![进度](../figs/100%.png)'])
  assert.deepEqual([...inputs.images.keys()], ['book/figs/100%.png'])
})

test('代码围栏和软换行中的示例、公式、注释、网址、转义和属性值不触发诊断', () => {
  const inputs = scan(['---', 'title: "@unused"', '---', '# 章节 {#sec-main title="@fake"}', '',
    'a@b.com \\@escaped https://example.org/@user 和 `示例', '@fig-code ![假图](fake.png)`。',
    '文字 <!-- ![假图](fake.png)', '@missing --> $x @eq-math$ {{< var @param >}}', '',
    '> - ```{python}', '>   @fig-no', '>   ![a](b.png)', '>   ```', '',
    '~~~~markdown', '```{r}', '@fig-no', '```', '~~~~', '',
    '[描述 @eq-real]{title="@fig-no"}', '', '[@someone](https://x/@fake)'])
  assert.deepEqual([...inputs.references.keys()], ['eq-real'])
  assert.deepEqual([...inputs.citations.keys()], ['someone'])
  assert.equal(inputs.images.size, 0)
  assert.deepEqual(inputs.issues, [])
})

test('忽略 HTML 行内代码及禁用短代码的围栏，同时检查链接内的图片和启用的文件引用', () => {
  const inputs = scan(['示例 <CODE>@fig-example ![](example.png)</code> 和 <a href="p"><img src="real.png"></a>',
    '~~~{.markdown shortcodes=false}', '{{< include example.md >}}', '~~~',
    '~~~{r}', '#| shortcodes: false', '{{< include example.R >}}', '~~~',
    '~~~{r}', '{{< include real.R >}}', '~~~', '详见 {{< include my%20note.md >}}。'])
  assert.deepEqual([...inputs.references], [])
  assert.deepEqual([...inputs.images.keys()], ['book/chapters/real.png'])
  assert.deepEqual([...inputs.resources.keys()], ['book/chapters/real.R', 'book/chapters/my note.md'])
})

test('区分 YAML、代码、公式和嵌套 Div 的结构问题，并定位原始行', () => {
  assert.deepEqual(scan(['\uFEFF---', 'title: A', 'title: B', '...']).issues, [
    { kind: 'yaml', value: 'DUPLICATE_KEY', lines: [2] }
  ])
  assert.deepEqual(scan(['---', 'title: "@fake"']).issues.map(i => i.kind), ['unclosed-yaml'])
  assert.deepEqual(scan(['```{r}', '#| echo: yes', '#| echo: no', 'x', '```']).issues, [
    { kind: 'yaml', value: 'DUPLICATE_KEY', lines: [2] }
  ])
  assert.deepEqual(scan(['::: {.callout-note}', ':::: {.panel-tabset}', '::::', '$$', 'x']).issues.map(i => [i.kind, i.lines]), [
    ['unclosed-div', [0]], ['unclosed-math', [3]]
  ])
  assert.deepEqual(scan(['> ~~~~', '> ~~~']).issues.map(i => [i.kind, i.lines]), [['unclosed-code', [0]]])
  assert.deepEqual(scan(['```inline```', '', '~~~~', '~~~', '~~~~~']).issues, [])
})

test('引用块中定义的章节、公式与代码单元可被引用，代码示例中的标签保持字面含义', () => {
  const inputs = scan(['见 @sec-quoted、@eq-quoted、@lst-quoted 和 @fig-quoted。', '',
    '> ## 章节 {#sec-quoted title="@not-a-citation"}', '>', '> $$', '> x @eq-math', '> $$ {#eq-quoted}', '>',
    '> ~~~{#lst-quoted .python lst-cap="计算"}', '> x', '> ~~~', '>',
    '> ~~~{r}', '> #| label: fig-quoted', '> #| fig-cap: Results', '> x', '> ~~~', '',
    '> ~~~~markdown', '> ## 示例 {#sec-quoted}', '> ~~~~', '', '$$x$$ {#eq-quoted}'])
  assert.deepEqual([...inputs.references], [])
  assert.deepEqual([...inputs.citations], [])
  assert.deepEqual(inputs.issues.map(({ kind, value, lines }) => [kind, value, lines]), [['duplicate', 'eq-quoted', [6, 22]]])
})

test('文献诊断和补全共用缓存，书库不完整时仍可补全能读取的条目', async () => {
  const file = { path }
  const source = new Map([
    ['refs.bib', '\uFEFF@book{A, title={First}}\n@book{B, title={Second}}'],
    ['refs.json', '\uFEFF[{"id":"C","title":"Third"}]'],
    ['refs.yaml', 'references:\n  - id: D\n    title: Fourth']
  ])
  const files = new Map([...source.keys()].map(path => [path, { path, stat: { mtime: 1, size: 100 } }]))
  let reads = 0
  let failNextRead = false
  const libraries = new Bibliographies({ getFileByPath: path => files.get(path), cachedRead: async file => {
    reads++
    if (failNextRead) { failNextRead = false; throw Error('Read interrupted') }
    return source.get(file.path)
  } })
  const doc = parseDocument('---\nbibliography: [refs.bib, refs.json, refs.yaml]\nreferences: [{id: E}]\n---\n\n[@A; @B; @C; @D; @E; @F]')
  const inputs = lintInputs(doc, path)
  const check = async () => resolveLint(inputs, await libraries.sources(doc, file), no, no)
  assert.deepEqual((await check()).map(issue => issue.value), ['F'])
  assert.equal((await libraries.suggestions(doc, file, '', 40)).length, 5)
  assert.equal(reads, 3)
  source.set('refs.bib', '@book{F, title={Present}}\n@book{Broken,')
  libraries.invalidate(files.get('refs.bib'))
  assert.deepEqual((await check()).map(issue => [issue.kind, issue.value]), [['bibliography', 'refs.bib']])
  assert.ok((await libraries.suggestions(doc, file, 'F', 1)).some(item => item.id === 'F'))
  assert.equal(reads, 4)
  const remote = parseDocument('---\nbibliography: https://example.org/data.bib\n---\n[@key]')
  assert.deepEqual((await libraries.sources(remote, file)).map(s => s.path), ['https://example.org/data.bib'])
  assert.equal(reads, 4)
  libraries.invalidate(files.get('refs.json'))
  failNextRead = true
  assert.deepEqual((await check()).map(issue => issue.value), ['refs.bib', 'refs.json'])
  assert.deepEqual((await check()).map(issue => issue.value), ['refs.bib'])
})

test('列表和脚注的续段检查引用和图片，并保留嵌套标签、围栏及缩进代码的边界', () => {
  const inputs = scan(['A heading {#sec-set}', '--------------------', '',
    '- Main', '', '    Text @eq-lost and ![](missing.svg).', '', '        @eq-code ![](code.svg)', '',
    '  ### Within list {#sec-deep}', '', '  $$', '  a = 1', '  $$ {#eq-list}', '',
    '  ~~~{#lst-nest .r lst-cap="Sample"}', '  @fig-code', '  ~~~', '',
    '[^note]: First paragraph.', '', '    Footnote @fig-foot.', '', 'See [^note], @sec-set, @sec-deep, @eq-list and @lst-nest.'])
  assert.deepEqual(resolveLint(inputs, [], no, no).map(({ kind, value, lines }) => [kind, value, lines]), [
    ['reference', 'eq-lost', [5]], ['image', 'book/chapters/missing.svg', [5]], ['reference', 'fig-foot', [21]]
  ])
  assert.deepEqual(scan(['- Test', '', '  > ~~~', '  > value']).issues, [{ kind: 'unclosed-code', value: undefined, lines: [2] }])
})

test('区分示例序号、普通标题和文献键，检查 nocite 与多行图注的原稿行', () => {
  const inputs = scan(['---', 'nocite: |', '  @* @First', '  @Second', 'title: "@metadata"', '---',
    '# Smith', '', '(@ex)  An example.', '', 'As (@ex) shows, see @ex.', '', 'Compare [@ex; @smith].', '',
    '~~~{r}', '#| fig-cap: >', '#|   Source [@Paper]', '#|   and @eq-lost.', '#| code-summary: "@literal"', '#| fig-subcap: ["@Other", B]', '1', '~~~'])
  assert.deepEqual([...inputs.citations].map(([key, lines]) => [key, [...lines]]), [
    ['First', [2]], ['Second', [3]], ['Paper', [16]], ['Other', [19]], ['ex', [12]], ['smith', [12]]
  ])
  assert.deepEqual([...inputs.references].map(([key, lines]) => [key, [...lines]]), [['eq-lost', [17]]])
})

test('代码清单、输出图和子图可以分别被引用，明确的子图数量和重复标签定位到代码选项', () => {
  const inputs = scan(['~~~{r}', '#| label: fig-output', '#| fig-cap: Output', '#| fig-subcap: ["A", "B"]',
    '#| lst-label: lst-code', '#| lst-cap: Code', '1', '~~~', '',
    '> ~~~{r}', '> #| label: fig-runtime', '> #| fig-subcap: true', '> #| lst-label: lst-code', '> 2', '> ~~~', '',
    'See @fig-output, @fig-output-1, @fig-output-2, @lst-code and @fig-runtime-20.',
    'Check @fig-output-3 and @fig-runtime-x.'])
  assert.deepEqual(resolveLint(inputs, [], no, no).map(({ kind, value, lines }) => [kind, value, lines]), [
    ['duplicate', 'lst-code', [4, 12]], ['reference', 'fig-output-3', [17]], ['reference', 'fig-runtime-x', [17]]
  ])
})

test('检查 HTML 图片与本地短代码路径，忽略代码、注释、转义短代码和网络地址', () => {
  const inputs = scan(['{{< include "/parts/one.md" >}}', '', '{{< embed ../notebooks/p.ipynb#fig-demo >}}', '',
    '{{< video', '  "my clip.mp4"', '>}}', '', '{{{< include example.md >}}}', '', '{{< video https://example.org/v >}}', '',
    'An <IMG alt="a > b" src="a&amp;b.png"> in prose.', '', '<div>', '<!-- <img src="ignored.png"> -->',
    '<img data-src="other.jpg" src="../images/p.svg" alt="Diagram">', '<script>const example = \'<img src="code.png">\';</script>', '</div>',
    '', '~~~html', '<img src="example.png">', '{{{< include example.md >}}}', '{{< include snippet.txt >}}', '~~~'])
  assert.deepEqual([...inputs.includes], ['book/parts/one.md'])
  assert.deepEqual([...inputs.resources.keys()].sort(), ['book/chapters/my clip.mp4', 'book/chapters/snippet.txt', 'book/notebooks/p.ipynb', 'book/parts/one.md'])
  assert.deepEqual([...inputs.images.keys()], ['book/chapters/a&b.png', 'book/images/p.svg'])
})
