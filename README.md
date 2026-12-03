# PDF Read Copilot

面向 Obsidian 的本地优先 PDF 上下文标注插件。阅读 PDF 时可以直接选中文字或框选区域，插件会保存可恢复的原始标注，并把当前标注、同一 PDF 的相关标注、显式 Profile note 和（重新分析时的）旧解释交给分析 provider。

当前版本：`0.1.0`  
最低 Obsidian 版本：`1.11.4`

## 先了解当前版本

- 插件使用自带的 PDF.js 工作台渲染 PDF，当前没有接入 Obsidian 原生 PDF viewer 的 annotation adapter。
- 仓库目前没有发布到 Community Plugins，也没有提供 release ZIP；从源码安装请按下面的手动安装步骤操作。
- 设置页可选 API 或 Harness。API 支持 MiniMax Token Plan、DeepSeek API 和自定义服务，Harness 支持桌面版的 Codex 和 Claude Code。
- 工作台的 `Conclusion` 标题右侧提供编辑和重新生成图标，悬停时显示操作名称。
- 左键点击 PDF 上的批注，会在右侧定位到对应批注并展开 Conclusion。右键打开批注菜单，可选择 **Add to conclusion**，把随手记下的想法追加到该条 Conclusion 末尾的 `appendix`。重新生成 Conclusion 时会保留这些内容。
- 从同一个菜单选 **Chat with this** 可以连续追问。聊天会使用该页文字、当前批注与可用的框选图、最新 Conclusion、同一 PDF 的相关批注和对话上下文，回答格式跟随提问。Profile note 用于生成 Conclusion。每轮回答都可以连同问题一起保存到 `appendix`。

## 知识图谱

- 在命令面板运行 **Create knowledge map**，输入一个问题。ReadCopilot 会用已配置的 AI 检索 vault 内的批注、历史 Conclusion 和已有知识节点。可用 **Add a vault note** 加入普通笔记。
- 在草稿里检查证据，通过对话继续修订。点击 **Accept draft** 后，问题会保存为 `Knowledge Maps/` 下的 Markdown 节点。节点用双链引用材料，材料可以通过 Obsidian 的反向链接找到节点。
- 运行 **Update knowledge map** 复核当前节点或挑选一个节点。每项改动都可以单独接受，涉及手工编辑的段落默认保留。没有实质变更时跳过写入。
- 运行 **View knowledge map history** 回看定稿和当时引用的内容、定位及附件。材料快照由插件保存在 vault 的插件目录中。

## 安装

### 从源码构建

在项目目录执行：

```powershell
npm install
npm run build
```

构建完成后，`dist` 目录会包含可直接部署的三个文件：

```text
dist/
├── main.js
├── manifest.json
└── styles.css
```

将这三个文件复制到目标 Vault 的插件目录：

```text
<Vault>/.obsidian/plugins/pdf-contextual-annotation-agent/
├── main.js
├── manifest.json
└── styles.css
```

PowerShell 示例：

```powershell
$vault = "D:\Notes\MyVault"
$plugin = Join-Path $vault ".obsidian\plugins\pdf-contextual-annotation-agent"
New-Item -ItemType Directory -Force $plugin | Out-Null
Copy-Item dist/main.js, dist/manifest.json, dist/styles.css $plugin -Force
```

如果拿到的是已经构建好的插件包，则不需要执行 `npm install` 或 `npm run build`，直接复制这三个文件即可。

### 在 Obsidian 中启用

1. 打开目标 Vault。
2. 进入 **Settings → Community plugins**。
3. 关闭 **Restricted mode**（如果该 Vault 仍处于受限模式）。
4. 在已安装插件列表中启用 **PDF Read Copilot**。
5. 如果插件列表没有立即刷新，重新加载 Obsidian 或关闭后再次打开 Vault。

## 首次配置

进入 **Settings → PDF Read Copilot**，建议先完成以下配置：

| 设置 | 默认值 | 用途 |
| --- | --- | --- |
| `Annotations root` | `PDF Notes` | 标注原始 bundle、队列和位置索引的 Vault 内目录。必须是 Vault-relative 路径，不能填绝对路径或包含 `..`。 |
| `Profile note` | `Agent Profile.md` | 提供给单条批注的分析 agent，记录个人背景、阅读目标和术语偏好。 |
| `Provider API key` | 空 | 输入后点击 **Save configuration** 或按回车。每个服务商的密钥独立保存在 Obsidian `SecretStorage`。点击 **Clear key** 清除当前服务商的密钥。 |

建议在 Vault 根目录创建 `Agent Profile.md`，例如：

```markdown
# Agent Profile

- 我正在研究：……
- 已掌握的背景：……
- 解释偏好：先给结论，再给证据；保留关键术语的英文原文。
```

### 选择分析模式

在 **Analysis mode** 选择 **API** 或 **Harness**。此设置同时用于生成 PDF 批注的 Conclusion 和 **Chat with this**。旧配置默认使用 API。

#### API

1. 在 **Analysis provider** 选择 **MiniMax Token Plan**、**DeepSeek API** 或 **Custom**。
2. 在 **API format** 选择 **Anthropic Messages** 或 **OpenAI Chat Completions**。MiniMax 需要选择账号所属地区，两种服务的官方地址会自动显示。自定义服务需填写完整的 Messages 或 Chat Completions 请求 URL。
3. 核对 **Model**。MiniMax 预填 `MiniMax-M3`，DeepSeek 预填 `deepseek-flash`。在 **Provider API key** 保存对应服务的密钥。MiniMax 使用 Token Plan 的订阅密钥。
4. 使用 DeepSeek Flash 时，点击 **Verify image recognition** 验证当前模型和接口。插件只发送一张随机数字测试图，模型读对数字即通过。

**Saved configurations** 显示各服务商保存的模型、接口格式和密钥状态。点击 **Use** 切换服务商，点击 **Delete** 移除未使用的配置。当前服务商标记为 **In use**，切换后即可删除。密钥单独保存在 Obsidian SecretStorage，可在对应服务商下点击 **Clear key** 清除。

#### Harness

1. 在桌面版 Obsidian 选择 **Harness → Codex** 或 **Harness → Claude Code**。
2. 安装对应 CLI，并先在终端运行 `codex login` 或 `claude auth login`。也可以让 Obsidian 启动时继承 CLI 的 API 密钥环境变量。Codex 使用 `CODEX_API_KEY`，Claude Code 使用 `ANTHROPIC_API_KEY`。
3. **Executable path** 留空时从 Obsidian 的 `PATH` 查找 CLI。若桌面启动器找不到它，可填写可执行文件的绝对路径，Windows 上填写 `.exe`。**Model** 留空时使用 CLI 默认模型。文字模型可关闭 **Send region captures**，聊天仍可使用 PDF 页面文本和已有的截图证据。

Harness 每次以非交互方式调用 CLI。**Chat with this** 会在本次会话中传入之前的问答，CLI 完成后显示整条回复。

## 使用方法

### 1. 在 ReadCopilot 中打开文档

任选一种方式：

- 点击左侧工具栏 **ReadCopilot: Open document**。按名称或路径搜索 Vault 内的文档，或粘贴 HTTP(S) 链接并按 Enter 打开。
- 在文件列表中右键文档，选择 **Open in ReadCopilot**。
- 运行命令面板中的 **PDF Read Copilot: Open document**，将当前文档在 ReadCopilot 中打开。如果当前没有可读文档，会显示文件选择器。
- 运行 **PDF Read Copilot: Open URL document** 并粘贴公开的 HTTP(S) PDF 或 HTML 链接。插件在 Vault 根目录创建仅含网址的 `.readlink` 快捷方式。双击或在文件列表中打开快捷方式即可联网加载原文。批注和 Conclusion 保存在 **Annotations root**，同一网址重新打开后会恢复已有记录。

在 **Settings → PDF Read Copilot** 打开 **Open PDFs on single click** 后，可直接单击文件列表中的 PDF。该设置默认关闭，插件启用时会提示设置入口。

支持 PDF、Markdown、TXT、HTML/HTM 和 Word（DOC/DOCX）。单击 Markdown 仍进入 Obsidian 原生笔记视图，也可以选择在 ReadCopilot 中以阅读模式打开，直接选中文本划线。TXT、HTML 和 Word 文档可从文件列表打开。

- **Markdown 和 TXT** 使用 Obsidian 主题显示。Markdown 保留标题、列表、代码块和表格，TXT 保留换行。
- **HTML** 以静态阅读视图显示标题、表格和图片。本地 HTML 支持内嵌位图和库内相对路径图片。在线 HTML 可加载网页图片并解析相对链接。仅支持服务器返回的静态正文。
- **DOC/DOCX** 需要 Windows 桌面版 Obsidian 和本机 Microsoft Word。ReadCopilot 在本机生成临时 PDF 预览，保留 Word 的分页、表格和图片布局。
- **划线和高亮** 支持所有格式。PDF 和 Word 预览还支持框选截图。

工作台默认适宽显示。按住 `Ctrl` 滚动鼠标滚轮，可围绕光标位置放大或缩小 PDF。工具栏的缩放按钮以适宽为 100%，点击 **Fit width** 可恢复适宽，点击手形按钮后可拖动页面。

在桌面版点击工具栏的导出图标并选择目录，即可导出当前 PDF 的完整阅读笔记。导出完成后会自动打开结果文件夹并定位到 `reading-notes.md`。笔记按页码和位置排列摘录、框选截图及对应的 Conclusion，包含追加笔记。分享时请一起保留同目录下的 `captures/`（若有框选截图）。

按 `C` 或点击工具栏的 **Cursor**（箭头图标）进入阅读选区模式。拖选文字后，按 `U` 保存下划线，按 `H` 保存高亮。当前阅读器没有选区时，按 `U` 或 `H` 可直接切换到对应的自动标注模式，也可点击工具栏的下划线或高亮按钮。侧边栏的 Region 卡片显示框选截图，点击图片可回到原位置。

在 PDF 工作台中，`1`–`5` 依次选择琥珀、珊瑚、绿、蓝、紫，`Ctrl+-` 缩小，`Ctrl++`（也可按 `Ctrl+=`）放大，`D` 切换拖动，`T` 切换批注栏，`R` 切换框选。可在 **Settings → PDF Read Copilot → Hotkeys** 选中对应输入框并按下新的组合键，或点 **Reset** 恢复该项默认值。工具栏悬停提示会显示当前快捷键。

右键 PDF、Word、TXT、Markdown、HTML 或 `.readlink`，选择 **Renamed with ReadCopilot**，在原目录生成 `title_year_author.原扩展名` 格式的文件名。多作者使用首位作者姓氏加 `et al`。元数据缺项时，插件将首页或开头的文本发送给当前配置的 AI 服务补全。`.readlink` 从它指向的网页或 PDF 取名。仍缺失的年份或作者用 `UnknownYear` 或 `UnknownAuthor` 表示。同名时追加编号。

### 2. 创建文字标注

1. 在工具栏选择下划线或高亮，再从色板选色。也可使用自定义色块。
2. 用鼠标拖选一段文字。
3. 松开鼠标后，插件会自动捕获选区并创建标注；不需要再点击保存。

新标注会保存各自的样式和颜色。已有文字标注默认显示为下划线。

插件会记录 PDF 路径、PDF hash、页码、规范化坐标和选中文字，同时生成截图。原始数据写入成功后才进入分析队列，因此 provider 暂时不可用时，原始标注仍然保留。

### 3. 创建区域标注

1. 点击阅读工具栏上的 **Region capture** 按钮，或在阅读区域按 `R` 切换区域模式。
2. 在 PDF 页面上拖出矩形。
3. 松开鼠标完成捕获；区域模式会自动关闭。

键盘操作：`Escape` 取消，`Arrow` 微调矩形，`Shift + Arrow` 大步调整，`Enter` 提交。

使用 DeepSeek Flash 时，分析请求会附带当前框选的 PNG 截图。文字标注与同一 PDF 中的其他标注仍以文本和元数据提供。

### 4. 查看分析状态

右侧状态栏会依次显示：

```text
Capturing annotation
Queued for analysis
Analyzing annotation
Analysis current
```

provider 失败时会保留原始 bundle，并将队列记录重新置为待处理状态。常见的 `provider endpoint is required` 表示还没有完成上面的高级 provider 配置。

### 5. 查看解释、定位和上下文审计

- PDF 右侧的 margin 会显示当前可见页已有的 `analysis.md` 内容。
- 右侧 notes 列表中的条目格式为 `页码 · 选中文字`（区域标注显示 `region`）；点击条目会跳回对应页和坐标。
- 将鼠标移到条目上，点击右上角的 **×** 删除标注。删除会移除 PDF 上的标记和待分析任务。原始标注和分析保存在同一 PDF 目录下的 `.deleted-<annotation-id>` 文件夹中，可移回 `annotations/<annotation-id>` 后重启 Obsidian 恢复。
- 点击 PDF 上的标注框，会打开 Context Inspector，分别列出 `Selected` 和 `Rejected` 的上下文、选择原因及相关度。
- 同一 PDF 的标注会按页码距离排序；其他 PDF 的标注会被明确拒绝，不会混入本次上下文。

## Vault 中会生成什么

默认 `Annotations root` 为 `PDF Notes`，实际目录按 PDF hash 和 annotation ID 保存：

```text
PDF Notes/
├── <pdf-hash>/
│   └── annotations/
│       └── <annotation-id>/
│           ├── annotation.md
│           ├── metadata.json
│           ├── capture.png
│           └── analysis/
│               ├── analysis.md
│               ├── analysis.png
│               ├── context-manifest.json
│               └── history/<归档时间>/
│                   ├── analysis.md
│                   ├── analysis.png
│                   ├── context-manifest.json
│                   └── references.md
├── queue/
│   └── <annotation-id>.json
└── position-index.json
```

- `annotation.md`：原始标注文本或区域描述，包含指向源 PDF 的 Obsidian 双链。
- `metadata.json`：PDF hash、页码、坐标、创建时间和 artifact 路径。
- `capture.png`：文字选区或区域的截图。
- `analysis/analysis.md`：最新解释，末尾用 Obsidian 双链列出本次使用的原始批注。侧边栏读取此文件。
- `analysis/analysis.png`：分析图像产物；v0.1 主要用于保持 artifact 契约，文字解释请以 `analysis.md` 为准。
- `context-manifest.json`：本次分析选择了哪些上下文、为什么选择，以及哪些内容被拒绝。
- `analysis/references.md`：本版本已采用和未采用的材料及其理由。
- `analysis/history/`：每次重新分析成功后，按归档时间保留上一份最后保存的解释、图片、上下文记录和引用明细。
- `queue/` 与 `position-index.json`：插件内部的持久化队列和定位索引，请不要手动改名或删除。

插件启动时会检查过期的 `ANALYZING` lease、修复 staging bundle、重建位置索引并补齐缺失的队列记录。不要删除 `PDF Notes` 下的内部文件来“清空状态”；如果要清理数据，请先备份并按 annotation bundle 目录处理。

## 隐私与数据边界

首次解释使用当前标注及其可用图像。重读按文本匹配挑选最多 3 条同 PDF 的其他标注，页距用于打破相近匹配的平局。模型可发起最多 2 次补充搜索，合计新增最多 3 条原始标注。搜索也会匹配其他标注的最新 AI 结论，并把采用的摘录标记为「历史解读」。当前标注自己的旧结论可在「版本历史」中查阅。配置的 Profile note 用于调整讲解方式。

插件按当前 PDF 选取分析材料。API 模式把材料发送给配置的 endpoint，Harness 模式通过本机 CLI 把材料发送给 CLI 使用的模型服务。API 模式的密钥保存在 Obsidian `SecretStorage`，Harness 使用 CLI 已保存的登录状态或它自己的环境变量。

## 常见问题

### 插件没有出现在列表中

确认目录名称严格为 `pdf-contextual-annotation-agent`，且目录内同时存在 `manifest.json`、`main.js` 和 `styles.css`。完成复制后重新加载 Obsidian，并确认已关闭 Restricted mode。

### PDF 能打开，但分析一直显示 `Queued for analysis`

在 Harness 模式中，确认 Obsidian 能找到 CLI，且 CLI 在终端里能完成一次非交互请求。检查登录状态或启动环境中的 API 密钥，并确认模型支持启用的输入类型。

在 API 模式中检查以下设置。

1. `data.json` 中的 `provider.endpoint` 和 `provider.model` 是否已填写；
2. 设置页是否已保存 API key（如果 provider 需要认证）；
3. endpoint 是否返回可解析的 Chat Completions 响应；
4. Obsidian 开发者工具 Console 中是否有网络或 CORS 错误。

原始标注位于 `PDF Notes/<pdf-hash>/annotations/<annotation-id>/`，不会因分析失败而丢失。

### Profile note 没有生效

确认文件路径与设置中的 `Profile note` 完全一致，并且使用 Vault-relative 路径。例如 `Research/Agent Profile.md` 是有效路径，`C:\...`、`/absolute/path` 和包含 `..` 的路径无效。

### 查看旧解释和引用明细

在标注结论下打开「版本历史」，可以查看首次解释及各次重读解释。「引用明细」打开该版本使用的材料。在桌面启用 Obsidian 的「页面预览」后，也可以悬停阅读。

## 开发者验证

```powershell
npm install
npm run typecheck
npm test
npm run build
```

如需进行 Obsidian GUI smoke check，先执行构建，再生成一次性测试 Vault：

```powershell
node tests/fixtures/obsidian-vault/generate-smoke-vault.mjs
```

生成的 `tests/fixtures/obsidian-vault/generated` 是 disposable smoke vault，请不要把它当作自己的工作 Vault 使用。
