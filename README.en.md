# Quarto Adapter

[简体中文](README.md) · **English**

Quarto Adapter lets you edit and read Quarto documents (`.qmd`) directly in Obsidian. You can organize your notes and find references in Obsidian, then preview or export the same document with Quarto.

## Installation

Download the [latest plugin ZIP](https://github.com/Vara326/quarto_adapter/releases/latest/download/quarto-adapter.zip) from GitHub. Unzip it and place the `quarto-adapter` folder in your vault’s `.obsidian/plugins/` directory. In Obsidian, open Settings → Community plugins, refresh the list, and enable **Quarto Adapter**.

## Creating and editing notes

Click a `.qmd` file in the file explorer to open it. To create a note, right-click the folder where you want to save it and choose “新建 Quarto 笔记” (New Quarto note), or run the same command from the command palette.

You can write in Obsidian’s Live Preview. Move the cursor to a line to edit its Quarto markup. Switch to Source mode to see the full source.

The screenshot shows the same note on seed germination in two panes. You can edit the Quarto source on the left and see the rendered table, cross-reference, and callout on the right.

![Quarto source and Reading view of a seed germination note side by side in Obsidian](assets/obsidian-quarto.png)

The file explorer also labels R Markdown files (`.Rmd` and `.rmarkdown`). If another plugin already handles these files, they continue to open in that plugin’s view.

## Reading documents

In Reading view, you can expand collapsed callouts, switch between tabs, and follow cross-references to sections, figures, tables, and equations.

- Images use the size and alignment set in the document and retain their captions and subfigure layouts. If a lightbox is enabled for an image, click it to enlarge it.
- Reading view supports columns, theorem blocks, and list tables. It also displays project variables and content embedded from other notes.
- Code cells show their source code. The document settings control code folding and line numbers. You can view Mermaid and Graphviz diagrams directly in a note. To see code output, final figure and table numbers, and formatted references, preview the document with Quarto.

## Search, links, and citations

Obsidian can search the text of `.qmd` files, and the Outline lets you jump to headings at any level. Like other notes, Quarto notes support internal links, backlinks, and full-note embeds. To keep links between files working in Quarto output, include the `.qmd` extension in your Markdown links.

Type `@` in the body of a document to complete labels for sections, figures, tables, and equations. If the document specifies a bibliography file with `bibliography` or lists sources under `references`, you can also type `@` to choose a source to cite.

To find a cross-reference target anywhere in your vault, open the command palette, choose “跳转到 Quarto 标签” (Go to Quarto label), and search by label, title, or filename.

## License

Quarto Adapter is licensed under the [MIT License](LICENSE). See the [third-party notices](THIRD-PARTY-NOTICES.txt) for the copyright and license terms of the plugin’s dependencies.
