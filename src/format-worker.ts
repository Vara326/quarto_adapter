import wasm from '../vendor/panache/panache_wasm_bg.wasm'
import { initSync } from '../vendor/panache/bindings.mjs'
import { formatContent, formatEdits, type FormatScope } from './format-content'
import { typedRegion, type TypedLine } from './format-typing'

initSync({ module: wasm })
self.onmessage = ({ data }: MessageEvent<{ id: number, source: string, scope: FormatScope | TypedLine }>) => {
  const { id, source, scope } = data
  try {
    const region = typeof scope === 'string' ? { from: 0, to: source.length, scope } : typedRegion(source, scope)
    if (!region) { self.postMessage({ id, edits: [] }); return }
    const input = source.slice(region.from, region.to)
    const result = formatContent(input, region.scope)
    const edits = formatEdits(input, result).map(edit => ({ ...edit, from: region.from + edit.from, to: region.from + edit.to }))
    self.postMessage({ id, edits })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
}
