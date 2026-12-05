import type { TFile, Vault } from 'obsidian'
import { mapping, scalar, yamlValue } from './metadata.ts'
import type { QuartoDocument } from './syntax.ts'

type CitationEntries = Map<string, string>
interface Bibliography { entries: CitationEntries, complete: boolean }

function cslEntries(data: unknown) {
  const records = Array.isArray(data) ? data : mapping(data).references
  if (!Array.isArray(records)) return
  const entries: CitationEntries = new Map()
  let complete = true
  for (const record of records) {
    const { id, title } = mapping(record)
    const key = scalar(id)
    if (!key) complete = false
    else if (!entries.has(key)) entries.set(key, scalar(title) ?? '')
  }
  return { entries, complete }
}

function bibEntries(text: string) {
  const entries: CitationEntries = new Map()
  const entry = /(?:^|[})])[ \t]*@([a-z]+)\s*([{(])/gim
  let match: RegExpExecArray | null
  let complete = true
  while ((match = entry.exec(text))) {
    const key = /^\s*([^\s,{}()]+)\s*,/.exec(text.slice(entry.lastIndex))
    if (!/^(?:comment|preamble|string)$/i.test(match[1])) {
      if (key) entries.set(key[1], '')
      else complete = false
    }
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
        entry.lastIndex = i
        break
      }
    }
    if (entry.lastIndex === text.length) complete = false
  }
  return { entries, complete }
}

export class Bibliographies {
  private cache = new WeakMap<TFile, { mtime: number, size: number, entries: Promise<Bibliography | undefined> }>()
  private vault: Vault
  constructor(vault: Vault) { this.vault = vault }

  invalidate(file: TFile) { this.cache.delete(file) }

  private read(file: TFile) {
    const previous = this.cache.get(file)
    const { mtime, size } = file.stat
    if (previous?.mtime === mtime && previous.size === size) return previous.entries
    const entries: Promise<Bibliography | undefined> = this.vault.cachedRead(file).then(source => {
      const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
      if (/\.bib(?:tex|latex)?$/i.test(file.path)) return bibEntries(text)
      if (/\.json$/i.test(file.path)) {
        try { return cslEntries(JSON.parse(text)) } catch { return undefined }
      }
      if (/\.ya?ml$/i.test(file.path)) return cslEntries(yamlValue(text))
      return undefined
    }, () => {
      if (this.cache.get(file)?.entries === entries) this.cache.delete(file)
      return undefined
    })
    this.cache.set(file, { mtime, size, entries })
    return entries
  }

  async sources(doc: QuartoDocument, file: TFile) {
    const files = await Promise.all(doc.bibliographies.map(async path => {
      const source = /\.(?:bib(?:tex|latex)?|json|ya?ml)$/i.test(path) && !/^(?:[\w+.-]+:|\/\/|\.\.\/|\\)/.test(path) && this.vault.getFileByPath(path)
      return { path, ...(source ? await this.read(source) : undefined) }
    }))
    if (doc.metadata.references !== undefined) files.unshift({ path: file.path, ...cslEntries(doc.metadata.references) })
    return files
  }

  async suggestions(doc: QuartoDocument, file: TFile, query: string, limit: number) {
    const found = new Set<string>(), suggestions: { id: string, title: string, path: string }[] = []
    const term = query.toLowerCase()
    for (const { path, entries } of await this.sources(doc, file)) {
      if (!entries) continue
      for (const [id, title] of entries) {
        if (found.has(id) || !id.toLowerCase().includes(term)) continue
        found.add(id)
        suggestions.push({ id, title, path })
        if (suggestions.length >= limit) return suggestions
      }
    }
    return suggestions
  }
}
