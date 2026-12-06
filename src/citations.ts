import type { TFile, Vault } from 'obsidian'
import { bibAuthors, bibText, readBibTeX } from './bibtex.ts'
import { mapping, scalar, yamlValue } from './metadata.ts'
import type { QuartoDocument } from './syntax.ts'

interface Author { name: string, family: string }
export interface Citation {
  id: string
  title: string
  authors: Author[]
  year: string
  doi?: string
  search: string
}
interface Bibliography { entries: Map<string, Citation>, complete: boolean }
type Library = Bibliography | undefined
export type CitationLookup = (id: string) => Citation | undefined

function searchable(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function doiUrl(value: string) {
  const id = value.trim().replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, '')
  if (!/^10\.\d{4,9}\/[^\s\\\u0000-\u001f\u007f]+$/u.test(id)) return
  return 'https://doi.org/' + id.replace(/[#?]/g, c => encodeURIComponent(c))
}

function cslText(value: unknown) {
  return scalar(value)?.replace(/<\/?(?:i|b|sub|sup|sc)>|<span class="(?:nocase|nodecor)">|<\/span>/gi, '')
    .replace(/\s+/g, ' ').trim() ?? ''
}

function citation(id: string, title: string, authors: Author[], date?: string, doi?: string): Citation {
  const year = date?.match(/(?:^|[^\d])(\d{4}[a-z]?)(?!\d)/i)?.[1] ?? ''
  const search = searchable([id, title, ...authors.map(a => a.name), year].join('\n'))
  return { id, title, authors, year, doi: doi && doiUrl(doi), search }
}

export function shortAuthors({ authors }: Citation) {
  if (!authors.length) return ''
  const first = authors[0].family
  if (authors.length === 1) return first
  const chinese = /\p{Script=Han}/u.test(first)
  if (authors.length > 2 || authors[1].name === 'others') return first + (chinese ? '等' : ' et al.')
  return first + (chinese ? '、' : ' & ') + authors[1].family
}

function cslAuthors(value: unknown): Author[] {
  if (!Array.isArray(value)) {
    const name = cslText(value)
    return name ? [{ name, family: name }] : []
  }
  return value.flatMap(person => {
    const author = mapping(person)
    const literal = cslText(author.literal ?? person)
    if (literal) return [{ name: literal, family: literal }]
    const family = [author['non-dropping-particle'], author.family].map(cslText).filter(Boolean).join(' ')
    const name = [author.given, author['dropping-particle'], family, author.suffix].map(cslText).filter(Boolean).join(' ')
    return name ? [{ name, family: family || name }] : []
  })
}

function cslEntries(data: unknown): Library {
  const records = Array.isArray(data) ? data : mapping(data).references
  if (!Array.isArray(records)) return
  const entries = new Map<string, Citation>()
  let complete = true
  for (const record of records) {
    const { id, title, author, issued, year, DOI, URL } = mapping(record)
    const key = scalar(id)
    if (!key) { complete = false; continue }
    if (entries.has(key)) continue
    const date = mapping(issued), parts = date['date-parts']
    const start = Array.isArray(parts) && Array.isArray(parts[0]) ? parts[0][0] : undefined
    entries.set(key, citation(key, cslText(title), cslAuthors(author),
      scalar(start ?? date.literal ?? date.raw ?? issued) ?? scalar(year), scalar(DOI) ?? scalar(URL)))
  }
  return { entries, complete }
}

function bibEntries(text: string): Bibliography {
  const entries = new Map<string, Citation>()
  const complete = readBibTeX(text, (id, fields) => {
    if (entries.has(id)) return
    const doi = (fields.get('doi') ?? fields.get('url'))?.replace(/\\([_%&#])/g, '$1')
    entries.set(id, citation(id, bibText(fields.get('title')), bibAuthors(fields.get('author')), fields.get('year') || fields.get('date'), doi))
  })
  return { entries, complete }
}

function parseLibrary(path: string, source: string): Library {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
  if (/\.bib(?:tex|latex)?$/i.test(path)) return bibEntries(text)
  if (/\.json$/i.test(path)) {
    try { return cslEntries(JSON.parse(text)) } catch { return }
  }
  return cslEntries(yamlValue(text))
}

export class Bibliographies {
  private cache = new WeakMap<TFile, { mtime: number, size: number, data: Library | Promise<Library> }>()
  private inline = new WeakMap<object, Library>()
  private vault: Vault
  constructor(vault: Vault) { this.vault = vault }

  invalidate(file: TFile) { this.cache.delete(file) }

  private read(file: TFile) {
    const previous = this.cache.get(file)
    const { mtime, size } = file.stat
    if (previous?.mtime === mtime && previous.size === size) return previous.data
    const cached = { mtime, size, data: undefined as Library | Promise<Library> }
    cached.data = this.vault.cachedRead(file).then(source => {
      const parsed = parseLibrary(file.path, source)
      cached.data = parsed
      return parsed
    }, () => {
      if (this.cache.get(file) === cached) this.cache.delete(file)
      return undefined
    })
    this.cache.set(file, cached)
    return cached.data
  }

  private libraries(doc: QuartoDocument, path: string) {
    const files = doc.bibliographies.map(path => {
      const source = /\.(?:bib(?:tex|latex)?|json|ya?ml)$/i.test(path) && !/^(?:[\w+.-]+:|\/\/|\.\.\/|\\)/.test(path) && this.vault.getFileByPath(path)
      return { path, data: source ? this.read(source) : undefined }
    })
    const references = doc.metadata.references
    if (references !== undefined) {
      let data: Library
      if (references && typeof references === 'object') {
        if (!this.inline.has(references)) this.inline.set(references, cslEntries(references))
        data = this.inline.get(references)
      }
      files.unshift({ path, data })
    }
    return files
  }

  sources(doc: QuartoDocument, file: TFile) {
    return Promise.all(this.libraries(doc, file.path).map(async ({ path, data }) => ({ path, ...await data })))
  }

  forReading(doc: QuartoDocument, path: string, refresh: () => void): CitationLookup | undefined {
    const entries: Map<string, Citation>[] = [], pending: Promise<Library>[] = []
    for (const { data } of this.libraries(doc, path)) {
      if (data instanceof Promise) pending.push(data)
      else if (data?.entries.size) entries.push(data.entries)
    }
    if (pending.length) void Promise.all(pending).then(loaded => { if (loaded.some(bib => bib?.entries.size)) refresh() })
    if (entries.length) return id => {
      for (const library of entries) {
        const entry = library.get(id)
        if (entry) return entry
      }
    }
  }

  async suggestions(doc: QuartoDocument, file: TFile, query: string, limit: number) {
    const found = new Set<string>(), words = searchable(query).trim().split(/\s+/)
    const matches: { id: string, title: string, path: string, citation: Citation }[][] = [[], [], []]
    for (const { path, entries } of await this.sources(doc, file)) {
      if (!entries) continue
      for (const [id, entry] of entries) {
        if (found.has(id)) continue
        found.add(id)
        if (!words.every(word => entry.search.includes(word))) continue
        const key = id.toLowerCase()
        const rank = words.length === 1 && key === words[0] ? 0 : words.length === 1 && key.startsWith(words[0]) ? 1 : 2
        if (matches[rank].length < limit) matches[rank].push({ id, title: entry.title, path, citation: entry })
        if (!query && matches[1].length >= limit) return matches[1]
      }
    }
    return matches.flat().slice(0, limit)
  }
}
