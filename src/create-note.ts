import { Modal, Notice, Plugin, TFolder, normalizePath } from 'obsidian'
import { label } from './language'

export function registerNewNote(plugin: Plugin) {
  const { app } = plugin
  const name = label('新建 Quarto 笔记', 'New Quarto note')
  const open = (folder: TFolder) => {
    const modal = new Modal(app)
    modal.setTitle(name)
    const form = modal.contentEl.createEl('form', { cls: 'qmd-new-note' })
    const field = form.createEl('label', { text: folder.path === '/' ? label('文件名', 'File name') : label(folder.path + ' 中的文件名', 'File name in ' + folder.path) })
    const input = field.createEl('input', { type: 'text', attr: { placeholder: label('研究笔记.qmd', 'Research note.qmd'), required: 'true' } })
    const submit = form.createEl('button', { cls: 'mod-cta', text: label('创建', 'Create'), type: 'submit' })
    form.onsubmit = async event => {
      event.preventDefault()
      const name = input.value.trim().replace(/\.qmd$/i, '')
      if (!name || /[\\/:*?"<>|]/.test(name) || /[. ]$/.test(name)) {
        new Notice(label('请输入有效的文件名。', 'Enter a valid file name.'))
        return
      }
      submit.disabled = true
      try {
        const path = normalizePath(folder.path + '/' + name + '.qmd')
        if (app.vault.getAbstractFileByPath(path)) { new Notice(label('同名文件已存在。', 'A file with that name already exists.')); return }
        const file = await app.vault.create(path, '')
        modal.close()
        await app.workspace.getLeaf(false).openFile(file)
      } catch (error) { new Notice(label('无法创建 Quarto 笔记。', 'Could not create the Quarto note.') + ' ' + String(error)) }
      finally { submit.disabled = false }
    }
    modal.open()
    input.focus()
  }
  plugin.addCommand({ id: 'new-qmd', name,
    callback: () => open(app.fileManager.getNewFileParent(app.workspace.getActiveFile()?.path ?? '')) })
  plugin.registerEvent(app.workspace.on('file-menu', (menu, file) => {
    if (file instanceof TFolder) menu.addItem(item => item.setTitle(name).setIcon('file-plus').onClick(() => open(file)))
  }))
}
