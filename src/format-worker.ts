import wasm from '../vendor/panache/panache_wasm_bg.wasm'
import { initSync } from '../vendor/panache/bindings.mjs'
import { formatContent, formatEdits, type FormatEdit, type FormatScope } from './format-content'
import { typedRegion, type TypedLine } from './format-typing'

export type FormatResponse = { id: number, edits: FormatEdit[] } | { id: number, error: string }

function respond(response: FormatResponse) { self.postMessage(response) }

initSync({ module: wasm })
self.onmessage = ({ data }: MessageEvent<{ id: number, source: string, scope: FormatScope | TypedLine }>) => {
  const { id, source, scope } = data
  try {
    const region = typeof scope === 'string' ? { from: 0, to: source.length, scope } : typedRegion(source, scope)
    if (!region) { respond({ id, edits: [] }); return }
    const input = source.slice(region.from, region.to)
    const result = formatContent(input, region.scope)
    const edits = formatEdits(input, result).map(edit => ({ ...edit, from: region.from + edit.from, to: region.from + edit.to }))
    respond({ id, edits })
  } catch (error) {
    respond({ id, error: String(error) })
  }
}
