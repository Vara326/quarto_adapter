import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { EditorState } from '@codemirror/state'
import { initSync } from '../vendor/panache/bindings.mjs'
import { formatContent as format, formatEdits } from '../src/format-content.ts'
import { typedRegion } from '../src/format-typing.ts'
import { formattingStructure, parseDocument } from '../src/syntax.ts'

initSync({ module: readFileSync(new URL('../vendor/panache/panache_wasm_bg.wasm', import.meta.url)) })
const onLine = (text, index, entered = true) => {
  const lines = text.split('\n')
  const from = lines.slice(0, index).reduce((offset, line) => offset + line.length + 1, 0)
  return typedRegion(text, { from, to: from + lines[index].length, number: index + 1, entered })
}

test('整篇格式化保留标签、双链、公式和所有代码围栏，重复执行结果相同', () => {
  for (const name of ['Study', 'Authoring']) {
    const original = readFileSync(new URL('./fixtures/' + name + '.qmd', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
    const source = original.replaceAll('::: {', ':::    {')
    const result = format(source)
    assert.notEqual(result, source)
    assert.equal(format(result), result)
    const signature = text => {
      const doc = parseDocument(text)
      return [[...doc.targets.keys()], doc.fences.map(f => doc.lines.slice(f.start, f.end + 1).join('\n')),
        [...text.matchAll(/\[\[[^\]]+\]\]|\$\$[^$]+\$\$/g)].map(([value]) => value)]
    }
    assert.deepEqual(signature(result), signature(source))
    let applied = source
    for (const edit of formatEdits(source, result).reverse()) applied = applied.slice(0, edit.from) + edit.insert + applied.slice(edit.to)
    assert.equal(applied, result)
  }
})

test('整篇、块和输入时格式化都保留标题末尾的井号与跨行属性', () => {
  const heading = '## C#    {#sec-csharp}'
  const wrapped = ['## F# {#sec-fsharp', '  .unnumbered}'].join('\n')
  const source = [heading, '', wrapped, '', '> ### 示例##', '', '~~~{r}', '# C#', '~~~', ''].join('\n')
  const tidy = '## C# {#sec-csharp}'
  assert.equal(format(heading, 'line'), tidy)
  assert.equal(format('## C\\#    {#sec-csharp}', 'line'), '## C\\# {#sec-csharp}')
  assert.equal(format('## C#\r\n'), '## C#\n')
  assert.ok(format('## C#\n\n- ## F#\n').includes('F#'))
  for (const scope of ['block', 'document']) {
    const result = format(source, scope)
    assert.equal(result, source.replace(heading, tidy))
    assert.equal(format(result, scope), result)
    assert.deepEqual([...parseDocument(result).targets.keys()], ['sec-csharp', 'sec-fsharp'])
  }
})

test('保留可执行单元、嵌套代码中的空白和行内计算', () => {
  const cases = [
    ['```{r, fig-one, echo=FALSE}', 'x   <-  "\t a "', '', '```'],
    ['> - 代码', '>   ```{python}', '>   #| echo: false', '>   if True:', '>       print("  ")', '>   ```'],
    ['~~~{python}', '#| label: fig-result', '', '\tprint("x  y")  ', '', '~~~'],
    ['`{r} paste("a  b",  1)`']
  ]
  for (const lines of cases) {
    const code = lines.join('\n')
    const result = format('## 方法    {#sec-method}\n\n' + code + '\n')
    assert.ok(result.startsWith('## 方法 {#sec-method}\n'))
    assert.ok(result.includes(code), JSON.stringify(result))
  }
})

test('保留尚在输入的 YAML、代码、公式和围栏块', () => {
  for (const source of ['---\ntitle: 研究', '::: {.callout-tip}\n还没结束', '```{python}\nvalue  = 1', '$$\nx =  1']) {
    assert.equal(format(source), source)
  }
})

test('脚注、定义和编号列表中的代码围栏、选项和空白逐字保留', () => {
  const heading = '## 方法    {#sec-method}'
  for (const [prefix, indent] of [
    ['术语\n:   ', '    '], ['术语\n~   ', '    '], ['[^result]: ', '    '],
    ['(@trial) ', '         '], ['(a) ', '    '], ['- ', '  '], ['> - ', '>   ']
  ]) {
    const code = ['```{python}', '#| echo: false', 'value =  "中 文"  ', '', '\tprint(value)', '', '```'].join('\n' + indent)
    const source = [heading, '', prefix + code, '', heading, ''].join('\n')
    for (const scope of ['document', 'block']) {
      const result = format(source, scope)
      assert.equal(result.split('## 方法 {#sec-method}').length, 3, prefix)
      assert.equal(result.split(code).length, 2, prefix)
      assert.equal(result.split('print(value)').length, 2, prefix)
      assert.equal(format(result, scope), result)
    }
  }
})

test('嵌套围栏必须在同一个列表项或引用内闭合', () => {
  const heading = '## 方法    {#sec-method}\n\n'
  for (const fragment of [
    '> ```{python}\n> x =  2', '- ```{r}\n  x <-  1',
    '[^result]: ```{python}\n    x =  3', '> ::: {.note}\n> 正文\n\n:::',
    '::: {.note}\n\n> :::', '> $$\n> x +  2\n\n$$',
    '1. ::: {.note}\n   正文\n\n2. :::'
  ]) {
    const source = heading + fragment
    assert.equal(format(source), source, fragment)
  }
  const closed = '::: {.outer}\n\n- ::: {.inner}\n  正文\n  :::\n\n:::\n'
  assert.ok(format(heading + closed).startsWith('## 方法 {#sec-method}\n'))
})

test('保留可辨认的围栏，无法确定边界时整篇保留原稿', () => {
  const heading = '## 方法    {#sec-method}\n\n'
  const cell = '```{python}\n    #| echo: false\n    x =  3\n\n    ```\n'
  assert.equal(format(heading + ':   ' + cell), heading.replace('    ', ' ') + ':   ' + cell)
  const ambiguous = heading + '- [ ] ' + cell
  assert.equal(format(ambiguous), ambiguous)
})

test('多个脚注代码块前后的正文、缩进和引用归属都保留', () => {
  const heading = '## 方法    {#sec-method}'
  const cell = '```{python}\n    #| echo: false\n    x  =  3  \n    \n    ```'
  const source = [heading, '', '先读[^one]，再读[^two]。quarto-adapter-code-0', '',
    '[^one]: ' + cell, '紧跟第一个代码块的正文。', '',
    '[^two]: ' + cell, '    脚注内的续段。', '', '末段。', ''].join('\n')
  const result = format(source)
  assert.equal(result, source.replace(heading, '## 方法 {#sec-method}'))
  assert.equal(format(result), result)
})

test('长笔记批量整理标题空格后光标仍在原来的正文处', () => {
  const source = Array.from({ length: 1500 }, (_, i) => '## 方法    {#sec-' + i + '}\n\n段落 ' + i + ' 😀\n').join('\n')
  const result = source.replaceAll('    {', ' {')
  const word = '段落 1098 😀'
  const state = EditorState.create({ doc: source, selection: { anchor: source.indexOf(word) + word.length } })
  const next = state.update({ changes: formatEdits(source, result) }).state
  assert.equal(next.doc.toString(), result)
  assert.equal(next.selection.main.head, result.indexOf(word) + word.length)
})

test('标题和围栏同时变化、空行增删时，保留正文选区和代码', () => {
  const source = Array.from({ length: 900 }, (_, i) =>
    ['## 第 ' + i + ' 节    {#sec-' + i + '}', '', ':::: {.column}', '子项 ' + i + ' 😀', '::::', '',
      '```{r}', 'x  <-  ' + i, '```', ''].join('\n')).join('\n') + '\n'
  const result = format(source)
  assert.ok(result.includes('::: {.column}\n') && !result.includes(':::: {.column}'))
  assert.ok(result.includes('## 第 731 节 {#sec-731}'))
  const start = '子项 731 😀', end = 'x  <-  731'
  const state = EditorState.create({ doc: source, selection: {
    anchor: source.indexOf(start), head: source.indexOf(end) + end.length
  } })
  const next = state.update({ changes: formatEdits(source, result) }).state
  assert.equal(next.doc.toString(), result)
  assert.equal(next.selection.main.anchor, result.indexOf(start))
  assert.equal(next.selection.main.head, result.indexOf(end) + end.length)
})

test('修改前文围栏并切换笔记后，当前标题的格式化范围跟随新上下文', () => {
  const padding = '普通段落和一些文字。\n\n'.repeat(32)
  const heading = '## 方法    {#sec-method}'
  for (const [opening, closing] of [['```{r}', '```'], ['$$', '$$'], ['<pre>', '</pre>'], ['<!--', '-->']]) {
    const document = opener => [padding, opener, heading, closing, padding].join('\n')
    for (const [opener, protectedHeading] of [['正文', false], [opening, true], ['正文', false]]) {
      const text = document(opener)
      const row = text.split('\n').indexOf(heading)
      assert.equal(onLine(text, row)?.scope, protectedHeading ? undefined : 'line', opening)
      if (protectedHeading) assert.ok(format(text).includes(heading))
      assert.equal(onLine(text, row)?.scope, protectedHeading ? undefined : 'line', opening)
    }
  }
})

test('格式化和阅读视图对公式、跨行语法、代码以及嵌套块使用相同边界', () => {
  const source = ['---', 'format: html', '---', '', '::: {.outer}', '::: {.inner}', '## 小节 {',
    '#sec-section}', '', '```{r}', '#| echo: false', 'x <- 1', '```', '', '{{< kbd', 'Ctrl+S >}}',
    '', '$$x = 1$$ {#eq-one}', '$$', 'y = 2', '$$ {#eq-two}', '', '<pre>', '原样', '</pre>', ':::', ':::'].join('\n')
  for (const text of [source, source + '\n::: {.open}', source + '\n$$', source + '\n```{r}']) {
    const structure = formattingStructure(text), indexed = parseDocument(text)
    assert.equal(structure.unfinished, indexed.unfinished)
    assert.deepEqual(structure.literals, indexed.literals)
    const bounds = doc => [...doc.divs.values()].map(block => [block.start, block.end])
    assert.deepEqual(bounds(structure), bounds(indexed))
  }
})

test('YAML 字符串和嵌套代码块不会屏蔽后面的输入，块选区保留原始偏移', () => {
  const heading = '## 方法    {#sec-method}'
  for (const before of [
    ['---', 'description: |', '  ```r', '---', ''],
    ['- ```{r}', '  x <-  1', '  ```', '']
  ]) {
    const source = [...before, heading].join('\n')
    const region = onLine(source, before.length)
    assert.equal(region.scope, 'line')
    assert.equal(source.slice(region.from, region.to), heading)
  }
  const block = ['::: {.outer}', '', '- ::: {.inner}', '  正文', '  :::', '', ':::'].join('\n')
  const source = heading + '\n\n' + block
  const region = onLine(source, 8)
  assert.equal(region.scope, 'block')
  assert.equal(source.slice(region.from, region.to), block)
})

test('输入时只选择完成的标题、围栏头或刚关闭的块，保留围栏层级', () => {
  const source = ['## 其他    {#sec-other}', '', '::::   {.callout-tip   collapse="true"}', '## 提示', '正文', '::::', '', '尾部'].join('\n')
  for (const [index, scope] of [[0, 'line'], [2, 'opener'], [5, 'block']]) {
    const region = onLine(source, index)
    assert.equal(region.scope, scope)
    const fragment = source.slice(region.from, region.to)
    if (scope === 'opener') assert.equal(format(fragment, scope), ':::: {.callout-tip collapse="true"}')
    if (scope === 'line') assert.equal(format(fragment, scope), '## 其他 {#sec-other}')
    if (scope === 'block') assert.ok(fragment.startsWith('::::') && fragment.endsWith('::::'))
  }
  assert.equal(onLine(source, 5, false), undefined)
  assert.equal(onLine('---\n---\n## 示例    {#sec-empty}', 2).scope, 'line')
  assert.equal(onLine(source, 7), undefined)
  for (const text of ['```{r}\n## 例    {#sec-x}\n```', '---\ntitle: 研究\n## 例    {#sec-x}\n---',
    '$$\n## 例    {#sec-x}\n$$', '<!--\n## 例    {#sec-x}\n-->']) {
    assert.equal(onLine(text, text.split('\n').findIndex(line => line.startsWith('##'))), undefined)
  }
})
