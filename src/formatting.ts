import { isolateHistory } from '@codemirror/commands'
import { Transaction, type Text } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { around } from 'monkey-around'
import { editorInfoField, getLanguage, MarkdownView, Notice, Plugin, PluginSettingTab, type SettingDefinitionItem } from 'obsidian'
import { FormatClient } from './format-client'
import type { FormatEdit } from './format-content'
import { isQmd } from './indexing'
import { mapping } from './metadata'

const chinese = () => /^zh(?:[-_]|$)/i.test(getLanguage() || navigator.language)
const label = (en: string, zh: string) => chinese() ? zh : en
interface Preferences { onSave: boolean, onType: boolean }

class FormatSettings extends PluginSettingTab {
  constructor(plugin: Plugin, private prefs: Preferences, private persist: () => Promise<void>) { super(plugin.app, plugin) }
  getSettingDefinitions(): SettingDefinitionItem<keyof Preferences>[] {
    return [
      {
        name: label('Format on save', '保存时格式化'),
        desc: label('Format the current Quarto note when Obsidian saves your edits.', 'Obsidian 保存编辑内容时，格式化当前 Quarto 笔记。'),
        control: { type: 'toggle', key: 'onSave', defaultValue: false }
      },
      {
        name: label('Format while typing', '输入时格式化'),
        desc: label('Tidy a Quarto heading or block after a closing brace or Enter.', '输入右花括号或按回车后，整理刚写好的 Quarto 标题或围栏块。'),
        control: { type: 'toggle', key: 'onType', defaultValue: false }
      }
    ]
  }
  getControlValue(key: keyof Preferences) { return this.prefs[key] }
  async setControlValue(key: keyof Preferences, value: unknown) {
    if (typeof value !== 'boolean' || this.prefs[key] === value) return
    this.prefs[key] = value
    await this.persist()
  }
}

export async function registerFormatting(plugin: Plugin) {
  const data = mapping(await plugin.loadData())
  const formatting = mapping(data.formatting)
  const prefs: Preferences = { onSave: formatting.onSave === true, onType: formatting.onType === true }
  plugin.addSettingTab(new FormatSettings(plugin, prefs, async () => {
    await plugin.saveData({ ...data, formatting: { ...formatting, ...prefs } })
  }))
  const client = new FormatClient()
  let active = true
  plugin.register(() => { active = false; client.close() })
  const saved = new WeakMap<EditorView, Text>()
  const pendingSaves = new WeakMap<EditorView, { doc: Text, done: Promise<boolean> }>()
  const currentFile = (cm: EditorView) => cm.state.field(editorInfoField, false)?.file
  const report = (error: unknown) => {
    if (!active) return
    console.error('Quarto Adapter', error)
    new Notice(label('Could not format the Quarto note. Your text was kept.', '无法格式化这篇 Quarto 笔记，已保留原文。'))
  }
  const apply = (cm: EditorView, edits: FormatEdit[]) => {
    if (!edits.length) return false
    cm.dispatch({ changes: edits,
      annotations: [Transaction.userEvent.of('quarto.format'), isolateHistory.of('full')] })
    return true
  }
  const formatDocument = async (cm: EditorView, automatic: boolean) => {
    const doc = cm.state.doc, file = currentFile(cm)
    if (!isQmd(file?.path) || cm.composing || automatic && saved.get(cm) === doc) return false
    try {
      const edits = await client.run(doc.toString(), 'document')
      if (!active || !cm.dom.isConnected || currentFile(cm) !== file || cm.state.doc !== doc || cm.composing || automatic && !prefs.onSave) return false
      const changed = apply(cm, edits)
      saved.set(cm, cm.state.doc)
      return changed
    } catch (error) {
      if (automatic) saved.set(cm, doc)
      report(error)
      return false
    }
  }
  const findEditor = (view: MarkdownView) => {
    const el = view.contentEl.querySelector<HTMLElement>('.markdown-source-view .cm-editor')
    return el && EditorView.findFromDOM(el)
  }
  plugin.addCommand({ id: 'format-qmd', name: label('Format current Quarto note', '格式化当前 Quarto 笔记'),
    editorCheckCallback: (checking, editor, info) => {
      if (!(info instanceof MarkdownView) || !isQmd(info.file?.path) || info.editor !== editor) return false
      const cm = findEditor(info)
      if (!cm || currentFile(cm) !== info.file || info.getMode() !== 'source') return false
      if (!checking) void formatDocument(cm, false)
      return true
    } })
  plugin.register(around(MarkdownView.prototype, { save: next => async function(this: MarkdownView, clear?: boolean) {
    const file = this.file
    const cm = prefs.onSave && this.app === plugin.app && isQmd(file?.path) && this.getMode() === 'source' && findEditor(this)
    if (!cm || currentFile(cm) !== file) return next.call(this, clear)
    const doc = cm.state.doc
    await next.call(this, clear)
    if (this.file !== file || currentFile(cm) !== file) return
    if (cm.state.doc !== doc) return next.call(this, clear)
    if (!active || !prefs.onSave || cm.composing || saved.get(cm) === doc) return
    let pending = pendingSaves.get(cm)
    if (pending?.doc !== doc) {
      pending = { doc, done: formatDocument(cm, true) }
      pendingSaves.set(cm, pending)
    }
    await pending.done
    if (pendingSaves.get(cm) === pending) pendingSaves.delete(cm)
    if (this.file === file && cm.state.doc !== doc) await next.call(this, clear)
  } }))
  const typing = ViewPlugin.fromClass(class {
    private pending = new Set<{ to: number }>()
    constructor(private cm: EditorView) {}
    destroy() { this.pending.clear() }
    complete(pos: number, entered: boolean) {
      const cm = this.cm, line = cm.state.doc.lineAt(pos), file = currentFile(cm)
      if (!prefs.onType || cm.composing || !isQmd(file?.path) || pos !== line.to ||
        !/^(?: {0,3}:{3,}|#{1,6}\s|!\[)/.test(line.text)) return
      if (!line.text.trimEnd().endsWith('}') && !(entered && /^ {0,3}:{3,}\s*$/.test(line.text))) return
      const job = { to: line.to }
      this.pending.add(job)
      void client.run(cm.state.doc.toString(), { from: line.from, to: line.to, number: line.number, entered }).then(edits => {
        if (this.pending.delete(job) && active && prefs.onType && !cm.composing && currentFile(cm) === file) apply(cm, edits)
      }).catch(error => { if (this.pending.delete(job)) report(error) })
    }
    update(update: ViewUpdate) {
      if (!update.docChanged) return
      update.changes.iterChangedRanges(from => {
        for (const job of this.pending) if (from <= job.to) this.pending.delete(job)
      })
      const transaction = update.transactions[0]
      if (transaction?.isUserEvent('undo') || transaction?.isUserEvent('redo')) {
        this.pending.clear()
        saved.set(this.cm, update.state.doc)
        return
      }
      if (!prefs.onType || !isQmd(currentFile(this.cm)?.path) || this.cm.composing || update.transactions.length !== 1 ||
        transaction.isUserEvent('input.type.compose') || !(transaction.isUserEvent('input.type') || transaction.annotation(Transaction.userEvent) === 'input') ||
        update.startState.selection.ranges.length !== 1 || !update.startState.selection.main.empty) return
      let completion: { pos: number, entered: boolean } | undefined
      let changes = 0
      update.changes.iterChanges((_from, _to, from, to, inserted) => {
        changes++
        const value = inserted.length <= 16 ? inserted.toString() : ''
        if (value === '}') completion = { pos: to, entered: false }
        if (/^\n[ \t]*$/.test(value)) completion = { pos: from, entered: true }
      })
      if (!completion || changes !== 1) return
      this.complete(completion.pos, completion.entered)
    }
  })
  const typeOver = (cm: EditorView) => {
    const { doc, selection } = cm.state, pos = selection.main.head
    if (!prefs.onType || cm.composing || !isQmd(currentFile(cm)?.path) || selection.ranges.length !== 1 ||
      !selection.main.empty || pos === doc.length || doc.sliceString(pos, pos + 1) !== '}') return
    queueMicrotask(() => {
      if (cm.state.doc === doc && cm.state.selection.main.head === pos + 1) cm.plugin(typing)?.complete(pos + 1, false)
    })
  }
  plugin.registerEditorExtension([typing, EditorView.domEventHandlers({
    keydown(event, view) { if (!event.isComposing && event.key === '}') typeOver(view) },
    beforeinput(event, view) { if (!event.isComposing && event.inputType === 'insertText' && event.data === '}') typeOver(view) },
    compositionend(event, view) {
      if (!prefs.onType || !event.data?.endsWith('}')) return
      const file = currentFile(view)
      if (!isQmd(file?.path)) return
      view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
        if (!active || !view.dom.isConnected || currentFile(view) !== file) return
        const { doc, selection } = view.state, pos = selection.main.head
        if (selection.ranges.length === 1 && selection.main.empty && pos >= event.data.length &&
          doc.sliceString(pos - event.data.length, pos) === event.data) view.plugin(typing)?.complete(pos, false)
      })
    }
  })])
}
