import { isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml'

export type Metadata = Record<string, unknown>

export function emptyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

export function mapping(value: unknown): Metadata {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Metadata : {}
}

type YamlIssue = (line: number, code: string) => void
interface YamlFields { keys: ReadonlySet<string>, read: (key: string, source: string, line: number) => void }

export function yamlValue(source: string, onIssue?: YamlIssue, fields?: YamlFields): unknown {
  try {
    const lineCounter = fields && source.includes('@') ? new LineCounter() : undefined
    const document = parseDocument(source, { logLevel: 'silent', lineCounter })
    if (document.errors.length) {
      if (onIssue) for (const error of document.errors) onIssue((error.linePos?.[0].line ?? 1) - 1, error.code)
      return undefined
    }
    const result: unknown = document.toJS()
    if (fields && lineCounter && isMap(document.contents)) for (const { key, value } of document.contents.items) {
      if (!isScalar(key) || typeof key.value !== 'string' || !fields.keys.has(key.value)) continue
      for (const part of isSeq(value) ? value.items : [value]) {
        if (isScalar(part) && typeof part.value === 'string' && part.value.includes('@') && part.range && !part.tag) {
          fields.read(key.value, source.slice(part.range[0], part.range[1]), lineCounter.linePos(part.range[0]).line - 1)
        }
      }
    }
    return result
  } catch {
    onIssue?.(0, 'BAD_ALIAS')
    return undefined
  }
}

export function readYaml(source: string, onIssue?: YamlIssue, fields?: YamlFields) {
  const value = yamlValue(source, onIssue, fields)
  if (value != null && (typeof value !== 'object' || Array.isArray(value))) onIssue?.(0, 'EXPECTED_MAP')
  return mapping(value)
}

export function mergeMetadata(base: Metadata, extra: Metadata): Metadata {
  const result = Object.assign(emptyRecord<unknown>(), base)
  for (const [key, value] of Object.entries(extra)) {
    const before = result[key]
    if (before !== undefined && (Array.isArray(before) || Array.isArray(value))) result[key] = [...new Set([before, value].flat())]
    else if (before && value && typeof before === 'object' && typeof value === 'object') result[key] = mergeMetadata(mapping(before), mapping(value))
    else result[key] = value
  }
  return result
}

export interface ProjectContext {
  metadata: Metadata
  variables: Metadata
  root?: string
  bibliographies: string[]
}

export function resolvePath(sourcePath: string, relative: string, root?: string) {
  if (!relative || /^(?:[\w+.-]+:|\/\/|\\)/.test(relative)) return undefined
  const pieces = relative.startsWith('/') ? (root ? root.split('/') : []) : sourcePath.split('/').slice(0, -1)
  for (const part of relative.split('/')) {
    if (part === '..') {
      if (!pieces.length) return undefined
      pieces.pop()
    } else if (part && part !== '.') pieces.push(part)
  }
  return pieces.join('/')
}

export function resourcePath(url: string, path: string, root?: string) {
  const raw = url.replace(/^<([\s\S]*)>$/, '$1').split(/[?#]/, 1)[0]
  if (!raw || /[{}`\n]|^(?:[\w+.-]+:|[/\\]{2})/.test(raw)) return
  const unescaped = raw.replace(/\\([!-/:-@[-`{-~])/g, '$1')
  let decoded: string
  try { decoded = decodeURIComponent(unescaped) } catch { decoded = unescaped }
  if (!/[\r\n]/.test(decoded)) return resolvePath(path, decoded, root)
}

export function bibliographyPaths(value: unknown, source: string, root?: string): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap(path => {
    if (typeof path !== 'string' || !path) return []
    if (path.startsWith('\\')) return path
    const relative = path.replaceAll('\\', '/')
    return resolvePath(source, relative, root) ?? path
  })
}

export function htmlMetadata(metadata?: Metadata) {
  return mapping(mapping(metadata?.format).html)
}

export function scalar(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return String(value)
}

export function metadataValue(metadata: Metadata, path: string): unknown {
  let value: unknown = metadata
  for (const key of path.match(/(?:\\\.|[^.])+/g) ?? []) {
    if (Array.isArray(value) && /^[1-9]\d*$/.test(key)) { value = value[Number(key) - 1]; continue }
    const record = mapping(value)
    const name = key.replace(/\\\./g, '.')
    if (!Object.hasOwn(record, name)) return undefined
    value = record[name]
  }
  return value
}
