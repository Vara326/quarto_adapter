import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { zipSync } from 'fflate'

const output = 'dist/quarto-adapter'
const licenseFiles = ['LICENSE', 'THIRD-PARTY-NOTICES.txt']
const licenses = await Promise.all(licenseFiles.map(file => readFile(file, 'utf8')))
await mkdir(output, { recursive: true })
const worker = await build({
  entryPoints: ['src/format-worker.ts'],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2022',
  loader: { '.wasm': 'binary' },
  define: { 'import.meta.url': '""' },
  legalComments: 'none',
  minify: true
})
await build({
  entryPoints: ['src/main.ts'],
  outfile: `${output}/main.js`,
  bundle: true,
  format: 'cjs',
  target: 'es2022',
  external: ['obsidian', '@codemirror/*', '@lezer/*'],
  plugins: [{
    name: 'quarto-format-worker',
    setup(build) {
      build.onResolve({ filter: /^quarto-format-worker$/ }, () => ({ path: 'formatter', namespace: 'worker' }))
      build.onLoad({ filter: /.*/, namespace: 'worker' }, () => ({ contents: worker.outputFiles[0].text, loader: 'text' }))
    }
  }],
  minify: true,
  legalComments: 'none',
  footer: { js: JSON.stringify(licenses.join('\n\n')) }
})
const assets = ['manifest.json', 'styles.css', ...licenseFiles]
await Promise.all(assets.map(file => copyFile(file, `${output}/${file}`)))
const entries = await Promise.all([...assets, 'main.js'].map(async file =>
  [`quarto-adapter/${file}`, await readFile(`${output}/${file}`)]))
await writeFile('dist/quarto-adapter.zip', zipSync(Object.fromEntries(entries), { level: 9, mtime: new Date(1980, 0, 1) }))
