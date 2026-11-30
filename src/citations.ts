import type { TFile, Vault } from 'obsidian'
import { mapping, scalar, yamlValue } from './metadata.ts'
import type { QuartoDocument } from './syntax.ts'

interface Citation { id: string, title: string }

function cslEntries(data: unknown): Citation[] {
  const records = Array.isArray(data) ? data : mapping(data).references
  if (!Array.isArray(records)) return []
  return records.flatMap(record => {
    const { id, title } = mapping(record)
    const key = scalar(id)
    return key ? [{ id: key, title: scalar(title) ?? '' }] : []
  })
}

function bibEntries(text: string): Citation[] {
  const entries: Citation[] = []
  const entry = /(?:^|(?<=[})]))[ \t]*@([a-z]+)\s*([{(])/gim
  let match: RegExpExecArray | null
  while ((match = entry.exec(text))) {
    const key = /^\s*([^\s,{}()]+)\s*,/.exec(text.slice(entry.lastIndex))
    if (key && !/^(?:comment|preamble|string)$/i.test(match[1])) entries.push({ id: key[1], title: '' })
    const end = match[2] === '{' ? '}' : ')'
    let braces = 0, quoted = false
    const start = entry.lastIndex
    entry.lastIndex = text.length
    for (let i = start; i < text.length; i++) {
      const char = text[i]
      if (char === '\\') i++
      else if (char === '"' && !braces) quoted = !quoted
      else if (char === '{') braces++
      else if (char === '}' && braces) braces--
      else if (!quoted && !braces && char === end) {
        entry.lastIndex = i + 1
        break
      }
    }
  }
  return entries
}

export class Bibliographies {
  private cache = new WeakMap<TFile, { mtime: number, size: number, entries: Promise<Citation[]> }>()
  constructor(private vault: Vault) {}

  private read(file: TFile) {
    const previous = this.cache.get(file)
    const { mtime, size } = file.stat
    if (previous?.mtime === mtime && previous.size === size) return previous.entries
    const entries = this.vault.cachedRead(file).then(text => {
      if (/\.bib(?:tex|latex)?$/i.test(file.path)) return bibEntries(text)
      if (/\.json$/i.test(file.path)) return cslEntries(JSON.parse(text))
      if (/\.ya?ml$/i.test(file.path)) return cslEntries(yamlValue(text))
      return []
    }).catch(() => [])
    this.cache.set(file, { mtime, size, entries })
    return entries
  }

  async suggestions(doc: QuartoDocument, file: TFile, query: string, limit: number) {
    const sources = await Promise.all(doc.bibliographies.map(async path => {
      const source = this.vault.getFileByPath(path)
      return { path, entries: source ? await this.read(source) : [] }
    }))
    const inline = cslEntries(doc.metadata.references)
    const found = new Set<string>(), suggestions: { id: string, title: string, path: string }[] = []
    const term = query.toLowerCase()
    for (const source of [{ path: file.path, entries: inline }, ...sources]) {
      for (const item of source.entries) {
        if (found.has(item.id) || !item.id.toLowerCase().includes(term)) continue
        found.add(item.id)
        suggestions.push({ ...item, path: source.path })
        if (suggestions.length >= limit) return suggestions
      }
    }
    return suggestions
  }
}
