# Quarto Adapter

**简体中文** · [English](README.md)

Quarto Adapter 是一个 Obsidian 插件，它允许你直接在 Obsidian 中创建、编辑和阅读 Quarto（`.qmd`）文档，并对 Quarto 的常用语法和 Obsidian 的笔记功能进行了适配。

如果你平时使用 Obsidian 管理笔记，同时也使用 Quarto 编写学术文档、数据分析报告或学习笔记，那么这个插件可以帮助你将两者结合起来。你可以在 Obsidian 中完成日常写作和知识管理，在需要运行代码或发布文档时使用 Quarto，而不必维护两份不同格式的文件。

![Quarto Adapter 使用示例](assets/obsidian-quarto.png)

## 功能特点

### 编辑与管理

- 直接在 Obsidian 中打开和编辑 `.qmd` 文件。
- 支持实时预览、源码模式和阅读视图。
- 通过右键菜单或命令面板新建 Quarto 笔记。
- 支持 Obsidian 的全文搜索、大纲、内部链接、反向链接和笔记嵌入。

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

- 支持章节、图片、表格和公式的交叉引用。
- 在编辑时输入 `@`，即可查找并补全引用标签。
- 支持通过命令面板搜索和跳转到 Quarto 标签。
- 支持从文档指定的参考文献库或 `references` 字段中补全文献引用。

## 安装方法

要求 Obsidian 版本为 1.15.1 或更高。

1. 前往 [Releases](https://github.com/Vara326/quarto_adapter/releases) 页面，下载最新版本的 `quarto-adapter.zip`。
2. 解压安装包，将 `quarto-adapter` 文件夹放入笔记库的 `.obsidian/plugins/` 目录。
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
