import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SourceHighlights } from '../src/highlight.ts'
import { project } from '../src/projection.ts'
import { parseDocument } from '../src/syntax.ts'

function tokens(lines) {
  const doc = parseDocument(lines.join('\r\n'))
  const source = new SourceHighlights(doc)
  return lines.map((line, i) => {
    const cell = doc.fences.find(cell => cell.start <= i && i <= cell.end)
    return source.line(i, line, cell).map(({ from, to, kind }) => {
      assert.ok(from >= 0 && from < to && to <= line.length, JSON.stringify({ line, from, to }))
      return [kind, line.slice(from, to)]
    })
  })
}

test('按原文位置区分属性、内建及自定义交叉引用和 Pandoc 引文', () => {
  const [,,,,, heading, div, refs, span, raw, math] = tokens([
    '---', 'crossref:', '  custom:', '    - key: mov', '---',
    '## 🧪 方法 {#sec-main .unnumbered -} ##',
    ':::: {#mov-test .extension layout="[[2,-1,1]]" width=40%} ::::',
    '参见 @Sec-main、[-@Mov-test; @Smith:2026, 第 3 页] 和 @{https://example.org/a}.',
    '词 [参见 @Some+Key]{.smallcaps}，H~2~O。[^note]',
    '`<em>x</em>`{=html}，`{python} 2 + 2`，`r mean(x)`',
    '$$x^2$$ {#eq-polynomial}', '::::'
  ])
  assert.deepEqual(heading, [['delimiter', '{'], ['id', '#sec-main'], ['class', '.unnumbered'], ['class', '-'], ['delimiter', '}']])
  assert.deepEqual(div.filter(([k]) => k !== 'delimiter'), [['id', '#mov-test'], ['class', '.extension'],
    ['property', 'layout'], ['string', '"[[2,-1,1]]"'], ['property', 'width'], ['value', '40%']])
  assert.deepEqual(refs, [['reference', '@Sec-main'], ['reference', '@Mov-test'], ['citation', '@Smith:2026'], ['citation', '@{https://example.org/a}']])
  assert.deepEqual(span.filter(([k]) => k !== 'delimiter'), [['citation', '@Some+Key'], ['class', '.smallcaps'], ['script', '2'], ['footnote', '[^note]']])
  assert.deepEqual(raw.filter(([k]) => k !== 'delimiter'), [['expression', '<em>x</em>'], ['engine', 'html'],
    ['engine', 'python'], ['expression', ' 2 + 2'], ['engine', 'r'], ['expression', ' mean(x)']])
  assert.deepEqual(math, [['delimiter', '{'], ['id', '#eq-polynomial'], ['delimiter', '}']])
})

test('识别多语言代码单元、YAML 块标量和列表，正文开始后停止读取选项', () => {
  for (const [engine, prefix] of [['julia', '#|'], ['dot', '//|'], ['mermaid', '%%|'], ['sql', '--|']]) {
    const [open, label, sequence, list, caption, continuation, body, late, close] = tokens([
      '~~~{' + engine + '}', prefix + ' label: fig-a', prefix + ' fig-subcap:', prefix + '   - "A"',
      prefix + ' fig-cap: >-', prefix + '   Key: @no-citation', 'x = 1', prefix + ' label: fig-late', '~~~~'
    ])
    assert.ok(open.some(([k, v]) => k === 'engine' && v === engine))
    assert.deepEqual(label, [['delimiter', prefix], ['property', 'label'], ['delimiter', ':'], ['id', 'fig-a']])
    assert.deepEqual(sequence.at(1), ['property', 'fig-subcap'])
    assert.deepEqual(list.slice(1), [['delimiter', '-'], ['string', '"A"']])
    assert.deepEqual(caption.at(-1), ['delimiter', '>-'])
    assert.deepEqual(continuation, [['delimiter', prefix], ['string', '  Key: @no-citation']])
    assert.deepEqual(body, [])
    assert.deepEqual(late, [])
    assert.deepEqual(close, [['delimiter', '~~~~']])
  }
  const [open, annotation] = tokens(['```{r, fig-old, echo=FALSE}', 'mean(x) # <12>', '```'])
  assert.deepEqual(open.filter(([k]) => k !== 'delimiter'), [['engine', 'r'], ['id', 'fig-old'], ['property', 'echo'], ['value', 'FALSE']])
  assert.deepEqual(annotation, [['annotation', '<12>']])
})

test('区分普通、嵌套、多行、转义短代码及禁用短代码的代码块', () => {
  const [first, second, third, close, escaped, embedded,, disabled] = tokens([
    '  {{< video "a >}} b.mp4"', 'title={{< var lab.title >}}', 'start=30', '> }}',
    '{{{< extension @not-a-cite >}}}', '`{{< meta title >}}`', '```{.markdown shortcodes=false}',
    '{{< var title >}}', '```'
  ])
  assert.deepEqual(first, [['delimiter', '{{<'], ['shortcode', 'video'], ['string', '"a >}} b.mp4"']])
  assert.deepEqual(second, [['property', 'title'], ['delimiter', '='], ['delimiter', '{{<'], ['shortcode', 'var'], ['string', 'lab.title'], ['delimiter', '>}}']])
  assert.deepEqual(third, [['property', 'start'], ['delimiter', '='], ['value', '30']])
  assert.deepEqual(close, [['delimiter', '> }}']])
  assert.deepEqual(escaped, [['comment', '{{{< extension @not-a-cite >}}}']])
  assert.deepEqual(embedded[1], ['shortcode', 'meta'])
  assert.deepEqual(disabled, [])
})

test('普通文本、字面量、地址和较长围栏中的示例保持原样', () => {
  const lines = [
    '---', 'title: "@not-a-cite"', '---',
    'name@example.org \\@escaped $@math$ `@code` [[note@path]] [link](https://a/@inside) https://a/@also',
    '正文 {#not-an-id}。<!-- @no -->', '    @indented', '<pre>', '@raw', '</pre>',
    '````markdown', '```{r}', '#| label: fig-fake', '@fig-fake', '```', '````'
  ]
  assert.deepEqual(tokens(lines), lines.map(() => []))
})

test('区分 Observable 表达式、TeX 花括号和转义的行内计算语法', () => {
  const [ojs, tex, code, attrs] = tokens([
    '半径为 ${radius}。', '公式 ${x}^2$。',
    '``{python} 1`` `{{r}} x` `python example`', '[图]{title="来自 {{< var team >}}"}'
  ])
  assert.deepEqual(ojs, [['delimiter', '${'], ['expression', 'radius'], ['delimiter', '}']])
  assert.deepEqual(tex, [])
  assert.deepEqual(code, [])
  assert.ok(attrs.some(([kind, text]) => kind === 'shortcode' && text === 'var'))
})

test('软换行延续代码、注释、公式、Span 和短代码的上下文', () => {
  const lines = [
    '正文 `演示', '@fig-verbatim` 和 @Fig-real。',
    '文字 <!-- 引文示例', '@comment --> [引用 @key]{.smallcaps', 'title="含有 \\"引号\\""}',
    '视频 {{< video', 'clip.mp4 >}}。', '',
    '$$\\begin{aligned}', '@math & = x', '\\end{aligned}$$ {#eq-fit}'
  ]
  const result = tokens(lines)
  assert.deepEqual(result[1], [['reference', '@Fig-real']])
  assert.ok(result[3].some(([kind, text]) => kind === 'citation' && text === '@key'))
  assert.ok(result[4].some(([kind, text]) => kind === 'property' && text === 'title'))
  assert.deepEqual(result[5], [['delimiter', '{{<'], ['shortcode', 'video']])
  assert.deepEqual(result[6], [['string', 'clip.mp4'], ['delimiter', '>}}']])
  assert.deepEqual(result[9], [])
  assert.ok(result[10].some(([kind, text]) => kind === 'id' && text === '#eq-fit'))
})

test('正在输入的 YAML 和未闭合围栏仍然可以着色', () => {
  const [, option, fragment] = tokens(['```{python}', '#| "key\\q": true', '#| fig-cap: "尚未写完'])
  assert.ok(option.some(([kind, text]) => kind === 'value' && text === 'true'))
  assert.ok(fragment.some(([kind, text]) => kind === 'property' && text === 'fig-cap'))
})

test('跨行的标题和 Div 属性保留原始偏移、嵌套边界与引用目标', () => {
  const lines = ['# 方法 {#sec-main', '  .unnumbered}', '::: {.columns}', '::: {#fig-left',
    '  .column width="40%"} :::', '内容', ':::', ':::', '# 草稿 {#sec-in']
  const result = tokens(lines)
  assert.deepEqual(result[0], [['delimiter', '{'], ['id', '#sec-main']])
  assert.deepEqual(result[1], [['class', '.unnumbered'], ['delimiter', '}']])
  assert.deepEqual(result[3], [['delimiter', ':::'], ['delimiter', '{'], ['id', '#fig-left']])
  assert.deepEqual(result[4].filter(([kind]) => kind !== 'delimiter'), [['class', '.column'], ['property', 'width'], ['string', '"40%"']])
  assert.deepEqual(result[8], [['delimiter', '{'], ['id', '#sec-in']])
  const view = project(lines.join('\r\n'))
  assert.equal(view.doc.targets.get('sec-main')[0].line, 0)
  assert.equal(view.doc.divs.get(2).children[0].end, 6)
  assert.equal(view.text.split('\n').length, lines.length)
  assert.equal(view.text.split('\n')[1], '')
})
