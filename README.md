# Quarto Adapter

**简体中文** · [English](README.en.md)

Quarto Adapter 让你直接在 Obsidian 里编辑和阅读 Quarto 文档（`.qmd`）。你可以用 Obsidian 整理笔记、查找引用，也可以随时用 Quarto 预览或导出同一份文档。

## 安装

从 GitHub 下载[最新版安装包](https://github.com/Vara326/quarto_adapter/releases/latest/download/quarto-adapter.zip)。解压后，将其中的 `quarto-adapter` 文件夹放入笔记库的 `.obsidian/plugins/` 目录。打开 Obsidian 的「设置 → 第三方插件」，刷新列表并启用 **Quarto Adapter**。

## 新建和编辑笔记

点击文件列表中的 `.qmd` 文件即可打开。要新建笔记，右键点击目标文件夹，选择「新建 Quarto 笔记」，或在命令面板中运行同名命令。

写作时可以使用 Obsidian 的实时预览。把光标移到要修改的那一行，就能编辑其中的 Quarto 标记。切换到源码模式可以查看完整原文。

下图是同一份观测笔记。左侧编辑 Quarto 源码，右侧查看排版后的表格、交叉引用和提示框。

![Obsidian 并排显示发芽观测笔记的 Quarto 源码和阅读视图](assets/obsidian-quarto.png)

文件列表也会标出 R Markdown 文件（`.Rmd` 和 `.rmarkdown`）。如果其他插件已经接管了这些文件，仍会使用原来的视图打开。

## 阅读文档

在阅读视图中，可以展开折叠的提示框、切换页签，或点击交叉引用跳到对应的章节、图表和公式。

- 图片按文档设定的大小和对齐方式显示，保留图题和子图布局。启用灯箱的图片可以点击放大。
- 阅读视图支持分栏、定理和列表表格，也能显示项目变量和从其他笔记嵌入的内容。
- 代码单元显示源代码，可按文档设置折叠或显示行号。Mermaid 和 Graphviz 图可以直接在笔记中查看。要查看代码运行结果、正式的图表编号和参考文献排版，可以用 Quarto 预览文档。

## 搜索、链接和引用

Obsidian 的搜索可以查找 `.qmd` 正文，大纲可以跳转到各级标题。和普通笔记一样，Quarto 笔记也支持内部链接、反向链接和全文嵌入。需要在 Quarto 输出中保留的跨文件链接，可以使用带 `.qmd` 扩展名的 Markdown 链接。

在正文中输入 `@` 可以补全章节、图表和公式的标签。如果文档通过 `bibliography` 指定了文献库，或在 `references` 中列出了文献，也可以用 `@` 选择要引用的文献。

要在整个笔记库里查找引用目标，打开命令面板，选择「跳转到 Quarto 标签」，然后按标签、标题或文件名搜索。

## 许可证

Quarto Adapter 采用 [MIT 许可证](LICENSE)。插件依赖的版权和许可条款见[第三方声明](THIRD-PARTY-NOTICES.txt)。
