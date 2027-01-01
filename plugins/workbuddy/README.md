# Terminal Copilot · WorkBuddy Code

在 WorkBuddy Code 编辑器模式下，用原生只读编辑器预览终端选区。扩展标识为 `robinlg.terminal-copilot`。

## 安装

在 [Terminal Copilot 仓库](https://github.com/robinlg/terminal-copilot) 根目录使用 Node.js 24 运行以下命令，生成 `release/terminal-copilot-<版本号>.vsix`。

```sh
npm ci
npm run pack:workbuddy
```

在 WorkBuddy Code 的扩展面板点击 **… → 从 VSIX 安装**，选择生成的 VSIX 文件，按提示重载窗口。

## 使用

1. 拖选终端输出，点击终端标题栏右侧的 **预览终端选区** 图标。也可以通过终端右键菜单打开，或在终端按 **⌘⌥P**（Windows / Linux 为 **Ctrl+Alt+P**）。
2. 在编辑器右上角切换 **原文与格式化** 或查找内容。展开 **…** 可选择预览格式、全部折叠或全部展开。

## 混合日志

单一格式使用 JSON、SQL 或 YAML 编辑器。多种格式在同一只读标签中按原顺序分段展示，日志上下文单独保留。

- 标题显示格式和正文行数。点击标题左侧的小箭头可收起或展开整段。
- JSON 对象和数组、YAML 映射、列表项和多行文本均可逐层折叠。箭头常显在可折叠行的左侧，单独预览 JSON 或 YAML 时也可使用。
- **… → 选择预览格式** 可聚焦一种格式，选择 **自动识别** 返回混合预览。

自动识别依赖文本边界，未闭合结构或复杂嵌套可能无法准确分段，请用原文核对。预览选区上限为 200 万个 UTF-16 代码单元。格式化超时会回退到原文。

## 适用范围

扩展只在执行预览命令时读取当前原生终端的选区，在本机处理。终端和对话操作由 IDE 提供。选区读取依赖 WorkBuddy Code 接口，普通 VS Code 不保证支持。

## 开发与测试

生成 VSIX 后，在仓库根目录运行 `npm run test:workbuddy`。测试在隔离的 WorkBuddy Code 窗口中验证终端选区和只读预览。追加 `-- --mixed`、`-- --yaml` 或 `-- --keyboard` 可分别测试混合日志、YAML 折叠或快捷键。
