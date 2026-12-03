import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'

async function debugPort(profile, signal) {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const data = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    const port = Number(data.split('\n')[0])
    if (port > 0) return port
    await wait(100, undefined, { signal })
  }
  throw new Error('Obsidian 未在独立桌面启动')
}

async function within(promise, milliseconds, operation) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(operation + ' 超时')), milliseconds)
    })])
  } finally { clearTimeout(timer) }
}

export async function openObsidian(template) {
  if (process.platform !== 'win32') {
    const vault = resolve(template ?? '.local/QuartoAdapterQA')
    const execute = promisify(execFile)
    return { vault, cli: async (...args) => (await execute('obsidian', ['vault=' + basename(vault), ...args],
      { timeout: 30000 })).stdout.trim(), async [Symbol.asyncDispose]() {} }
  }
  const root = await mkdtemp(join(tmpdir(), 'quarto-adapter-'))
  const vault = join(root, 'QuartoAdapterQA'), profile = join(root, 'profile')
  const config = join(vault, '.obsidian'), plugin = join(config, 'plugins', 'quarto-adapter')
  let launcher, exited, browser, page
  const close = async () => {
    try {
      if (page && !page.isClosed()) {
        await within(page.evaluate(profile => {
          const app = require('@electron/remote').app
          if (app.getPath('userData') === profile) setTimeout(() => app.quit(), 0)
        }, profile), 2000, '关闭测试实例').catch(() => {})
      }
      await browser?.close()
    } finally {
      launcher?.stdin.end()
      try { await exited } finally { await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }) }
    }
  }
  try {
    await mkdir(plugin, { recursive: true })
    await mkdir(profile)
    const source = template ? resolve(template, '.obsidian/plugins/quarto-adapter') : fileURLToPath(new URL('../dist/quarto-adapter/', import.meta.url))
    const id = randomBytes(8).toString('hex')
    await writeFile(join(profile, 'obsidian.json'), JSON.stringify({ vaults: { [id]: { path: vault, ts: Date.now(), open: true } }, updateDisabled: true }))
    await writeFile(join(config, 'app.json'), JSON.stringify({ alwaysUpdateLinks: true }))
    const script = fileURLToPath(new URL('./obsidian-desktop.ps1', import.meta.url))
    launcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', script, profile],
      { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true })
    exited = new Promise((done, fail) => { launcher.once('error', fail); launcher.once('exit', done) })
    const startup = new AbortController()
    exited.then(code => startup.abort(Error('Obsidian 启动程序已退出，退出码 ' + code)), error => startup.abort(error))
    const port = await debugPort(profile, startup.signal)
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true })
    const context = browser.contexts()[0]
    context.setDefaultTimeout(30000)
    page = context.pages()[0] ?? await context.waitForEvent('page')
    await page.waitForFunction(() => window.app?.workspace?.layoutReady && typeof window.handleCli === 'function')
    const cli = (...args) => within(page.evaluate(argv => window.handleCli(argv), args), 30000, args[0])
    assert.equal(resolve(await cli('vault', 'info=path')), vault)
    for (const name of ['main.js', 'styles.css', 'manifest.json']) await copyFile(join(source, name), join(plugin, name))
    await page.evaluate(async () => {
      await app.plugins.loadManifests()
      await app.plugins.setEnable(true)
      await app.plugins.enablePluginAndSave('quarto-adapter')
      if (!app.plugins.plugins['quarto-adapter']) throw Error('临时库未能加载 Quarto Adapter')
    })
    return { vault, cli, [Symbol.asyncDispose]: close }
  } catch (error) {
    await close()
    throw error
  }
}
