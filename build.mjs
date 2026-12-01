import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { zipSync } from 'fflate'

const output = 'dist/quarto-adapter'
const licenseFiles = ['LICENSE', 'THIRD-PARTY-NOTICES.txt']
const licenses = await Promise.all(licenseFiles.map(file => readFile(file, 'utf8')))
await mkdir(output, { recursive: true })
await build({
  entryPoints: ['src/main.ts'],
  outfile: `${output}/main.js`,
  bundle: true,
  format: 'cjs',
  target: 'es2022',
  external: ['obsidian', '@codemirror/*', '@lezer/*'],
  minify: true,
  legalComments: 'none',
  footer: { js: JSON.stringify(licenses.join('\n\n')) }
})
const assets = ['manifest.json', 'styles.css', ...licenseFiles]
await Promise.all(assets.map(file => copyFile(file, `${output}/${file}`)))
const entries = await Promise.all([...assets, 'main.js'].map(async file =>
  [`quarto-adapter/${file}`, await readFile(`${output}/${file}`)]))
await writeFile('dist/quarto-adapter.zip', zipSync(Object.fromEntries(entries), { level: 9, mtime: new Date(1980, 0, 1) }))
