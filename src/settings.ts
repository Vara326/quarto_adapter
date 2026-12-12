import { Plugin, PluginSettingTab, type SettingDefinitionControl, type SettingDefinitionItem } from 'obsidian'
import { label } from './language'
import { mapping, type Metadata } from './metadata'

const defaults = {
  onSave: false, onType: false,
  suggestLabels: true, crossProjectReferences: false, suggestCitations: true, autoDiagnostics: true,
  numberReferences: true, previewReferences: true, previewCitations: true, foldCode: false, zoomImages: false
}
export type Preferences = typeof defaults
type Key = keyof Preferences
const sections = {
  formatting: ['onSave', 'onType'],
  editing: ['suggestLabels', 'crossProjectReferences', 'suggestCitations', 'autoDiagnostics'],
  reading: ['numberReferences', 'previewReferences', 'previewCitations', 'foldCode', 'zoomImages']
} as const

export class AdapterSettings extends PluginSettingTab {
  readonly values = { ...defaults }
  private pending = Promise.resolve()
  private listeners = new Set<(key: Key) => void>()

  constructor(private adapter: Plugin, private data: Metadata) {
    super(adapter.app, adapter)
    for (const [section, keys] of Object.entries(sections)) {
      const stored = mapping(data[section])
      for (const key of keys) if (typeof stored[key] === 'boolean') this.values[key] = stored[key]
    }
  }

  onChange(section: keyof typeof sections, callback: (key: Key) => void) {
    const listener = (key: Key) => { if (sections[section].some(item => item === key)) callback(key) }
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSettingDefinitions(): SettingDefinitionItem<Key>[] {
    const toggle = (key: Key, name: string, desc: string): SettingDefinitionControl<Key> =>
      ({ name, desc, control: { type: 'toggle', key, defaultValue: defaults[key] } })
    return [
      { type: 'group', heading: label('编辑', 'Editing'), items: [
        toggle('suggestLabels', label('补全交叉引用', 'Suggest cross-references'),
          label('输入 @ 时列出可以引用的 Quarto 标签。', 'Show matching Quarto labels when you type @.')),
        toggle('crossProjectReferences', label('跨项目引用', 'Cross-project references'),
          label('补全、跳转和诊断时，在整个笔记库中查找 Quarto 标签。关闭时仅查找当前项目和文档包含的文件。',
            'Search the entire vault for Quarto labels in suggestions, navigation, and diagnostics. Turn off to search only the current project and included files.')),
        toggle('suggestCitations', label('补全文献引用', 'Suggest citations'),
          label('输入 @ 后，按标题、作者、年份或引用键查找文献。', 'Type @ to find a reference by title, author, year, or citation key.')),
        toggle('autoDiagnostics', label('自动检查 Quarto 文档', 'Check Quarto documents automatically'),
          label('打开笔记或停止输入后更新文档诊断。', 'Update diagnostics when you open a note or pause typing.'))
      ] },
      { type: 'group', heading: label('阅读视图', 'Reading view'), items: [
        toggle('numberReferences', label('显示交叉引用编号', 'Show cross-reference numbers'),
          label('为公式、图表等显示编号，并在正文中用编号引用。关闭后，正文显示源文件中的标签。',
            'Number equations, figures, tables, and other targets. Turn this off to read references as source labels.')),
        toggle('previewReferences', label('悬停预览交叉引用', 'Preview cross-references on hover'),
          label('悬停在正文引用上时，预览当前笔记中对应的公式、图表或其他内容。',
            'Hover over a reference to preview its equation, figure, table, or other content in the current note.')),
        toggle('previewCitations', label('悬停预览文献', 'Preview citations on hover'),
          label('悬停或用键盘聚焦文献引用时，显示文献信息和 DOI 链接。',
            'Hover over a citation or focus it with the keyboard to see its details and DOI link.')),
        toggle('foldCode', label('默认折叠代码', 'Fold code by default'),
          label('文档或代码单元未指定 code-fold 时，折叠代码。', 'Fold code when the document or cell has no code-fold setting.')),
        toggle('zoomImages', label('默认允许放大图片', 'Enable image zoom by default'),
          label('文档未指定 lightbox 时，点击插图可放大查看。', 'Click a figure to enlarge it when the document has no lightbox setting.'))
      ] },
      { type: 'group', heading: label('格式化', 'Formatting'), items: [
        toggle('onSave', label('保存时格式化', 'Format on save'),
          label('Obsidian 保存编辑内容时，格式化当前 Quarto 笔记。', 'Format the current Quarto note when Obsidian saves your edits.')),
        toggle('onType', label('输入时格式化', 'Format while typing'),
          label('输入右花括号或按回车后，整理刚写好的 Quarto 标题或围栏块。', 'Tidy a Quarto heading or block after a closing brace or Enter.'))
      ] }
    ]
  }

  getControlValue(key: Key) { return this.values[key] }

  async setControlValue(key: Key, value: unknown) {
    if (typeof value !== 'boolean' || this.values[key] === value) return
    this.values[key] = value
    for (const refresh of this.listeners) refresh(key)
    const section = Object.entries(sections).find(([, keys]) => keys.some(item => item === key))![0]
    this.data = { ...this.data, [section]: { ...mapping(this.data[section]), [key]: value } }
    const save = () => this.adapter.saveData(this.data)
    this.pending = this.pending.then(save, save)
    await this.pending
  }
}
