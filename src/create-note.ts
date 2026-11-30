import { Modal, Notice, Plugin, TFolder, normalizePath } from 'obsidian'

export function registerNewNote(plugin: Plugin) {
  const { app } = plugin
  const open = (folder: TFolder) => {
    const modal = new Modal(app)
    modal.setTitle('新建 Quarto 笔记')
    const form = modal.contentEl.createEl('form', { cls: 'qmd-new-note' })
    const label = form.createEl('label', { text: folder.path === '/' ? '文件名' : folder.path + ' 中的文件名' })
    const input = label.createEl('input', { type: 'text', attr: { placeholder: '研究笔记.qmd', required: 'true' } })
    const submit = form.createEl('button', { cls: 'mod-cta', text: '创建', type: 'submit' })
    form.onsubmit = async event => {
      event.preventDefault()
      const name = input.value.trim().replace(/\.qmd$/i, '')
      if (!name || /[\\/:*?"<>|]/.test(name) || /[. ]$/.test(name)) {
        new Notice('请输入有效的文件名。')
        return
      }
      submit.disabled = true
      try {
        const path = normalizePath(folder.path + '/' + name + '.qmd')
        if (app.vault.getAbstractFileByPath(path)) { new Notice('同名文件已存在。'); return }
        const file = await app.vault.create(path, '')
        modal.close()
        await app.workspace.getLeaf(false).openFile(file)
      } catch (error) { new Notice(String(error)) }
      finally { submit.disabled = false }
    }
    modal.open()
    input.focus()
  }
  plugin.addCommand({ id: 'new-qmd', name: '新建 Quarto 笔记',
    callback: () => open(app.fileManager.getNewFileParent(app.workspace.getActiveFile()?.path ?? '')) })
  plugin.registerEvent(app.workspace.on('file-menu', (menu, file) => {
    if (file instanceof TFolder) menu.addItem(item => item.setTitle('新建 Quarto 笔记').setIcon('file-plus').onClick(() => open(file)))
  }))
}
