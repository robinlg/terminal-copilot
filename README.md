# Terminal Copilot

在终端里选中一段输出，就能按格式查看 JSON、SQL 和 YAML。混合日志按原顺序展示，便于对照报错前后的内容。预览在本机完成。

## 安装与使用

| 环境 | 安装方式 | 预览入口 |
| --- | --- | --- |
| DeepSeek Harness | [通过 GitHub 或本地目录安装](plugins/dsh/README.md#安装) | 拖选输出，点击选区旁的 **智能预览** |
| WorkBuddy Code 编辑器模式 | [从 VSIX 安装](plugins/workbuddy/README.md#安装) · `robinlg.terminal-copilot` | 拖选输出，点击终端标题栏的 **预览终端选区** 图标 |

### WorkBuddy Code

按 **⌘⌥P**（Windows / Linux 为 **Ctrl+Alt+P**）可直接打开只读预览。点击标题左侧的箭头可收起整段日志、JSON、SQL 或 YAML。JSON 对象和数组、YAML 映射和列表还支持逐层折叠。右上角可切换原文与格式化视图，或查找内容。

插件只提供选区预览。将内容放入会话时，使用终端自带的 **添加到对话**。

<img src="docs/workbuddy-preview.png" width="420" alt="WorkBuddy Code 只读预览中的混合日志与 JSON、YAML 分层折叠箭头">

### DeepSeek Harness

打开本地终端，或在左栏的 **服务器** 中添加 SSH 连接。支持 SSH 别名、`user@host:port` 和 `ssh -p 22 user@example.test`。认证由 SSH 客户端处理，插件不保存密码或私钥。

- 拖选后点击 **智能预览**，查看 [JSON](docs/nested-json.png)、[SQL](docs/sql.png) 或 [YAML](docs/yaml.png)。
- 点击 **添加到会话**，将选区原文和来源标签放入草稿。来源表示终端或最初打开的连接，后续 SSH 跳转不会更新标签。插件不会自动脱敏或发送消息，发送前请核对敏感信息。
- [服务器、四向分栏、终端查找和会话切换](plugins/dsh/README.md)支持同时排查多台机器。

![DSH 终端选区的预览和引用入口](docs/selection.png)

## 仓库结构

| 目录 | 职责 |
| --- | --- |
| [packages/core](packages/core/) | SSH 参数解析与校验、终端选区来源和行数 |
| [packages/preview](packages/preview/) | 共享 JSON、SQL、YAML 解析，DSH 预览交互和样式 |
| [plugins/dsh](plugins/dsh/) | DSH 客户端、宿主服务、服务器首页、分栏和引用卡片 |
| [plugins/workbuddy](plugins/workbuddy/) | VSIX 入口、原生终端选区、混合日志分段和只读编辑器 |
| [tests](tests/) | 共享模块测试和两个平台的桌面验证 |
| [scripts](scripts/) | 构建、隔离启动和分别打包 |

## 开发与打包

在仓库根目录使用 Node.js 24 运行 `npm ci`，按 [package-lock.json](package-lock.json) 安装开发依赖。更新依赖时请同时提交锁文件。

WorkBuddy Code 的扩展入口是 [plugins/workbuddy/extension.cjs](plugins/workbuddy/extension.cjs)。修改扩展后先运行 `npm run pack:workbuddy` 生成 VSIX，再运行 `npm run test:workbuddy` 验证安装包。`npm run test:workbuddy:vsix` 是同一测试的别名。

DSH 的 GitHub 安装直接加载 [dist/client.js](dist/client.js)，修改共享模块或 DSH 客户端后请运行 `npm run build` 并同步提交生成文件。

| 命令 | 用途 |
| --- | --- |
| `npm test` | 运行共享模块和两个平台的单元测试 |
| `npm run build` | 构建 DSH 客户端 |
| `npm run pack:dsh` | 生成 DSH npm 压缩包 |
| `npm run pack:workbuddy` | 生成 WorkBuddy Code VSIX |
| `npm run test:desktop` | 在临时 DSH 实例中用模拟 SSH 验证桌面交互 |
| `npm run test:workbuddy` | 在临时 IDE 配置中安装已打包的 VSIX 并验证原生终端选区和预览 |
| `npm run test:workbuddy -- --mixed` | 用混合日志验证标题栏预览、分段和原文切换 |
| `npm run test:workbuddy -- --yaml` | 验证 YAML 映射和列表的逐层折叠 |
| `npm run test:workbuddy -- --keyboard` | 验证终端选区快捷键 |

两个安装包都输出到 `release/`。DSH 的 npm 包名为 `terminal-copilot`，WorkBuddy Code 使用独立的 VSIX。打包命令只生成本地文件。桌面测试默认使用 macOS 安装路径，在隔离配置中临时启用本机调试端口。

[第三方依赖声明](docs/THIRD_PARTY_NOTICES.txt)
