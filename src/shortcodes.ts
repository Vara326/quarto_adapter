import { metadataValue, scalar, type Metadata } from './metadata.ts'

export function shortcodeEnd(text: string, start: number) {
  const escaped = text.startsWith('{{{<', start)
  let depth = 1, quote = ''
  for (let i = start + (escaped ? 4 : 3); i < text.length; i++) {
    const char = text[i]
    if (quote) {
      if (char === '\\') i++
      else if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (text.startsWith('{{<', i)) { depth++; i += 2 }
    else if (char === '>') {
      let close = i + 1
      while (/\s/.test(text[close] ?? '')) close++
      const braces = depth === 1 && escaped ? '}}}' : '}}'
      if (!text.startsWith(braces, close)) continue
      i = close + braces.length - 1
      if (--depth === 0) return i + 1
    }
  }
  return -1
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
  const args: string[] = [], options: Record<string, string> = Object.create(null)
  for (const token of tokens) {
    const named = /^([\w-]+)=(.*)$/s.exec(token)
    const value = (named ? named[2] : token).replace(/^(["'])(.*)\1$/s, '$2')
    if (named) options[named[1]] = value
    else args.push(value)
  }
  if (name === 'pagebreak' && !args.length) return { kind: 'pagebreak', text: '分页' }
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
