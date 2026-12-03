# PDF Read Copilot

在 Obsidian 里阅读文档、划线和框选。读到不懂的地方，可以围绕批注请 AI 解释、继续追问，再把值得保留的回答写回批注。跨文档的问题可以整理成带原文出处的 Markdown 知识节点。

<!-- 待补图：阅读工作台全景，展示 PDF、页内标记和右侧批注栏 -->

## 安装

需要 Obsidian `1.11.4` 或以上版本。目前从源码手动安装。

1. 在项目目录运行以下命令。

   ```sh
   npm ci
   npm run build
   ```

2. 将 `dist/` 中的 `main.js`、`manifest.json` 和 `styles.css` 复制到 `<Vault>/.obsidian/plugins/pdf-contextual-annotation-agent/`。如果 Vault 使用了自定义配置目录，请用该目录代替 `.obsidian`。
3. 在 Obsidian 打开 **设置 → 第三方插件**，按需关闭安全模式（Restricted mode），然后启用 **PDF Read Copilot**。插件列表尚未刷新时，重新加载 Obsidian。

## 开始使用

1. 在命令面板运行 **PDF Read Copilot: Open document**，或在文件列表右键文档并选择 **Open in ReadCopilot**。左侧工具栏的 **ReadCopilot: Open document** 也能搜索库内文件或打开网址。
2. 选中文字，按 `U` 加下划线，或按 `H` 高亮。读 PDF 时也可以按 `R` 框选公式、图表或一段排版复杂的内容。
3. 点击原文中的标记，在右侧跳到对应批注。配置 AI 后，可在批注的 **Conclusion** 查看解释，或右键标记选择 **Chat with this** 继续提问。

划线、高亮和框选会先保存到 Vault。AI 请求失败时，可以保留原始标注并稍后处理。

<!-- 待补图：选择文字或框选图表后，定位到右侧批注的操作 -->

## 阅读和批注

| 文档 | 阅读与批注 |
| --- | --- |
| PDF | 在 ReadCopilot 工作台中阅读，支持划线、高亮、框选、适宽显示和缩放。 |
| Markdown、TXT | 在阅读模式中选中文字并标注。Markdown 保留标题、列表、代码块和表格。 |
| HTML、HTM | 显示可供标注的静态正文、表格和图片。在线网页需要提供静态正文。 |
| Word（DOC、DOCX） | 在 Windows 桌面版 Obsidian 中借助本机 Microsoft Word 生成 PDF 预览，可划线、高亮和框选。 |
| 在线 PDF、HTML | 使用 **Open URL document** 打开公开的 HTTP(S) 链接。Vault 会生成只保存网址的 `.readlink` 文件，重新打开时加载原文并恢复已保存的批注。 |

- **快速标注**。工具栏可选下划线、高亮和颜色。在 PDF 工作台按 `1`–`5` 切换配色，`C` 回到光标模式，`D` 切换拖动，`T` 开关批注栏。快捷键可以在插件设置的 **Hotkeys** 修改。
- **导出笔记**。桌面版 PDF 工作台的 **Export reading notes as Markdown** 会按页码和位置汇总摘录、框选截图、Conclusion 和追加笔记。分享 `reading-notes.md` 时一起保留同目录下的 `captures/`，其中存放导出引用的截图。
- **整理文件名**。右键文档选择 **Renamed with ReadCopilot**，按 `title_year_author` 格式在原目录重命名。元数据缺项时，会用已配置的 AI 服务从文档开头提取信息。
- **从文件列表打开 PDF**。在插件设置开启 **Open PDFs on single click** 后，单击 PDF 即可在工作台打开。该选项默认关闭。

## 配置 AI

进入 **设置 → PDF Read Copilot → Analysis mode**，选一种模式。

| 模式 | 配置 |
| --- | --- |
| **API** | 在 **Analysis provider** 选择 **MiniMax Token Plan**、**DeepSeek API** 或 **Custom**，核对 **Model**，在 **Provider API key** 输入密钥并保存。自定义服务需选择 **Anthropic Messages** 或 **OpenAI Chat Completions**，并填写对应的完整请求 URL。 |
| **Harness** | 在桌面版选择 **Codex** 或 **Claude Code**。安装对应 CLI 后，运行 `codex login` 或 `claude auth login` 登录。**Executable path** 留空时从 Obsidian 的 `PATH` 查找 CLI。**Model** 留空时使用 CLI 默认模型。 |

框选截图需要模型支持图像输入。使用 DeepSeek 时，可以在设置里用 **Verify image recognition** 测试接口。Harness 使用纯文本模型时，可以关闭 **Send region captures**。

**Profile note** 可指向 Vault 内的一篇笔记，默认是 `Agent Profile.md`。把研究目标、已有知识和术语偏好写进这篇笔记，供生成 Conclusion 时参考。

<!-- 待补图：AI 设置页，展示模式和服务商选项 -->

## 围绕批注追问

- **Conclusion** 保存当前解释，可手动编辑或重新生成。**版本历史** 和 **引用明细** 可用来查阅旧解释及当时采用的材料。
- **Chat with this** 可以围绕当前批注连续追问。想在当前文档中找其他段落时，勾选 **Search full document**。想引用刚读过的其他文档时，可以使用 **Use reading trail**。
- **Add to conclusion** 可以从批注菜单追加想法，也可以从聊天窗口保存问答。内容写入 Conclusion 末尾的 `appendix`，重新生成解释时会保留。

<!-- 待补图：批注聊天窗口，展示全文搜索、阅读轨迹和保存问答 -->

## 阅读轨迹和看板

阅读轨迹按 Vault 记录最近的文档访问、标注操作、提问和重读解释，默认保留 20 次交互。聊天和重读可以引用其中相关的片段。聊天里的 **Use reading trail** 只影响当前会话，设置页中的同名选项控制默认行为。关闭使用后，轨迹仍会保存在本地。

运行 **打开或刷新 AI 阅读看板**，在 `AI 阅读看板.md` 查看文档、批注数和阅读时长。在 `AI 阅读活动.md` 用热力图回看每天的阅读、AI 活动和知识节点更新。

<!-- 待补图：AI 阅读看板及阅读活动热力图 -->

## 把跨文档问题整理成知识节点

1. 在命令面板运行 **Create knowledge map**，输入一个问题。ReadCopilot 会从 Vault 内的批注、历史 Conclusion 和已有知识节点里寻找相关材料。用 **Add a vault note** 可加入指定的普通笔记。
2. 在草稿中检查出处，也可以继续对话修改。点击 **Accept draft** 后，定稿保存为 `Knowledge Maps/` 下的 Markdown 笔记，出处用 Obsidian 双链引用。
3. 用 **Update knowledge map** 复核节点，可以逐项选择要接受的改动，手改的段落默认保留。用 **View knowledge map history** 查看历次定稿和对应的材料快照。

在 Obsidian 的关系图谱里，ReadCopilot 为标注、解读和参考节点加上类型和摘录，便于沿双链查看依据。

<!-- 待补图：知识节点草稿审阅与证据出处 -->

## 数据存在哪里

| 内容 | 默认位置 |
| --- | --- |
| 原始标注、定位与截图 | `PDF Notes/<文档哈希>/annotations/<标注 ID>/`，其中有 `annotation.md`、`metadata.json` 和截图。可在 **Annotations root** 更换 Vault 内的根目录。 |
| 解释和引用 | 同一标注下的 `analysis/`。其中 `analysis.md` 是当前 Conclusion，`references.md` 是引用明细，`history/` 保存旧版本。 |
| 知识节点 | `Knowledge Maps/` 下的 Markdown 笔记。 |
| 阅读轨迹和知识快照 | 插件目录下的 `reading-trail.json` 和 `knowledge-snapshots/`。 |

原始标注和生成结果保存在 Vault。发起 AI 请求时，API 模式将选取的上下文发给配置的服务地址，Harness 模式将其交给本机 CLI 使用的模型服务。设置与任务决定上下文是否含截图、Profile note、近期阅读片段或知识节点证据。API 密钥存放在 Obsidian 的 SecretStorage，Harness 使用 CLI 的登录状态或启动环境。

## 常见问题

- **插件列表找不到 PDF Read Copilot**。核对插件目录名和安装步骤中的三个文件，再重新加载 Obsidian。
- **批注一直显示 Queued for analysis**。API 模式下核对请求地址、格式、模型和已保存的密钥。Harness 模式下检查 Obsidian 能否找到 CLI，以及 CLI 能否发出非交互请求。已保存的标注仍可从 Vault 找到。
- **找不到 Profile note**。填写相对于 Vault 根目录的路径，例如 `Research/Agent Profile.md`。

## 开发

```sh
npm ci
npm test
npm run build
```

构建包含 TypeScript 类型检查。实现细节见[有限上下文检索](docs/adr/0001-bounded-context-retrieval-on-reanalysis.md)、[阅读轨迹](docs/adr/0002-vault-reading-trail.md)、[知识节点](docs/adr/0003-vault-knowledge-nodes.md)和[材料快照](docs/adr/0004-material-snapshots.md)。
