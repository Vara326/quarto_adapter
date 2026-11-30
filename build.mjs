import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { zipSync } from 'fflate'

const output = 'dist/quarto-adapter'
await mkdir(output, { recursive: true })
await build({
  entryPoints: ['src/main.ts'],
  outfile: `${output}/main.js`,
  bundle: true,
  format: 'cjs',
  target: 'es2022',
  external: ['obsidian', '@codemirror/*', '@lezer/*'],
  minify: true,
  legalComments: 'none'
})
const assets = ['manifest.json', 'styles.css', 'THIRD-PARTY-NOTICES.txt']
await Promise.all(assets.map(file => copyFile(file, `${output}/${file}`)))
const entries = await Promise.all([...assets, 'main.js'].map(async file =>
  [`quarto-adapter/${file}`, await readFile(`${output}/${file}`)]))
await writeFile('dist/quarto-adapter.zip', zipSync(Object.fromEntries(entries), { level: 9 }))
