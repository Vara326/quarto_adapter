import assert from 'node:assert/strict'
import test from 'node:test'
import { Bibliographies, shortAuthors } from '../src/citations.ts'
import { bareCitationKey } from '../src/inline.ts'
import { project } from '../src/projection.ts'
import { parseDocument } from '../src/syntax.ts'

const note = { path: 'Paper.qmd' }
const bib = String.raw`@string{topic = "Statistical "}
@comment{ @book{falseKey, title={Ignored}} }
@article(g:05,
  title = "Measuring " # topic # {Dependence with {HSIC}},
  author = {Gretton, Arthur and Olivier Bousquet and {Research and Development, Ltd.}},
  date = {2005-11-01}, doi = {https://dx.doi.org/10.1000/example(1)}
)
@book{accent, author="Mar{\'i}a de la Cruz and M{\"u}ller, Jr, J.", year=2008, title={An inch is 1" or 2.54 cm}}
@misc{agency, author={{Research and Development, Ltd.}}, year=2024}
@misc{noDate, title = {Only a title}, doi = {https://example.org/not-a-doi}}`

function library(contents) {
  const files = new Map(Object.keys(contents).map(path => [path, { path, stat: { mtime: 1, size: contents[path].length } }]))
  let reads = 0
  const bibliographies = new Bibliographies({ getFileByPath: path => files.get(path), cachedRead: async file => {
    reads++
    return contents[file.path]
  } })
  return { bibliographies, reads: () => reads }
}

test('按题名、全部作者、年份或键检索 BibTeX 和 BibLaTeX，保留多词人名及机构名', async () => {
  const { bibliographies, reads } = library({ 'refs.biblatex': bib })
  const doc = parseDocument('---\nbibliography: refs.biblatex\n---')
  const search = query => bibliographies.suggestions(doc, note, query, 40)
  const [item] = await search('BOUSQUET dependence 2005')
  assert.equal(item.id, 'g:05')
  assert.equal(item.title, 'Measuring Statistical Dependence with HSIC')
  assert.equal(shortAuthors(item.citation), 'Gretton et al.')
  assert.deepEqual(item.citation.authors.map(a => a.name), ['Arthur Gretton', 'Olivier Bousquet', 'Research and Development, Ltd.'])
  assert.equal(item.citation.doi, 'https://doi.org/10.1000/example(1)')
  assert.equal((await search('Gretton, Arthur 2005'))[0].id, 'g:05')
  const [accent] = await search('muller Maria')
  assert.equal(shortAuthors(accent.citation), 'de la Cruz & Müller')
  assert.equal(accent.title, 'An inch is 1" or 2.54 cm')
  assert.equal(shortAuthors((await search('agency'))[0].citation), 'Research and Development, Ltd.')
  assert.equal((await search('noDate'))[0].citation.doi, undefined)
  assert.deepEqual(await search('falseKey'), [])
  assert.equal(reads(), 1)
})

test('会议论文可按继承的年份检索并显示，缺失或循环引用的父条目不影响其他文献', async () => {
  const { bibliographies } = library({
    'refs.bib': [
      '% @article{ignored, title={Ignored}}',
      'Generated bibliography @inproceedings{dependence, title={Measuring Statistical Dependence},',
      '  author={Arthur Gretton and Olivier Bousquet and Alex Smola}, crossref={volume}}',
      '@proceedings{volume, title={Proceedings}, crossref={series}}',
      '@book{series, year=2005, doi={10.1000/series}}',
      '@article{local, year=2008, crossref={series}}',
      '@article{broken, title={Missing parent}, crossref={missing}}',
      '@article{loop, crossref={loop}}'
    ].join('\n')
  })
  const source = '---\nbibliography: refs.bib\n---\n\n@dependence[p. 23] and @dependence [12](guide.md).'
  const doc = parseDocument(source)
  const [item] = await bibliographies.suggestions(doc, note, 'bousquet dependence 2005', 40)
  assert.equal(item.id, 'dependence')
  assert.equal(item.citation.doi, undefined)
  const [{ entries }] = await bibliographies.sources(doc, note)
  assert.equal(entries.has('ignored'), false)
  assert.equal(entries.get('volume').year, '2005')
  assert.equal(entries.get('local').year, '2008')
  assert.equal(entries.get('broken').year, '')
  assert.equal(entries.get('loop').year, '')
  const model = project(source, undefined, note.path, undefined, doc => bibliographies.forReading(doc, note.path, assert.fail))
  assert.equal(model.text.split('\n').at(-1).replace(/<[^>]+>/g, ''),
    'Gretton et al. (2005, p. 23) and Gretton et al. (2005) [12](guide.md).')
  assert.equal(model.source, source)
})

test('使用全角文字、直引号或短横线也能搜到带排版标点的标题和作者', async () => {
  const { bibliographies } = library({
    'refs.bib': '@article{paper, title={Statistical Methods – “Forecast”}, author={García, Juan}, year=2024}'
  })
  const doc = parseDocument('---\nbibliography: refs.bib\n---')
  const items = await bibliographies.suggestions(doc, note, 'ＧＡＲＣＩＡ Methods - "Forecast" ２０２４', 1)
  assert.deepEqual(items.map(item => item.title), ['Statistical Methods – “Forecast”'])
})

test('CSL 的结构化日期及姓名可检索，内嵌条目优先，同一引用键只出现一次', async () => {
  const { bibliographies } = library({
    'refs.json': JSON.stringify([{ id: 'c', title: 'External', issued: { 'date-parts': [[1990]] } },
      { id: 'other', title: '<span style="font-variant:small-caps;">&#xC9;tude</span> &amp; analysis',
        author: [{ literal: '团队' }], issued: { raw: '2020-04' } },
      { id: 'cn', title: 'Earlier duplicate' }]),
    'refs.yaml': 'references: [{id: c, title: Duplicate}, {id: cn, title: 中文题名, author: [{family: 李}, {family: 张}, {family: 吴}], issued: [{year: 2014, month: 10}]}]'
  })
  const doc = parseDocument(['---', 'bibliography: [refs.json, refs.yaml]', 'references:', '  - id: c', '    title: Local',
    '    author: [{given: Ludwig, family: Beethoven, non-dropping-particle: van}]', '    issued: {date-parts: [[2007, 12, 1]]}',
    '    DOI: ""', '    URL: https://doi.org/10.1000/local', '---'].join('\n'))
  const search = query => bibliographies.suggestions(doc, note, query, 40)
  const [local] = await search('2007 ludwig')
  assert.equal(local.path, note.path)
  assert.deepEqual([local.title, shortAuthors(local.citation), local.citation.doi], ['Local', 'van Beethoven', 'https://doi.org/10.1000/local'])
  assert.deepEqual(await search('External'), [])
  assert.deepEqual((await search('')).map(item => item.id), ['c', 'cn', 'other'])
  assert.equal((await search('团队 2020'))[0].id, 'other')
  assert.equal((await search('Etude &'))[0].title, 'Étude & analysis')
  assert.equal(shortAuthors((await search('中文 2014'))[0].citation), '李等')
  assert.deepEqual(await search('Earlier'), [])
  assert.equal(bibliographies.forReading(doc, note.path, assert.fail)('cn').year, '2014')
})

test('DOI 链接拒绝控制字符、空白和反斜杠，并编码有效 DOI 的保留字符', async () => {
  const cases = [
    ['valid', 'doi:10.1000/引文(1)#issue?', 'https://doi.org/10.1000/引文(1)%23issue%3F'],
    ['nul', '10.1000/part\u0000suffix', undefined],
    ['unitSeparator', '10.1000/part\u001fsuffix', undefined],
    ['delete', '10.1000/part\u007fsuffix', undefined],
    ['space', '10.1000/part suffix', undefined],
    ['backslash', '10.1000/part\\suffix', undefined]
  ]
  const { bibliographies } = library({ 'refs.json': JSON.stringify(cases.map(([id, DOI]) => ({ id, DOI }))) })
  const doc = parseDocument('---\nbibliography: refs.json\n---')
  const [{ entries }] = await bibliographies.sources(doc, note)
  for (const [id, , expected] of cases) assert.equal(entries.get(id).doi, expected, id)
})

test('阅读视图区分叙述、括号、页码和省略作者的引用，未解析的键和原稿保持可读', async () => {
  const { bibliographies } = library({ 'refs.bib': bib })
  const source = ['---', 'bibliography: refs.bib', '---', '# Intro {#sec-intro}', '',
    '@g:05 [p. 4] writes [see @g:05, p. 2; -@accent]. [-@g:05] [@missing] [@noDate]',
    '@{g:05}, @sec-intro, mail@g:05, \\' + '@g:05, `@g:05`, $@g:05$, [@g:05](a.md), [[@g:05]]',
    '```text', '@g:05', '```'].join('\r\n')
  await bibliographies.sources(parseDocument(source), note)
  const model = project(source, undefined, note.path, undefined, doc => bibliographies.forReading(doc, note.path, assert.fail))
  const text = model.text.split('\n')
  assert.equal(text[5].replace(/<[^>]*>/g, ''), 'Gretton et al. (2005, p. 4) writes (see Gretton et al. 2005, p. 2; 2008). (2005) [@missing] [@noDate]')
  assert.equal((text[6].match(/data-qmd-cite=/g) ?? []).length, 1)
  assert.match(text[6], /data-qmd-ref="sec-intro"/)
  assert.equal(text[8], '@g:05')
  assert.equal(model.source, source)
})

test('跨行引文保留页码、前后缀和原稿行号，跨行代码、链接和注释中的键不被替换', async () => {
  const { bibliographies } = library({ 'refs.bib': bib })
  const lines = ['---', 'bibliography: refs.bib', '---', '', '[see @g:05, pp. 1–2;',
    'also -@accent, fig. 2] and `code', '@g:05` and <code>@g:05</code>.', '[a link',
    '@g:05](path) and <!-- hidden', '@g:05 --> end.', '', '[dest]: @g:05']
  const source = lines.join('\r\n')
  await bibliographies.sources(parseDocument(source), note)
  const model = project(source, undefined, note.path, undefined, doc => bibliographies.forReading(doc, note.path, assert.fail))
  const rendered = model.text.split('\n')
  assert.equal(rendered.length, lines.length)
  assert.equal((model.text.match(/data-qmd-cite=/g) ?? []).length, 2)
  assert.equal(rendered[4].replace(/<[^>]+>/g, ''), '(see Gretton et al. 2005, pp. 1–2;')
  assert.equal(rendered[5].replace(/<[^>]+>/g, ''), 'also 2008, fig. 2) and `code')
  assert.deepEqual(rendered.slice(6), lines.slice(6))
})

test('有限候选优先显示准确的键，含标点的键和不完整的元数据不会破坏表格或原稿', async () => {
  const { bibliographies } = library({})
  const source = ['---', 'crossref: false', 'references:',
    '  - {id: first, title: Other key, author: [{family: Doe}], issued: 2001}',
    '  - {id: key, title: "Title | <i>part</i>", issued: 2002}',
    '  - {id: fig--last, title: Fallback, DOI: "javascript:invalid"}', '---', '',
    '| Note | Citation |', '|---|---|', '| Paper | [@key] |', '', '# Key', '', '@{fig--last}'].join('\n')
  const model = project(source, undefined, note.path, undefined, doc => bibliographies.forReading(doc, note.path, assert.fail))
  const row = model.text.split('\n')[10]
  assert.equal(row.split('|').length, 4)
  assert.match(row, /Title &#124; part 2002/)
  assert.match(model.text.split('\n').at(-1), /^<span .*data-qmd-cite="fig--last"[^>]*>@\{fig--last\}<\/span>$/)
  const matches = await bibliographies.suggestions(model.doc, note, 'key', 1)
  assert.deepEqual(matches.map(item => item.id), ['key'])
})

test('识别带 TeX 字母和弯引号的作者，补全不会插入无效键或保留给交叉引用的键', async () => {
  const { bibliographies } = library({
    'tex.bib': String.raw`@article{other, title = {García and collaborators}, author = {{O’Connor} and S{\o}ren and L{\oe}we and Stra{\ss}e},
  abstract = {A long field with {nested quotes}, "text", and @ in the title.}, year=2020}
@article{García, title = {Numeric methods},% } ignored
  year = 2010}`
  })
  const doc = parseDocument(['---', 'bibliography: tex.bib', 'references:',
    '  - {id: fig-demo, title: Test}', '  - {id: bad key, title: Test}', '---'].join('\n'))
  const search = (query, limit = 40) => bibliographies.suggestions(doc, note, query, limit)
  const [item] = await search("O'Connor Soren Loewe Strasse")
  assert.deepEqual(item.citation.authors.map(author => author.name), ['O’Connor', 'Søren', 'Lœwe', 'Straße'])
  assert.equal((await search('garcia', 1))[0].id, 'García')
  assert.equal((await search('2010', 1))[0].id, 'García')
  assert.deepEqual(await search('Test'), [])
})

test('正文、列表和引用块保留省略作者及罗马数字页码，HTML 链接和代码保留原文', () => {
  const { bibliographies } = library({})
  const lines = ['---', 'references: [{id: work, author: [{family: Doe}], issued: [{year: 2001}]}]', '---', '',
    '-@work [p. 2]; @work [pp. iv, vi–xi]; foo-@work.', '', '- [see @work,',
    '  p. 4; -@work]', '', '> [see @work,', '> p. 8; -@work]', '',
    '<CODE>@work</Code> and <A href="https://example.com">@work</A>', '', '\\-@work']
  const source = lines.join('\r\n')
  const model = project(source, undefined, note.path, undefined, doc => bibliographies.forReading(doc, note.path, assert.fail))
  const rendered = model.text.split('\n')
  assert.equal(rendered.length, lines.length)
  assert.deepEqual(rendered.slice(4).map(line => line.replace(/<span\b[^>]*>|<\/span>/g, '')), [
    '(2001, p. 2); Doe (2001, pp. iv, vi–xi); foo-Doe (2001).', '', '- (see Doe 2001,',
    '  p. 4; 2001)', '', '> (see Doe 2001,', '> p. 8; 2001)', '', lines[12], '', '\\-Doe (2001)'
  ])
  assert.equal(model.offsets[10], lines.slice(0, 10).join('\r\n').length + 2)
})

test('书目读取期间被替换时，无论旧读取成功或失败，补全请求都返回新条目', async () => {
  const file = { path: 'refs.bib', stat: { mtime: 1, size: 100 } }
  const doc = parseDocument('---\nbibliography: refs.bib\n---')
  for (const oldReadFailed of [false, true]) {
    const reads = []
    const bibliographies = new Bibliographies({
      getFileByPath: () => file,
      cachedRead: () => new Promise((resolve, reject) => reads.push({ resolve, reject }))
    })
    const search = () => bibliographies.suggestions(doc, note, 'key', 40)
    const before = search()
    bibliographies.invalidate(file)
    const after = search()
    if (oldReadFailed) reads[0].reject(Error('File was replaced during the read'))
    else reads[0].resolve('@misc{key, title={Old}}')
    reads[1].resolve('@misc{key, title={New}}')
    assert.deepEqual((await Promise.all([before, after])).map(items => items.map(item => item.title)), [['New'], ['New']])
  }
})

test('分解形式的 Unicode 引用键使用 Pandoc 要求的花括号', () => {
  const { bibliographies } = library({})
  const key = 'e\u0301tude'
  const source = '---\nreferences: [{id: ' + key + ', title: Étude, issued: 2021}]\n---\n\n@' + key + ' @{' + key + '}'
  const model = project(source, undefined, note.path, undefined, doc => bibliographies.forReading(doc, note.path, assert.fail))
  assert.equal(bareCitationKey.test(key), false)
  assert.equal(bareCitationKey.test(key.normalize('NFC')), true)
  assert.ok(model.text.split('\n').at(-1).startsWith('@' + key + ' <span'))
  assert.equal((model.text.match(/data-qmd-cite=/g) ?? []).length, 1)
})
