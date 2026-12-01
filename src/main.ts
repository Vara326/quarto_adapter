import { Plugin } from 'obsidian'
import { NoteIndex } from './indexing'
import { adaptNativeViews } from './native-views'
import { Navigation } from './navigation'
import { adaptReading } from './reading'
import { quartoEditor } from './editor'
import { registerNewNote } from './create-note'
import { ProjectFiles } from './projects'
import { registerFormatting } from './formatting'

export default class QuartoAdapter extends Plugin {
  async onload() {
    const registry = (this.app as unknown as { viewRegistry?: { getTypeByExtension?(ext: string): string | undefined } }).viewRegistry
    const registered = registry?.getTypeByExtension?.('qmd')
    if (registered && registered !== 'markdown') throw new Error('另一个插件已为 .qmd 注册专用视图。')
    const extensions = ['qmd', 'rmd', 'rmarkdown'].filter(ext => !registry?.getTypeByExtension?.(ext))
    if (extensions.length) this.registerExtensions(extensions, 'markdown')
    registerNewNote(this)
    const projects = new ProjectFiles(this)
    const index = new NoteIndex(this)
    index.start()
    adaptNativeViews(this)
    const navigation = new Navigation(this, index, projects)
    navigation.start()
    adaptReading(this, navigation, projects)
    this.registerEditorExtension(quartoEditor(navigation, projects))
    await registerFormatting(this)
  }
}
