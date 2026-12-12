# Quarto Adapter

**简体中文** · [English](README.md)

Quarto Adapter 是一个 Obsidian 插件，它允许你直接在 Obsidian 中创建、编辑和阅读 Quarto（`.qmd`）文档，并对 Quarto 的常用语法和 Obsidian 的笔记功能进行了适配。

如果你平时使用 Obsidian 管理笔记，同时也使用 Quarto 编写学术文档、数据分析报告或学习笔记，那么这个插件可以帮助你将两者结合起来。你可以在 Obsidian 中完成日常写作和知识管理，在需要运行代码或发布文档时使用 Quarto，而不必维护两份不同格式的文件。

![Quarto Adapter 使用示例](assets/obsidian-quarto.png)

## 功能特点

### 编辑与管理

- 直接在 Obsidian 中打开和编辑 `.qmd` 文件。
- 如果其他插件尚未接管 `.Rmd` 和 `.rmarkdown`，也可以用 Markdown 编辑器打开这两种文件。下文的 Quarto 编辑、阅读和索引功能仅适用于 `.qmd`。
- 支持实时预览、源码模式和阅读视图。
- 通过右键菜单或命令面板新建 Quarto 笔记。
- 支持 Obsidian 的全文搜索、大纲、内部链接、反向链接、笔记嵌入和属性侧栏。
- 使用 Obsidian 的「重命名标题」命令修改 `.qmd` 标题，可同步更新 `.md` 和 `.qmd` 笔记中指向该标题的链接和嵌入。直接编辑标题不会更新链接。
- 界面支持简体中文和英文，自动跟随 Obsidian 或系统语言。

### Quarto 语法支持

针对 Quarto 中常用的文档元素进行了适配，包括：

- 提示框（Callouts）
- 页签（Tabsets）
- 图片、图题与子图布局
- 分栏布局
- 数学公式与定理
- 列表表格
- 代码单元、代码折叠与行号
- Mermaid 和 Graphviz 图表
- 项目变量

这些内容可以直接在 Obsidian 中阅读，无需每次都通过 Quarto 渲染文档。

### 交叉引用与文献引用

- 支持章节、图片、表格和公式等交叉引用，在阅读视图中显示编号并预览引用内容。
- 输入 `@` 可补全交叉引用标签，也可以按标题、作者、年份或引用键查找并插入文献引用。
- 通过命令面板搜索 Quarto 标签并跳转到对应位置。
- 标签补全、跳转和诊断默认在当前 Quarto 项目及文档引入的文件中查找标签。要搜索整个笔记库，请在插件设置的「编辑」中开启「跨项目引用」。
- 参考文献可来自笔记库中的 BibTeX、BibLaTeX、CSL JSON 或 CSL YAML 文件，也可直接写在文档的 `references` 中。
- 阅读视图用作者和年份显示文献引用。悬停或用键盘聚焦引用可以查看标题和完整作者列表，有 DOI 的条目还可以点击链接打开原文。文档指定的 CSL 样式由 Quarto 在正式渲染时应用。

可在插件设置中调整引用补全、编号和预览，以及代码折叠和图片预览。

### 文档诊断

打开或编辑 `.qmd` 笔记时，插件会自动检查引用错误、重复标签、YAML 语法错误、未闭合的语法块和缺失的本地文件等问题。

点击桌面状态栏中的 **Quarto**，或运行「显示 Quarto 文档诊断」命令，即可在侧栏查看结果。点击行号可以回到原文。也可以在插件设置中关闭自动检查，按需在侧栏运行检查。

### Quarto 格式化

运行「格式化当前 Quarto 笔记」命令，可离线整理整篇 `.qmd`，保留代码块原文。撤销一次即可恢复整篇笔记。

「保存时格式化」和「输入时格式化」默认关闭，可在插件设置中分别开启。前者在保存（包括自动保存）时整理整篇笔记，后者在输入时整理刚写好的标题或围栏块。

## 安装方法

要求 Obsidian 版本为 1.15.1 或更高。

打开「设置 → 第三方插件 → 浏览」，搜索 **Quarto Adapter**，点击「安装」，然后启用。也可以从[社区目录](https://community.obsidian.md/plugins/quarto-adapter)打开插件。

### 手动安装

1. 前往 [Releases](https://github.com/Vara326/quarto_adapter/releases) 页面，下载同一版本的 `main.js`、`manifest.json` 和 `styles.css`。
2. 将这三个文件放入笔记库的 `.obsidian/plugins/quarto-adapter/` 文件夹。如果文件夹不存在，先创建它。
3. 打开 Obsidian，进入「设置 → 第三方插件」。
4. 刷新插件列表，启用 Quarto Adapter。

## 如何使用

安装并启用插件后，点击笔记库中的 `.qmd` 文件即可开始编辑。

如果你想创建一份新的 Quarto 笔记，可以右键点击文件夹，选择「新建 Quarto 笔记」，也可以通过命令面板执行同名命令。

如果 `include`、`embed` 或 `video` 短代码指向 HTTP 或 HTTPS 网址，插件会将它显示为链接。点击链接时，浏览器会打开文档指定的网址。

其余操作与普通的 Obsidian 笔记基本一致。

## 与 Quarto 的关系

Quarto Adapter 主要解决 Quarto 文档在 Obsidian 中的编辑、阅读和管理问题。

插件本身不负责执行代码，也不替代 Quarto 的文档渲染功能。如果你需要运行 R、Python 等代码，生成计算结果，或者将文档导出为 HTML、PDF 等格式，仍然可以使用 Quarto。

## 问题反馈

如果你在使用过程中遇到了问题，发现某些 Quarto 语法尚未得到支持，或者有其他功能建议，欢迎在 [Issues](https://github.com/Vara326/quarto_adapter/issues) 中提出。

## 开源许可证

本项目采用 [MIT License](LICENSE) 开源许可证。

第三方依赖的版权及许可信息见 [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES.txt)。
