# Quarto Adapter

**English** · **[简体中文](README.zh-CN.md)**

Quarto Adapter is an Obsidian plugin that lets you create, edit, and read Quarto documents (`.qmd`) directly in Obsidian, with support for common Quarto syntax and Obsidian’s note-taking features.

If you use Obsidian to manage your notes and Quarto to write academic documents, data analysis reports, or study notes, this plugin brings the two together. You can write and organize your notes in Obsidian and use Quarto to run code or publish when you need to, all from the same file.

![Quarto Adapter in use in Obsidian](assets/obsidian-quarto.png)

## Features

### Editing and managing notes

- Open and edit `.qmd` files directly in Obsidian.
- You can also open `.Rmd` and `.rmarkdown` files in the Markdown editor if another plugin has not registered those extensions. The Quarto editing, reading, and indexing features described below apply only to `.qmd` files.
- Work in Live Preview, Source mode, or Reading view.
- Create Quarto notes from the context menu or the command palette.
- Use Obsidian’s full-text search, outline, internal links, backlinks, note embeds, and Properties sidebar.
- Use Obsidian’s **Rename heading** command on a `.qmd` heading to update links and embeds pointing to it in `.md` and `.qmd` notes. Editing the heading directly leaves links unchanged.
- The interface supports English and Simplified Chinese, following Obsidian’s language or the system language automatically.

### Quarto syntax

The plugin supports the following Quarto document elements.

- Callouts
- Tabsets
- Figures, captions, and subfigure layouts
- Column layouts
- Equations and theorems
- List tables
- Code cells, code folding, and line numbers
- Mermaid and Graphviz diagrams
- Project variables

You can read these elements directly in Obsidian without rendering the document with Quarto each time.

### Cross-references and citations

- Cross-reference sections, figures, tables, equations, and more, with numbering and previews in Reading view.
- Type `@` to complete a cross-reference label or find and insert a citation by title, author, year, or citation key.
- Use the command palette to search for Quarto labels and jump to them.
- By default, suggestions, navigation, and diagnostics look for labels in the current Quarto project and files included in the document. To search the entire vault, enable **Cross-project references** under **Editing** in the plugin settings.
- References can come from BibTeX, BibLaTeX, CSL JSON, or CSL YAML files in your vault or from inline `references` entries in the document.
- Reading view shows author–year citations. Hover over a citation or focus it with the keyboard to see the title and full author list. If the entry has a DOI, follow the link to open the original work. Quarto applies the document’s CSL style when you render it.

In the plugin settings, you can adjust reference and citation suggestions, numbering and previews, code folding, and image previews.

### Document diagnostics

When you open or edit a `.qmd` note, the plugin automatically checks for problems such as broken references and citations, duplicate labels, YAML syntax errors, unclosed blocks, and missing local files.

Click **Quarto** in the desktop status bar or run **Show Quarto document diagnostics** to see the results in the sidebar. Click a line number to jump to the source. You can also turn off automatic checks in the plugin settings and run a check from the sidebar when needed.

### Quarto formatting

Run **Format current Quarto note** to format the entire `.qmd` file offline while preserving the contents of code blocks. A single undo restores the whole note.

**Format on save** and **Format while typing** are off by default. You can enable them independently in the plugin settings. The first formats the entire note on save, including autosave. The second tidies up the heading or fenced block you just typed.

## Installation

Requires Obsidian 1.15.1 or later.

Open **Settings → Community plugins → Browse**, search for **Quarto Adapter**, then select **Install** and **Enable**. You can also open the plugin from the [community directory](https://community.obsidian.md/plugins/quarto-adapter).

### Manual installation

1. Go to the [Releases](https://github.com/Vara326/quarto_adapter/releases) page and download `main.js`, `manifest.json`, and `styles.css` from the same release.
2. Place all three files in your vault’s `.obsidian/plugins/quarto-adapter/` folder. Create the folder if needed.
3. Open Obsidian and go to **Settings → Community plugins**.
4. Refresh the plugin list and enable Quarto Adapter.

## Usage

After installing and enabling the plugin, click a `.qmd` file in your vault to start editing.

To create a Quarto note, right-click a folder and choose **New Quarto note**, or run the same command from the command palette.

If an `include`, `embed`, or `video` shortcode points to an HTTP or HTTPS URL, the plugin displays it as a link. Clicking the link opens the URL from the document in your browser.

Most other actions work the same way as they do in regular Obsidian notes.

## How Quarto Adapter works with Quarto

Quarto Adapter helps you edit, read, and manage Quarto documents in Obsidian.

The plugin does not run code or replace Quarto’s document renderer. You can use Quarto to run code in languages such as R and Python, generate results, or export your document as HTML, PDF, or another format.

## Feedback

If you run into a problem, find Quarto syntax the plugin does not yet support, or have a feature suggestion, please [open an issue](https://github.com/Vara326/quarto_adapter/issues).

## License

This project is licensed under the [MIT License](LICENSE).

For copyright and license information about third-party dependencies, see [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES.txt).
