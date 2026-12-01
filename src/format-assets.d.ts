declare module '*.wasm' {
  const bytes: Uint8Array
  export default bytes
}
declare module 'quarto-format-worker' {
  const source: string
  export default source
}
