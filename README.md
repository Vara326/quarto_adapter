# Quarto Adapter

在 Obsidian 的文件列表中打开 `.qmd`，可以直接写作、切换实时预览和阅读视图。公式、粗斜体、高亮、任务列表、表格和内部链接沿用原生 Markdown 编辑器。保存的文件仍是 Quarto 源稿。

文件列表会在 `.qmd` 和 R Markdown 文件（`.Rmd`、`.rmarkdown`）右侧显示 `Quarto`，沿用 Obsidian 的扩展名标记样式。R Markdown 文件已有专用视图时沿用该视图，否则用原生 Markdown 编辑器打开。

## 安装

将安装包中的 `quarto-adapter` 文件夹放入笔记库的 `.obsidian/plugins/`，使 `main.js`、`manifest.json` 和 `styles.css` 位于 `.obsidian/plugins/quarto-adapter/` 下。在 Obsidian 的「设置 → 第三方插件」中重新加载插件列表，启用 **Quarto Adapter**。最低 Obsidian 版本见 `manifest.json`。

在文件列表里右键点击文件夹，选择「新建 Quarto 笔记」即可命名文件。命令面板里也有同名命令。

## 阅读和编辑

| 写法 | 在 Obsidian 中的效果 |
| --- | --- |
| `::: {.callout-tip collapse="true"}` | 实时预览标出提示框正文。阅读视图支持五类 Quarto 提示框、标题、折叠和嵌套。 |
| `![样本分布](plot.png){#fig-sample width=60% fig-align="center"}` | 显示图片和图题，阅读视图使用指定的尺寸与对齐方式。加上 `.lightbox` 可点击放大，带相同 `group` 的图片可以连续查看。 |
| `## 方法 {#sec-methods}`、`@fig-sample`、`@eq-model` | 标题在大纲中显示为「方法」。交叉引用带细点状下划线，点击可跳到对应的章节、图表、公式或代码单元。 |
| `[术语]{.underline}`、`H~2~O`、`x^2^` | 显示行内样式、下标和上标，也支持 `.smallcaps`、`.mark` 和常用的文字样式属性。 |
| `::: {#thm-limit}`、`::: {.panel-tabset}`、`::: {.columns}` | 阅读视图显示定理、页签和分栏。设置相同 `group` 的页签会一起切换到同名标签。 |
| `::: {#fig-pair layout-ncol=2}`、`layout="[[2,-1,1],[1]]"` | 子图和子表按列数、行数或相对宽度排列。负数留出空位，组题单独显示。 |
| `::: {#tbl-results .list-table}` | 嵌套列表在阅读视图中显示为表格。支持表题、表头行列、列宽、对齐和合并单元格。 |
| `{mermaid}` 和 `{dot}` 围栏 | 阅读视图直接绘图，支持 `file` 引用库内图形文件。`%%\|` 和 `//\|` 选项中的标签和图题也可用于跳转。 |
| `{r}`、`{python}`、`{julia}` 等代码单元 | 显示源码和 YAML 单元选项。阅读视图支持文件名、图表题、清单题、代码折叠和行号。Obsidian 提供相应 Prism 语法时，两个视图中都有代码着色。 |
| `{{< kbd Ctrl+S >}}`、`{{< meta title >}}`、`{{< var lab.name >}}`、`{{< pagebreak >}}` | 显示按键、元数据、项目变量或分页标记。独占一行的 `include` 可嵌入库内的 Markdown 或 QMD，`video` 可播放库内视频。行内引用、带片段的引用和笔记本 `embed` 提供目标链接。 |
| `.content-visible`、`.content-hidden` | 实时预览中可编辑各个分支。阅读视图按 HTML 和已知的布尔元数据显示内容。依赖运行时 profile 或未解析元数据的分支保留条件说明。 |

实时预览中，把光标移入相应行即可编辑 Quarto 标记。切换到「源码模式」可查看整份原文。在阅读视图中，也可以直接勾选文中的任务。插件从最近的 Quarto 项目读取 `_quarto.yml` 和 `_variables.yml`，再应用所在目录的 `_metadata.yml` 和文档自己的 YAML。

## 搜索和跳转

- 用原生搜索侧栏查找 QMD 正文，用大纲跳到标题。`[[研究笔记.qmd]]` 可以用于双向链接，`![[研究笔记.qmd]]` 可以嵌入正文。
- Obsidian CLI 的 `search`、`search:context`、`outline` 和 `backlinks` 也能读取 QMD，适合从脚本中查找正文、标题和引用位置。
- 需要同时在 Obsidian 和 Quarto 中使用的跨文件链接，可以写成 `[方法](研究笔记.qmd#sec-methods)`。同名的 `.md` 和 `.qmd` 共存时，显式写出扩展名可以指定目标。
- 输入 `@` 可以补全标签和文献键。文献键来自 YAML 的 `references` 以及 `bibliography` 指定的库内 BibTeX、BibLaTeX、CSL JSON 或 YAML 文件。
- 「跳转到 Quarto 标签」可按标签、标题或文件名查找。`@fig-sample` 和 `@Fig-sample` 都可跳到图的位置。插件优先匹配本文，跨文件有多个匹配项时会显示选择列表。

## 用 Quarto 查看最终输出

在文档目录执行 `quarto preview "研究笔记.qmd"` 即可在浏览器中查看正式输出。计算结果、项目级编号、参考文献排版、笔记本输出、环境变量和扩展短代码由 Quarto 处理。笔记里保留 `@fig-sample` 这类标签，便于核对引用。要让 Quarto 的 HTML 输出也识别 `==高亮==`，可在文档或项目的 `from` 设置中启用 `markdown+mark`。

## 从源码构建

使用 Node.js 24，执行以下命令。构建会生成安装包 `dist/quarto-adapter.zip` 和可直接复制的插件目录 `dist/quarto-adapter/`。

```sh
npm ci
npm test
npm run build
```

宿主测试使用 Obsidian CLI。将构建产物装入一个已经打开的独立测试库，并启用文件列表、搜索、大纲和反向链接后，执行 `npm run test:obsidian -- "测试库的完整路径"`。测试会在该库中新建样本，检查界面、源码写回、链接更新和长文档，然后重载插件。

插件复用 Obsidian 的 Markdown 索引工作线程。阅读视图分页、搜索和反向链接的部分接口属于宿主内部实现，升级 Obsidian 后可用宿主测试验证兼容性。
