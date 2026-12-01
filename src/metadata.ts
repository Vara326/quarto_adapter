import { parseDocument } from 'yaml'

export type Metadata = Record<string, unknown>

export function emptyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

export function mapping(value: unknown): Metadata {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Metadata : {}
}

export function yamlValue(source: string): unknown {
  try {
    const document = parseDocument(source, { logLevel: 'silent' })
    return document.errors.length ? undefined : document.toJS()
  } catch {
    return undefined
  }
}

export function readYaml(source: string) { return mapping(yamlValue(source)) }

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

export function bibliographyPaths(value: unknown, source: string, root?: string): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap(path => typeof path === 'string' ? resolvePath(source, path, root) ?? [] : [])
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
