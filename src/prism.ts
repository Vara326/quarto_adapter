import { loadPrism as loadHostPrism } from 'obsidian'

export type PrismToken = string | { type: string, length: number, alias?: string | string[], content: PrismToken | PrismToken[] }

export interface Prism {
  languages: Record<string, unknown>
  tokenize(text: string, grammar: object): PrismToken[]
}

function isPrism(value: unknown): value is Prism {
  return value !== null && typeof value === 'object' &&
    'languages' in value && value.languages !== null && typeof value.languages === 'object' &&
    'tokenize' in value && typeof value.tokenize === 'function'
}

export async function loadPrism(): Promise<Prism> {
  const prism: unknown = await loadHostPrism()
  return isPrism(prism) ? prism : { languages: {}, tokenize: text => [text] }
}

export function grammarFor(prism: Prism, language: string) {
  const grammar = prism.languages[language]
  return Object.hasOwn(prism.languages, language) && grammar !== null && typeof grammar === 'object' ? grammar : undefined
}
