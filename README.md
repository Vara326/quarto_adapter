# Quarto Adapter

**English** · **[简体中文](README.zh-CN.md)**

Quarto Adapter is an Obsidian plugin that lets you create, edit, and read Quarto documents (`.qmd`) directly in Obsidian, with support for common Quarto syntax and Obsidian’s note-taking features.

If you use Obsidian to manage your notes and Quarto to write academic documents, data analysis reports, or study notes, this plugin brings the two together. You can write and organize your notes in Obsidian and use Quarto to run code or publish when you need to, all from the same file.

![Quarto Adapter in use in Obsidian](assets/obsidian-quarto.png)

## Features

### Editing and managing notes

- Open and edit `.qmd` files directly in Obsidian.
- Work in Live Preview, Source mode, or Reading view.
- Create Quarto notes from the context menu or the command palette.
- Use Obsidian’s full-text search, outline, internal links, backlinks, note embeds, and Properties sidebar.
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
- Type `@` while editing to find and complete cross-reference labels.
- Search for Quarto labels and jump to them from the command palette.
- Type `@` to search document and project references by title, author, year, or citation key. Results show the title, authors, year, and key. Select a result to insert its key. Sources can be BibTeX, BibLaTeX, CSL JSON, or CSL YAML files in the vault, or inline `references` entries.
- Reading view shows author–year citations. Hover over a citation or focus it with the keyboard to see the title and full author list. If the entry has a DOI, follow the link to open the original work. Quarto applies the document’s CSL style when you render it.

In the plugin settings, you can adjust reference and citation suggestions, numbering and previews, code folding, and image previews.

### Document diagnostics

When you open or edit a `.qmd` note, the plugin checks cross-references, duplicate labels, YAML syntax, and unclosed code fences, fenced divs, and display equations. It also checks local files used by images and the `include`, `embed`, and `video` shortcodes. If the document or project declares a bibliography, it checks citation keys in the text, captions, and `nocite`.

The plugin looks up cross-references in the current note, Markdown files brought in with `include`, and indexed notes in the same Quarto project. Notes outside projects can reference one another.

Click **Quarto** in the desktop status bar or run **Show Quarto document diagnostics** to see the results in the sidebar. Click a line number to jump to the source. You can also turn off automatic checks in the plugin settings and run a check from the sidebar when needed.

### Quarto formatting

Run **Format current Quarto note** in the editor to format the entire `.qmd` offline with the bundled Panache formatter. Code blocks, including R and Python, keep their original text, cell options, and blank lines. If the plugin cannot reliably identify a code fence's boundaries, it keeps the original text. One undo restores the note.

The two automatic formatting options can be enabled independently. Both are off by default.

- **Format on save** writes your current text to disk first, including on autosave. When formatting finishes, the plugin saves the formatted text if you are still editing the same version. If the YAML front matter, a display equation, a code fence, or a Quarto fenced block is still open, it keeps the text as written.
- **Format while typing** tidies spacing on a heading with attributes or a fenced block opener when you finish the closing `}` or press Enter at the end of the line. For example, `## Method    {#sec-method}` becomes `## Method {#sec-method}`. Pressing Enter after the closing `:::` formats the block you just finished.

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
