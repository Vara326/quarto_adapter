import type { TFile, Vault } from 'obsidian'
import { bibAuthors, bibText, readBibTeX } from './bibtex.ts'
import { crossrefId } from './inline.ts'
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

export const isBibliographyPath = (path: string) => /\.(?:bib(?:tex|latex)?|json|ya?ml)$/i.test(path)

const searchVariants: Record<string, string> = { æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', ß: 'ss', '‘': "'", '’': "'", '“': '"', '”': '"' }

function searchable(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[‘’“”æœøłß\u2010-\u2015\u2212]/g, char => searchVariants[char] ?? '-')
}

function searchWords(query: string) {
  return searchable(query.replaceAll('，', ' ')).replace(/,(?=\s)/g, ' ').trim().split(/\s+/)
}

function matchesWords(search: string, words: string[]) {
  return words.length === 1 ? search.includes(words[0]) : words.every(word => search.includes(word))
}

export function matchesCitation(citation: Citation, query: string) {
  return matchesWords(citation.search, searchWords(query))
}

function doiUrl(value?: string) {
  if (!value) return
  const id = value.trim().replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, '')
  if (!/^10\.\d{4,9}\/[^\s\\]+$/u.test(id)) return
  for (let index = 0; index < id.length; index++) {
    const code = id.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return
  }
  return 'https://doi.org/' + id.replace(/[#?]/g, c => encodeURIComponent(c))
}

const cslEntities: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' }

function cslText(value: unknown) {
  return scalar(value)?.replace(/<\/?(?:i|b|sub|sup|sc)\s*>|<\/?span(?:\s[^<>]*)?>/gi, '')
    .replace(/&(amp|quot|apos|lt|gt|nbsp|#\d+|#x[\da-f]+);/gi, (match, name: string) => {
      const entity = name.toLowerCase()
      if (!entity.startsWith('#')) return cslEntities[entity]
      const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    })
    .replace(/\s+/g, ' ').trim() ?? ''
}

function citation(id: string, title: string, authors: Author[], date?: string, doi?: string): Citation {
  const year = date?.match(/(?:^|[^\d])(\d{4}[a-z]?)(?!\d)/i)?.[1] ?? ''
  const search = searchable([id, title, ...authors.map(a => a.name), year].join('\n'))
  return { id, title, authors, year, doi, search }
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

function cslDate(value: unknown) {
  const first: unknown = Array.isArray(value) ? value[0] : value
  const date = mapping(first), parts = date['date-parts']
  const start: unknown = Array.isArray(parts) && Array.isArray(parts[0]) ? parts[0][0] : undefined
  return scalar(start ?? date.year ?? date.literal ?? date.raw ?? first)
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
    entries.set(key, citation(key, cslText(title), cslAuthors(author),
      cslDate(issued) ?? scalar(year), doiUrl(scalar(DOI)) ?? doiUrl(scalar(URL))))
  }
  return { entries, complete }
}

const bibFields = new Set(['title', 'author', 'year', 'date', 'doi', 'url', 'crossref'])

function bibEntries(text: string): Bibliography {
  const entries = new Map<string, Citation>()
  const parents = new Map<string, string>()
  const complete = readBibTeX(text, bibFields, (id, fields) => {
    if (entries.has(id)) return
    const fieldDoi = (name: string) => doiUrl(fields.get(name)?.replace(/\\([_%&#])/g, '$1'))
    const doi = fieldDoi('doi') ?? fieldDoi('url')
    const entry = citation(id, bibText(fields.get('title')), bibAuthors(fields.get('author')), fields.get('year') || fields.get('date'), doi)
    entries.set(id, entry)
    const parent = fields.get('crossref')?.trim()
    if (!entry.year && parent) parents.set(id, parent)
  })
  for (const id of parents.keys()) {
    const chain = new Set<string>()
    let current = id, year = ''
    while (!chain.has(current)) {
      year = entries.get(current)?.year ?? ''
      const next = parents.get(current)
      if (year || !next) break
      chain.add(current)
      current = next
    }
    for (const child of chain) {
      parents.delete(child)
      if (!year) continue
      const { title, authors, doi } = entries.get(child)!
      entries.set(child, citation(child, title, authors, year, doi))
    }
  }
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
    const { path, stat: { mtime, size } } = file
    if (previous?.mtime === mtime && previous.size === size) return previous.data
    const cached = { mtime, size, data: undefined as Library | Promise<Library> }
    cached.data = this.vault.cachedRead(file).then(source => {
      if (this.cache.get(file) !== cached) return this.cache.get(file)?.data
      const parsed = parseLibrary(path, source)
      cached.data = parsed
      return parsed
    }, () => {
      if (this.cache.get(file) !== cached) return this.cache.get(file)?.data
      this.cache.delete(file)
    })
    this.cache.set(file, cached)
    return cached.data
  }

  private libraries(doc: QuartoDocument, path: string, preferLast: boolean) {
    const paths = preferLast ? [...doc.bibliographies].reverse() : doc.bibliographies
    const files = paths.map(path => {
      const source = isBibliographyPath(path) && !/^(?:[\w+.-]+:|\/\/|\.\.\/|\\)/.test(path) && this.vault.getFileByPath(path)
      return { path, data: source ? this.read(source) : undefined }
    })
    const references = doc.defaults.references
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

  sources(doc: QuartoDocument, file: TFile, preferLast = false) {
    return Promise.all(this.libraries(doc, file.path, preferLast).map(async ({ path, data }) => ({ path, ...await data })))
  }

  forReading(doc: QuartoDocument, path: string, refresh: () => void): CitationLookup | undefined {
    const entries: Map<string, Citation>[] = [], pending: Promise<Library>[] = []
    for (const { data } of this.libraries(doc, path, true)) {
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
    if (limit <= 0) return []
    const words = searchWords(query), term = words[0]
    const ranksByKey = words.length === 1
    const matches: { id: string, title: string, path: string, citation: Citation }[][] = [[], [], []]
    const previous: ReadonlyMap<string, Citation>[] = []
    for (const { path, entries } of await this.sources(doc, file, true)) {
      if (!entries) continue
      for (const [id, entry] of entries) {
        const search = entry.search
        if (!matchesWords(search, words)) continue
        const prefix = ranksByKey && search.startsWith(term)
        const rank = prefix ? (search[term.length] === '\n' ? 0 : 1) : 2
        if (matches[rank].length >= limit || previous.length && previous.some(library => library.has(id)) || /[{}\s]/u.test(id)) continue
        if (doc.exampleLabels.has(id) || doc.defaults.crossref !== false && crossrefId(id, doc.crossrefKinds)) continue
        matches[rank].push({ id, title: entry.title, path, citation: entry })
        if (!term && matches[1].length === limit) return matches[1]
        if (!ranksByKey && matches[2].length === limit) return matches[2]
      }
      previous.push(entries)
    }
    return matches.flat().slice(0, limit)
  }
}
