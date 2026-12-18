# 开发与测试

[返回首页](../README.md) · [版本记录](../CHANGELOG.md)

## 本地构建

需要 Node.js 22.18 或更新版本和 npm。在项目根目录执行以下命令。

```sh
npm install
npm test
npm run build
```

| 命令 | 作用 |
| --- | --- |
| `npm run check` | 运行 TypeScript 严格类型检查 |
| `npm test` | 用 esbuild 在内存中打包测试入口，通过 Node 测试运行器执行 `tests/core.test.mjs` |
| `npm run build` | 检查类型和版本号，打包插件并复制清单及样式 |
| `npm run package:source` | 先测试，再构建插件，同时生成可独立解压的源码包 |

`build.mjs` 将 `obsidian` 标记为外部依赖，由宿主在运行时提供。`fflate` 随插件打包，许可证文本保留在 `main.js` 头部。打包目标为浏览器环境。新增运行时代码应在移动端可用，文件操作优先走 Obsidian 的 Vault 和编辑器 API。

## 从哪里改起

| 需求 | 代码入口 |
| --- | --- |
| 菜单、命令、工作区事件、关闭笔记时提示保留 | [main.ts](../src/main.ts) |
| 提问浮窗、侧栏、输入框拖动 | [ask-modal.ts](../src/ask-modal.ts)、[chat-view.ts](../src/chat-view.ts)、[composer-resize.ts](../src/composer-resize.ts)、[styles.css](../styles.css) |
| 对话、停止请求、历史、修改预览 | [conversations.ts](../src/conversations.ts) |
| 厂商配置、旧设置迁移、模型请求 | [settings.ts](../src/settings.ts)、[provider-modal.ts](../src/provider-modal.ts)、[model-profile.ts](../src/model-profile.ts)、[model-controls.ts](../src/model-controls.ts)、[model-settings.ts](../src/model-settings.ts)、[model.ts](../src/model.ts) |
| 工具调用、中文检索、引用、双链 | [agent.ts](../src/agent.ts)、[library.ts](../src/library.ts)、[search.ts](../src/search.ts) |
| 小节边界和写入前冲突检查 | [markdown.ts](../src/markdown.ts)、[note-editor.ts](../src/note-editor.ts) |
| 课件选择、提取、归档、任务恢复 | [import-modal.ts](../src/import-modal.ts)、[documents.ts](../src/documents.ts)、[course-rules.ts](../src/course-rules.ts)、[importer.ts](../src/importer.ts)、[cloud-parse.ts](../src/cloud-parse.ts) |
| 宿主类型声明与回归测试 | [obsidian.d.ts](../src/obsidian.d.ts)、[core.test.mjs](../tests/core.test.mjs) |

## 修改时容易遗漏的行为

- **对话归属**。同一文件的多个标签共用一个对话。右键菜单打开时捕获选区，提交时确定本轮模型。切换标签或模型不会改变已发出请求的目标。
- **宿主生命周期**。保持 `ItemView.open` 可调用。`Modal.open` 会写入宿主的 `selection` 属性，插件用私有字段单独保存选区。测试时通过 `open()` 进入视图。
- **本地存储**。`kuling-settings` 保存厂商、密钥引用、全局提示词和思考档位，`kuling-conversations-v1` 保存用户选择保留的对话。两个输入框分别使用 `kuling-composer-height` 和 `kuling-ask-height`。云端解析任务和原件暂存在 IndexedDB 的 `kuling-imports` 中。
- **写入保护**。写回前核对笔记与预览快照。导入先写原件再创建笔记，第二步失败时可复用哈希相同的原件。

## 客户端验收

自动化测试使用模拟宿主与模型请求。发布前可在测试 Vault 中分别检查 Linux、Windows 和 Android 的以下流程。

- [ ] 设置全局提示词和思考档位，重启后检查设置。切回模型默认时，请求应省略 `reasoning_effort`。
- [ ] 建立 A → B → C 和 D → A 的链接。从 A 提问时可读取 B、D，不能通过工具读取 C。
- [ ] 未配置模型时也能打开侧栏。配置后在浮窗预览选区，取消不发送，重复点击提交只发送一次。
- [ ] 打开两个同名文件，交叉提问。切换厂商后查看每条回答的模型标识与引用来源。
- [ ] 检查窄侧栏、明暗主题、输入框拖动及重启后的高度。Android 同时检查软键盘和移动工具栏。
- [ ] 预览改写后手动修改原文，确认旧预览被拦截。重新生成后只替换预期范围。
- [ ] 先后关闭同一篇笔记的两个标签，最后一次关闭才收到保留提示。重开时分别验证保留和丢弃。
- [ ] 混合导入 PDF 和 PPTX，检查规则冲突、重复课件、目标目录与引用页码。外部解析只使用获准上传的样本。

## 准备发行物

1. 对齐 `manifest.json` 和 `package.json` 的版本号，更新 [CHANGELOG](../CHANGELOG.md) 及文档中的示例版本。
2. 运行 `npm run package:source`。版本号不一致会导致构建失败。
3. 核对 `dist/kuling-版本号.zip` 中只有 `kuling/main.js`、`kuling/manifest.json` 和 `kuling/styles.css`。该包给插件用户使用。
4. `dist/kuling-版本号-source.zip` 解压后直接得到项目文件。源码包只收录构建脚本列出的根文件、文档、`src/` 下的 TypeScript 文件和 `tests/` 下的测试。新增子目录或文档时同步调整 [build.mjs](../build.mjs)。
5. `dist/` 整体由 Git 忽略。历史安装包与旧版 Git 备份可保存在 `dist/archive/`。清理该目录前先检查是否仍需这些备份。

## 推送到 GitHub

在已绑定目标仓库的 `main` 分支完成上述构建后，检查并提交本次修改。

```sh
git status -sb
git remote -v
git add -- README.md CHANGELOG.md build.mjs manifest.json package.json styles.css docs src tests
git diff --cached --check
git diff --cached --stat
git commit -m "Release KuLing v0.3.1"
git push origin main
```

提交前检查暂存内容，确保只包含本次发布的文件。推送后在 GitHub Releases 选择刚推送的提交，创建与清单一致的标签 `0.3.1`，标题填写 `KuLing v0.3.1`，上传安装包 `dist/kuling-0.3.1.zip`。
