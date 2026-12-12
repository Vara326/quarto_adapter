import { getLanguage, Plugin } from 'obsidian'
import { NoteIndex } from './indexing'
import { adaptNativeViews } from './native-views'
import { Navigation } from './navigation'
import { adaptReading } from './reading'
import { quartoEditor } from './editor'
import { registerNewNote } from './create-note'
import { ProjectFiles } from './projects'
import { registerFormatting } from './formatting'
import { label, resolveLanguage, setInterfaceLanguage } from './language'
import { mapping } from './metadata'
import { AdapterSettings } from './settings'
import { DocumentDiagnostics } from './diagnostics'

export default class QuartoAdapter extends Plugin {
  async onload() {
    setInterfaceLanguage(resolveLanguage(getLanguage(), navigator.language))
    const registry = (this.app as unknown as { viewRegistry?: { getTypeByExtension?(ext: string): string | undefined } }).viewRegistry
    const registered = registry?.getTypeByExtension?.('qmd')
    if (registered && registered !== 'markdown') throw new Error(label('另一个插件已为 .qmd 注册专用视图。', 'Another plugin has registered a dedicated view for .qmd files.'))
    const extensions = ['qmd', 'rmd', 'rmarkdown'].filter(ext => !registry?.getTypeByExtension?.(ext))
    if (extensions.length) this.registerExtensions(extensions, 'markdown')
    const settings = new AdapterSettings(this, mapping(await this.loadData()))
    this.addSettingTab(settings)
    registerNewNote(this)
    const projects = new ProjectFiles(this)
    const index = new NoteIndex(this, projects, settings.values)
    index.start()
    adaptNativeViews(this)
    const navigation = new Navigation(this, index, projects, settings.values)
    navigation.start()
    adaptReading(this, navigation, projects, settings)
    this.registerEditorExtension(quartoEditor(navigation, projects))
    new DocumentDiagnostics(this, projects, index, navigation, settings)
    registerFormatting(this, settings.values)
  }
}
