import workerSource from 'quarto-format-worker'
import type { FormatEdit, FormatScope } from './format-content'
import type { TypedLine } from './format-typing'
import type { FormatResponse } from './format-worker'

export class FormatClient {
  private worker?: Worker
  private id = 0
  private pending = new Map<number, { resolve: (edits: FormatEdit[]) => void, reject: (error: Error) => void, timer: number }>()

  async run(source: string, scope: FormatScope | TypedLine) {
    if (!this.worker) {
      const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }))
      try { this.worker = new Worker(url) } finally { URL.revokeObjectURL(url) }
      this.worker.onerror = event => this.close(new Error(event.message))
      this.worker.onmessageerror = () => this.close(new Error('Unreadable formatter response'))
      this.worker.onmessage = ({ data }: MessageEvent<FormatResponse>) => {
        const job = this.pending.get(data.id)
        if (!job) return
        this.pending.delete(data.id)
        window.clearTimeout(job.timer)
        if ('error' in data) job.reject(new Error(data.error))
        else job.resolve(data.edits)
      }
    }
    const id = ++this.id
    return new Promise<FormatEdit[]>((resolve, reject) => {
      const timer = window.setTimeout(() => this.close(new Error('Formatter did not respond')), 30000)
      this.pending.set(id, { resolve, reject, timer })
      try { this.worker!.postMessage({ id, source, scope }) }
      catch (error) {
        window.clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  close(error = new Error('Formatter stopped')) {
    if (this.worker) {
      this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null
      this.worker.terminate()
    }
    this.worker = undefined
    for (const job of this.pending.values()) {
      window.clearTimeout(job.timer)
      job.reject(error)
    }
    this.pending.clear()
  }
}
