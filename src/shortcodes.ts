import { emptyRecord, metadataValue, scalar, type Metadata } from './metadata.ts'
import { documentLanguage, label } from './language.ts'

function shortcodeScanner() {
  const closers: string[] = []
  let quote = ''
  return (text: string, start: number) => {
    for (let i = start; i < text.length; i++) {
      const char = text[i]
      if (quote) {
        if (char === '\\') i++
        else if (char === quote) quote = ''
      } else if (char === '"' || char === "'") quote = char
      else if (text.startsWith('{{{<', i)) { closers.push('}}}'); i += 3 }
      else if (text.startsWith('{{<', i)) { closers.push('}}'); i += 2 }
      else if (char === '>' && closers.length) {
        let close = i + 1
        while (/\s/.test(text[close] ?? '')) close++
        const braces = closers[closers.length - 1]
        if (!text.startsWith(braces, close)) continue
        i = close + braces.length - 1
        closers.pop()
        if (!closers.length) return i + 1
      }
    }
    return -1
  }
}

export function shortcodeEnd(text: string, start: number) {
  return shortcodeScanner()(text, start)
}

export function multilineShortcode(lines: string[], start: number) {
  const scan = shortcodeScanner()
  const open = lines[start].indexOf('{')
  if (scan(lines[start], open) >= 0) return
  for (let i = start + 1; i < lines.length; i++) {
    if (/^(?:\{\{\{?<|\s*(?:`{3,}|~{3,}|:{3,}|#{1,6}\s))/.test(lines[i])) break
    const end = scan(lines[i], 0)
    if (end < 0) continue
    if (!lines[i].slice(end).trim()) return { source: lines.slice(start, i + 1).join('\n').trim(), end: i }
    break
  }
}

export interface ShortcodeView {
  kind: 'kbd' | 'pagebreak' | 'value' | 'resource' | 'literal'
  text: string
  path?: string
  resource?: 'include' | 'embed' | 'video'
}

export function shortcodeView(source: string, doc: { metadata: Metadata, variables: Metadata }): ShortcodeView {
  if (source.startsWith('{{{<')) return { kind: 'literal', text: source.slice(1, -1) }
  const body = source.slice(3).replace(/>\s*\}\}$/, '').trim()
  const tokens = body.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
  const name = tokens.shift()
  const args: string[] = [], options = emptyRecord<string>()
  for (const token of tokens) {
    const named = /^([\w-]+)=(.*)$/s.exec(token)
    const value = (named ? named[2] : token).replace(/^(["'])(.*)\1$/s, '$2')
    if (named) options[named[1]] = value
    else args.push(value)
  }
  if (name === 'pagebreak' && !args.length) return { kind: 'pagebreak', text: label('分页', 'Page break', documentLanguage(doc.metadata.lang)) }
  if (name === 'kbd' && args.length) return { kind: 'kbd', text: args.join(' ') }
  if ((name === 'meta' || name === 'var') && args.length === 1) {
    const value = metadataValue(name === 'var' ? doc.variables : doc.metadata, args[0])
    const text = scalar(value)
    if (text !== undefined) return { kind: 'value', text }
  }
  if ((name === 'include' || name === 'embed' || name === 'video') && args[0] && !body.includes('{{<')) {
    const path = args[0]
    if (!/[\r\n]/.test(path) && (!/^(?:[\w+.-]+:|[/\\]{2})/.test(path) || /^https?:\/\//i.test(path))) {
      return { kind: 'resource', resource: name, text: options.title || path, path }
    }
  }
  return { kind: 'literal', text: source }
}
