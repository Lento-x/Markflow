# Timaeus

本仓库当前承载 [Timaeus](Timaeus/)（原 MarkFlow）项目——一个兼具 **Typora 式纯粹所见即所得（WYSIWYG）写作体验** 与 **超大文件秒开架构** 的本地 Markdown 阅读 / 编辑器。

![Timaeus 浅色主题演示](Timaeus/test/shots/01-demo-light.png)

## Timaeus 一览

- **纯本地、离线、无云端**：内置 Electron 运行时、KaTeX 数学引擎与 Mermaid 图表渲染器，开箱即用。
- **没有文件大小上限**：区块级虚拟化渲染 + Fenwick 树增量高度索引，DOM 中始终只挂载可视区约 40 个区块节点；5MB、10MB、20MB 文档照常秒开、流畅滚动与实时编辑（Typora 则限制打开超过 2MB 的文件）。
- **实时语法转换**：行首输入 `# `、`- [ ] `、`> ` 或闭合 `**粗体**`、`$公式$`、`| 表格 |` 等定界符的瞬间即原位渲染；代码块、公式、Mermaid 图表与表格均带专用交互式编辑组件。
- **写作辅助**：多窗口同时打开多个文档、大纲 / 文件树双标签侧边栏、专注模式、打字机模式、源码模式、查找替换、主题化 HTML/PDF 导出、截图粘贴自动落盘。

## 下载

前往 [Releases](https://github.com/Lento-x/Markflow/releases) 下载 Windows x64 便携版压缩包，解压后运行其中的 `Timaeus.exe`，保留整个目录即可，免安装、无需 Node.js 环境。完整性可用同名 `.sha256` 文件校验。

## 从源码运行

```bash
cd Timaeus
npm install     # 安装依赖（Electron、KaTeX、Mermaid 等）
npm start       # 启动桌面应用
npm test        # 核心引擎测试（410 项断言，含大文件性能、往返无损一致性、虚拟化顶部留白与高度继承、顶层与引用块空行无损序列化、内嵌 Base64 与引用式图片/链接解析、实时撤回/重做历史、大文档选区与剪贴板纯文本提取、查找替换、智能粘贴、表格主题解析与行内/脚注界定符序列化）
npm run bench   # 生成 1/5/10/20MB 基准文档并测量性能
npm run smoke   # 真实 Electron 窗口端到端验证 + 界面截图
npm run pack    # 打包 Windows 便携版到 release/Timaeus-win32-x64/
```

## 仓库结构

| 路径 | 说明 |
|---|---|
| [`Timaeus/`](Timaeus/) | Timaeus 项目根目录，功能详情与快捷键见 [Timaeus/README.md](Timaeus/README.md) |
| `Timaeus/js/` | 核心引擎：词法分析（lexer）、编辑器（editor）、虚拟化（virtualizer）、序列化（serializer）等 |
| `Timaeus/electron/` | Electron 主进程、IPC handlers 与 preload |
| `Timaeus/assets/` | 应用图标与 Typora 风格主题 CSS |
| `Timaeus/test/` | 核心测试、冒烟测试、大文件基准与自动化截图（`shots/`） |
| `Timaeus/samples/` | 演示文档 |

依赖目录 `node_modules/` 与打包产物 `release/` 不入库，见根目录 [.gitignore](.gitignore)。

## 许可

MIT
