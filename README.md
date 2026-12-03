# 库灵 KuLing

KuLing 是面向 Android、Linux 和 Windows 的 Obsidian 插件。每台设备使用自己的 Vault 搜索、引用和修改笔记，也能批量把 PDF 或 PPTX 归档为带出处的 Markdown。

## 安装

1. 确认 Obsidian 版本为 1.11.4 或更新版本。
2. 构建后，将 `dist/kuling-0.1.0.zip` 解压至目标 Vault 的 `.obsidian/plugins/`，使 `main.js`、`manifest.json` 和 `styles.css` 位于 `.obsidian/plugins/kuling/`。
3. 在 Obsidian 的第三方插件设置中启用 KuLing。Android 上可以用能显示隐藏目录的文件管理器复制插件目录，再重启 Obsidian。

## 模型设置

在插件设置中选择「直连云端」或「本机模型」。填写支持 Chat Completions 和工具调用的模型标识与 API 地址，并从 Obsidian Keychain 选择密钥。配置按设备和 Vault 保存。

- 云端模式使用 HTTPS，发送本次问答引用的笔记片段或生成笔记所需的课件片段。
- 本机模式只接受当前设备的回环地址，例如 Ollama 的 `http://127.0.0.1:11434/v1`。Android 可以配置本机运行的兼容服务，具体模型、耗时和工具能力需在目标手机上验证。
- 在 LlamaParse 设置中选密钥后，可以在单次导入中主动启用版面解析。这会上传选中的原件并可能产生费用。中断后可以在导入窗口恢复已提交的任务。任务记录与待归档原件保存在当前设备的应用存储中，归档成功后清理，也可手动移除本机记录。 [LlamaParse 文件保留规则](https://developers.llamaindex.ai/llamaparse/general/data_retention/)

## 操作

- 用命令面板打开「KuLing 在当前笔记中询问」。编辑模式下可以先选中文字。模型可继续搜索和读取其他笔记，回答中的来源可跳到对应笔记或章节。
- 选择「插入到笔记」或「改写选区或小节」，核对修改预览后应用。改写无选区时处理光标所在小节的正文。
- 用「KuLing 导入 PDF / PPTX 课件」选择文件，或从 Vault 的收件箱选择。先提取内容并生成预览，再确认笔记和原件的归档位置。普通 PDF 和 PPTX 在本机提取文字。含扫描页、图片或复杂版面的课件可选择 LlamaParse。单份课件上限 32 MiB，每批上限 96 MiB。
- 在「文件与链接」中开启显示所有文件类型，以查看归档的 PPTX 原件。生成的笔记会标出幻灯片编号。 [Obsidian 支持的文件类型](https://obsidian.md/help/file-formats)

### 课件归档规则

从命令面板打开「KuLing 打开课件归档规则」，在源码模式编辑笔记顶部的 YAML。KuLing 依次查看本批手动指定的目录、匹配的课程规则、匹配的课程索引。需要选择目录时，填入相对于 Vault 的路径。`/` 表示 Vault 根目录。

```yaml
---
inbox: 收件箱
courses:
  - id: CS101
    aliases: [计算机导论, Computer Science 101]
    folder: 课程/计算机导论
    index: 课程/计算机导论/课程索引.md
    attachments: 课程/计算机导论/课件
    template: 模板/课件笔记.md
---
```

每门课程填写 `id` 和 `folder`。其余字段可省略。模板可使用 `{{title}}`、`{{source}}` 和 `{{summary}}`。独立的课程索引可在 YAML 中设置 `type: course-index`，并添加课程别名。

三端共用知识库时，可用 Obsidian Sync 同步笔记、归档规则和课件附件。PPTX 需要开启「同步所有其他类型」。插件的搜索索引按设备从本地文件重建。 [Obsidian Sync 设置](https://obsidian.md/help/sync/settings)

## 开发

需要 Node.js 22.18 或更新版本。

```sh
npm install
npm run build
npm test
```

构建生成 `dist/` 下的插件文件与安装包。测试覆盖三端共用逻辑，包括中文检索、反链、引用、编辑冲突、归档规则、文件重复、PDF 页码和云端任务恢复。设备验收时，每次只保留被测设备运行，分别完成一次选区问答、编辑和 PDF/PPTX 混合导入。
