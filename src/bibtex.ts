const accents: Record<string, string> = {
  "'": '\u0301', "`": '\u0300', '"': '\u0308', '^': '\u0302', '~': '\u0303', '=': '\u0304',
  '.': '\u0307', u: '\u0306', v: '\u030c', H: '\u030b', c: '\u0327', k: '\u0328', r: '\u030a'
}
const letters: Record<string, string> = {
  ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', o: 'ø', O: 'Ø',
  l: 'ł', L: 'Ł', ss: 'ß', i: 'ı', j: 'ȷ'
}

export function bibText(value = '') {
  return value
    .replace(/\\(?:textit|textbf|textsc|texttt|emph|mbox|mathrm|textrm|url)\s*(?=\{)/g, '')
    .replace(/\\(?:([`'"^~=.])\s*\{?|([uvHckr])(?:\s*\{|\s+))([a-zA-Z])\}?/g,
      (_, symbol: string, command: string, letter: string) => (letter + accents[symbol ?? command]).normalize('NFC'))
    .replace(/\\(ae|AE|oe|OE|aa|AA|o|O|l|L|ss|i|j)(?![a-zA-Z])(?:\{\}|[ \t]+)?/g, (_, name: string) => letters[name])
    .replace(/\\([&%$#_{}~])|[{}]|~/g, (match, escaped?: string) => escaped ?? (match === '~' ? ' ' : ''))
    .replace(/\s+/g, ' ').trim()
}

function splitName(value: string, separator: 'and' | ',' | ' ') {
  const parts: string[] = []
  let start = 0, depth = 0
  for (const match of value.matchAll(/\\.|[{},]|\s+and\s+|\s+/gi)) {
    const token = match[0]
    if (token === '{') depth++
    else if (token === '}') depth--
    else if (!depth && (token.trim().toLowerCase() || ' ') === separator) {
      parts.push(value.slice(start, match.index).trim())
      start = match.index + token.length
    }
  }
  return [...parts, value.slice(start).trim()].filter(Boolean)
}

export function bibAuthors(value = '') {
  return splitName(value, 'and').map(name => {
    const parts = splitName(name, ',')
    if (parts.length > 1) {
      const family = bibText(parts[0]), given = bibText(parts.at(-1))
      const suffix = parts.length > 2 ? ', ' + bibText(parts[1]) : ''
      return { family, name: [given, family].filter(Boolean).join(' ') + suffix }
    }
    const words = splitName(name, ' ')
    const particle = words.findIndex((word, i) => i < words.length - 1 && /^\p{Ll}/u.test(bibText(word)))
    return { family: bibText(words.slice(particle < 0 ? -1 : particle).join(' ')), name: bibText(name) }
  })
}

function closingDelimiter(text: string, start: number, end: string, entry = false) {
  const delimiters = /\\[\s\S]|[{}"%)]/g
  delimiters.lastIndex = start
  let depth = 0, quoted = false
  let match: RegExpExecArray | null
  while ((match = delimiters.exec(text))) {
    const [c] = match, i = match.index
    if (!depth && c === end && !quoted) return i
    else if (c === '{') depth++
    else if (depth && c === '}') depth--
    else if (entry && !depth && c === '"') quoted = !quoted
    else if (entry && !depth && !quoted && c === '%' && (i === start || /[\s,]/.test(text[i - 1]))) {
      const next = /[\r\n]/g
      next.lastIndex = i
      const newline = next.exec(text)?.index ?? -1
      if (newline < 0) break
      delimiters.lastIndex = newline + 1
    }
  }
  return text.length
}

function readFields(body: string, strings: Map<string, string>, wanted?: ReadonlySet<string>) {
  const fields = new Map<string, string>()
  const separator = /[\s,]+|%[^\r\n]*/y
  const field = /([\w:-]+)\s*=\s*/y
  const bare = /[^\s#,{}()]+/y
  const join = /\s*#\s*/y
  let pos = 0
  while (pos < body.length) {
    separator.lastIndex = pos
    while (separator.test(body)) pos = separator.lastIndex
    field.lastIndex = pos
    const match = field.exec(body)
    if (!match) break
    const key = match[1].toLowerCase()
    const keep = !wanted || wanted.has(key)
    let value = ''
    pos = field.lastIndex
    do {
      const delimiter = body[pos]
      if (delimiter === '{' || delimiter === '"') {
        const end = closingDelimiter(body, pos + 1, delimiter === '{' ? '}' : '"')
        if (keep) value += body.slice(pos + 1, end)
        pos = end + 1
      } else {
        bare.lastIndex = pos
        const token = bare.exec(body)?.[0]
        if (!token) break
        if (keep) value += strings.get(token.toLowerCase()) ?? token
        pos = bare.lastIndex
      }
      join.lastIndex = pos
      if (!join.test(body)) break
      pos = join.lastIndex
    } while (pos < body.length)
    if (keep) fields.set(key, value)
  }
  return fields
}

export function readBibTeX(text: string, wanted: ReadonlySet<string>, add: (id: string, fields: Map<string, string>) => void) {
  const entry = /(?:^|[})])[ \t]*@([a-z]+)\s*([{(])/gim
  const key = /\s*([^\s,{}()]+)\s*,/y
  const strings = new Map<string, string>()
  let complete = true, match: RegExpExecArray | null
  let previousEnd = -1
  while ((match = entry.exec(text))) {
    if ((match[0][0] === '}' || match[0][0] === ')') && match.index !== previousEnd) continue
    const start = entry.lastIndex
    const end = closingDelimiter(text, start, match[2] === '{' ? '}' : ')', true)
    const type = match[1].toLowerCase()
    if (type === 'string') {
      for (const [name, value] of readFields(text.slice(start, end), strings)) strings.set(name, value)
    } else if (type !== 'comment' && type !== 'preamble') {
      key.lastIndex = start
      const id = key.exec(text)
      if (id && key.lastIndex <= end) add(id[1], readFields(text.slice(key.lastIndex, end), strings, wanted))
      else complete = false
    }
    if (end === text.length) complete = false
    previousEnd = end
    entry.lastIndex = end
  }
  return complete
}
