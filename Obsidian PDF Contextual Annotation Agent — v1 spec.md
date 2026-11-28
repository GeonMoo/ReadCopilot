# Obsidian PDF Contextual Annotation Agent — v1 规格

## 1. 产品意图

做一个以 Obsidian (本地位置：`D:\Program Files\Obsidian`) 为阅读环境的 PDF 标注插件。

用户阅读 PDF 时，只需要进行两种自然动作：

- 高亮文字
- 框选区域 / 图片

插件立刻把标注持久化，并把它作为一个分析任务提交给 Agent。

Agent 在后台结合：

1. 当前标注原文
2. 当前 PDF 中此前已经产生的相关标注
3. 当前 PDF 中后来产生、但在“重新分析”时已经存在的相关标注
4. 用户长期背景
5. 当前标注上一次的 AI 解释（可通过 γ 调节影响）

生成最适合当前用户理解的解释。

核心目标不是“保存 PDF 高亮”，而是：

> **让 PDF 在阅读过程中逐渐变成一份带有个人上下文、可重新理解、可追溯来源的智能阅读层。**

---

# 2. 核心交互闭环

```text
阅读 PDF
   ↓
高亮文字 / 框选区域
   ↓
原位置出现旋转 Icon
   ↓
立即持久化 Annotation
   ↓
生成 annotation.md / metadata.json / capture.png
   ↓
加入 Agent Queue
   ↓
Agent 自动选择相关历史上下文
   ↓
生成个性化解释
   ↓
生成 analysis.md / analysis.png
   ↓
旋转 Icon 消失
   ↓
用户滚动回该位置
   ↓
右侧 Margin 自动出现解释
```

整个过程中用户不需要主动打开 Chat、复制文字或发 Prompt。

---

# 3. 标注对象模型

每一个标注都是一个永久稳定的 `Annotation Object`。

```yaml
annotation_id: uuid

source:
  pdf_path: xxx.pdf
  pdf_hash: ...
  page: 17
  rects: [...]
  selected_text: "..."
  type: text | region

annotation_created_at: timestamp

artifact:
  raw_markdown: annotation.md
  metadata: metadata.json
  capture: capture.png

analysis:
  markdown: analysis.md
  image: analysis.png
  analysis_created_at: timestamp
  gamma: 0.3

context_manifest:
  - annotation_id: ...
    reason: ...
    relevance: ...
```

关键原则：

### 原始标注不可变

`selected_text / capture / PDF position`

属于事实层。

Agent 不得修改。

### AI 解释可刷新

一个 Annotation 在 UI 中永远只显示：

**最新一次解释。**

重新分析时直接更新当前解释，不做面向用户的 AI 历史版本管理。

---

# 4. 时间模型

系统存在两条不同时间线。

### Annotation Timeline

表示用户实际阅读顺序：

```text
A → B → C
```

该顺序不会因为重新分析而改变。

### Analysis Timeline

表示 Agent 的理解更新时间：

```text
A₁ → B₁ → C₁ → B₂
```

`B₂` 是用户之后重新分析 B 得到的新解释。

因此：

```text
annotation_created_at != analysis_created_at
```

这两个时间必须永久分开。

---

# 5. Agent 上下文模型

第一次读到 B：

```text
A → B
```

可以近似理解为：

\[
B_1=f(B_{raw}, A, UserBackground)
\]

之后已经读到 C，再重新分析 B：

\[
B_2 =
f(
B_{raw},
A,
C,
\gamma B_{1-analysis},
UserBackground
)
\]

其中：

### B_raw

B 的原始高亮内容。

始终为事实输入。

**永远不因为 γ 而衰减。**

### B₁-analysis

上一次 AI 对 B 的解释。

### γ

只控制：

> “过去 AI 的解释应该在多大程度上影响这一次重新理解。”

例如：

```text
γ = 1
高度参考以前的解释

γ = 0.3
适度参考，但允许新上下文推翻旧理解

γ = 0
完全避免旧解释造成锚定
```

v1 应提供一个默认 γ，同时允许用户在手动重新分析时调整。

---

# 6. Context Selector

Agent 可以自主决定：

> 当前分析应该参考当前 PDF 中哪些其他 Annotation。

用户不需要确认。

例如重新分析 B：

```text
候选池：

A
C
D
E
F
```

Agent 最终可能选择：

```text
A
C
F
```

但这个决定必须 **可检查**。

用户展开 Context Inspector 后应看到：

```text
本次使用

A
因为它定义了当前概念的前置假设

C
因为它提供了作者后文给出的正式定义

F
因为它提供了相关公式的推导

未采用

D
信息与 A 基本重复

E
语义相关度过低
```

因此：

**Agent 拥有选择权，但没有黑箱权。**

---

# 7. v1 Context Scope

默认上下文搜索范围：

```text
当前 PDF 的 Annotation
+
当前用户 Background Profile
```

v1 不进行：

```text
整个 Vault
所有 PDF
整个个人知识库
```

的全库语义检索。

用户 Background 建议第一版采用：

```text
一个显式维护的 Obsidian Profile Note
```

例如：

```text
Agent Profile.md
```

而不是让 Agent 任意搜索整个 Vault。

---

# 8. 文件系统设计

建议在 Vault 中采用：

```text
PDF Notes/
└── paper-name/
    ├── paper.pdf
    │
    └── annotations/
        ├── ann-001/
        │   ├── annotation.md
        │   ├── metadata.json
        │   ├── capture.png
        │   ├── analysis.md
        │   └── analysis.png
        │
        ├── ann-002/
        │   └── ...
        │
        └── ann-003/
```

文字标注：

```text
annotation.md
metadata.json
capture.png
```

框选标注：

```text
annotation.md
metadata.json
capture.png
```

Agent 分析结束：

```text
analysis.md
analysis.png
```

其中 `analysis.png` 可定义为解释卡片的可携带渲染快照；具体视觉生成方式属于实现阶段决策。

---

# 9. PDF Position Index

每个 Annotation 必须保存：

```text
PDF path
PDF hash
page number
normalized rectangle coordinates
selected text / image region
annotation ID
```

目标是形成：

```text
Annotation → PDF
PDF → Annotation
```

双向索引。

不能只保存页码。

例如：

```text
paper.pdf#page=17
```

不足以满足需求。

必须至少包含区域坐标。

文字标注最好额外保存文字内容作为位置 fingerprint，从而增强跳转稳定性。

---

# 10. PDF Margin UI

核心参考体验：

**MarginNote 式正文 + 页边解释。**

用户正常滚动 PDF。

当某个 Annotation 进入可视范围：

```text
PDF正文          Margin

██████████       ┌──────────────┐
████高亮██ ────→ │ AI Explanation│
██████████       │ ...           │
                 │ Aug 9 22:36   │
                 └──────────────┘
```

解释卡片底部显示：

```text
analysis_created_at
```

而不是 annotation 创建时间。

多个标注位置接近时，Margin Renderer 负责避免卡片互相覆盖。

---

# 11. Processing 状态

用户一完成高亮：

原 Annotation 附近立即出现：

```text
⟳
```

代表：

```text
annotation 已成功提交
+
Agent 正在分析
```

状态机：

```text
CREATED
   ↓
PERSISTED
   ↓
QUEUED
   ↓
ANALYZING
   ↓
COMPLETED
```

在：

```text
QUEUED
ANALYZING
```

状态显示旋转 Icon。

`COMPLETED` 后消失。

重新分析：

```text
B
↓
点击 Re-analyze
↓
旋转 Icon 再次出现
↓
新分析完成
↓
覆盖 current analysis
↓
更新时间
↓
Icon 消失
```

---

# 12. Git Blame 式 Freshness View

插件提供：

```text
Freshness Toggle
```

关闭：

所有解释框采用正常统一视觉。

开启：

根据：

```text
analysis_created_at
```

显示解释的新鲜程度。

原则：

```text
越新 → 越深
越旧 → 越浅
```

类似 IDE / Git Blame 的时间热度视图。

例如：

```text
A    ░░░░  很久以前解释
B    ▒▒▒▒
C    ▓▓▓▓
D    ████  最近解释
```

颜色应基于**当前 PDF 内解释时间的相对排序**。

必须满足：

```text
analysis_created_at(A)
<
analysis_created_at(B)

⇒

visual_depth(A)
<
visual_depth(B)
```

如果重新分析 B：

```text
A₁ → B₁ → C₁
```

变成：

```text
A₁ → C₁ → B₂
```

则：

```text
B
立即成为最深

A / C
相对变浅
```

这让整篇 PDF 形成一张：

> **认知新鲜度地图**

---

# 13. Annotation Notes View

插件提供一个 Toggle：

```text
PDF View
↕
Annotation Notes View
```

Notes View 展示当前 PDF 的所有：

```text
文字标注
图片标注
AI 解释
```

按 Annotation 创建顺序排列。

点击任意 Annotation：

```text
Annotation Card
      ↓
定位 PDF
      ↓
自动滚动
      ↓
精确跳到 page + coordinates
      ↓
高亮原始位置
```

---

# 14. 手动重新分析

每个 Annotation 提供：

```text
Re-analyze
```

触发时：

1. 不改变 Annotation 创建时间
2. 不改变 Annotation 阅读顺序
3. 获取当前时刻可用的 Annotation Context
4. Agent 重新检索相关标注
5. 加入当前 B 原始内容
6. 按 γ 加入旧 B Analysis
7. 加入 User Background
8. 生成新解释
9. 覆盖旧解释
10. 更新 `analysis_created_at`
11. 更新 Context Manifest
12. 更新 Freshness 颜色

---

# 15. 推荐内部架构

```text
┌──────────────────────────────┐
│      Obsidian PDF Viewer     │
└──────────────┬───────────────┘
               │
       highlight / region
               │
               ▼
┌──────────────────────────────┐
│     Annotation Controller    │
└──────────────┬───────────────┘
               │
               ├── Artifact Writer
               │
               ├── Position Index
               │
               └── Processing UI
               │
               ▼
┌──────────────────────────────┐
│        Analysis Queue        │
└──────────────┬───────────────┘
               ▼
┌──────────────────────────────┐
│       Context Selector       │
│                              │
│ current PDF annotations      │
│ relevance ranking            │
│ context reason               │
└──────────────┬───────────────┘
               ▼
┌──────────────────────────────┐
│      Agent Orchestrator      │
│                              │
│ raw annotation               │
│ selected context             │
│ user profile                 │
│ previous analysis × gamma    │
└──────────────┬───────────────┘
               ▼
┌──────────────────────────────┐
│       Analysis Writer        │
└──────────────┬───────────────┘
               ├─────────────┐
               ▼             ▼
       Margin Renderer   Notes View
               │
               ▼
        Freshness Layer
```

插件建议拆成 8 个模块：

1. PDF Annotation Layer
2. Annotation Store
3. Position Index
4. Analysis Queue
5. Context Selector
6. Agent Orchestrator
7. Margin Renderer
8. Annotation Notes View

---

# 16. Agent 决策边界

Agent 可以自主决定：

- 哪些已有 Annotation 相关
- 上下文排序
- 上下文裁剪
- 如何解释
- 用什么例子
- 如何结合 User Background
- Context relevance 分数
- Context selection reason

Agent不能自主决定：

- 修改 PDF
- 修改原高亮
- 修改用户笔记
- 删除 Annotation
- 改变 Annotation 顺序
- 搜索整个 Vault
- 搜索其他 PDF
- 将旧 AI 解释当成原始事实

所有 Context 选择必须可审计。

---

# 17. v1 Non-goals

明确不做：

- Knowledge Graph
- 自动修改用户原笔记
- 所有 PDF 的跨库检索
- 整个 Vault 的全局 RAG
- 多人协作
- 外部 PDF Reader 集成
- 面向用户的 AI Analysis Version History

---

# 18. Testable Acceptance Criteria

用一个包含文字和图片的 PDF 进行测试。

用户连续创建 10 个 Annotation。

### AC-01 标注反馈

完成高亮后立即看到旋转 Icon。

用户能够明确判断：

> 标注已经被系统接收。

### AC-02 本地持久化

几秒内产生：

```text
annotation.md
metadata.json
capture.png
```

即使 Agent 调用失败，原始标注仍然存在。

### AC-03 后台分析

系统自动进入分析 Queue。

不需要用户额外点击。

### AC-04 分析产物

分析成功后产生：

```text
analysis.md
analysis.png
```

### AC-05 状态反馈

分析期间：

```text
旋转 Icon 存在
```

分析完成：

```text
Icon 消失
```

### AC-06 Margin Explanation

用户滚动回 Annotation 位置时：

对应解释自动出现在 PDF 右边 Margin。

不需要点击标注。

### AC-07 Analysis Timestamp

解释卡片明确显示：

```text
analysis_created_at
```

### AC-08 双向定位

进入 Annotation Notes View 后，可以看到当前 PDF 的全部文字和图片标注。

点击任何标注：

必须自动滚动到正确：

```text
PDF
page
coordinates
```

### AC-09 Re-analysis

选择第 3 条 Annotation 执行：

```text
Re-analyze
```

原位置再次出现旋转 Icon。

新分析完成后：

旧解释不再呈现，只呈现最新解释。

### AC-10 Re-analysis Context

重新分析第 3 条时，Agent 可以利用：

**第 3 条之后产生的 Annotation。**

即：

```text
A → B → C → ReAnalyze(B)

允许：

B₂ = f(A, Braw, C, γB₁, Background)
```

### AC-11 Context Audit

用户能够看到本次 Agent：

```text
选择了哪些 Annotation
为什么选择
```

### AC-12 Freshness

重新分析后：

```text
B.analysis_created_at = newest
```

开启 Freshness Toggle：

```text
B 颜色最深
```

其他较旧解释相对变浅。

---

# 19. Pressure-pass 后确认的核心发现

最初假设：

> Annotation 顺序可能被重新排列，从而改变 Context。

访谈后被否定。

真实模型是：

> **Annotation 顺序永久不变；重新分析本身是一种新的时间事件。**

因此：

```text
A → B → C → B₂
```

不是：

```text
A → C → B
```

第二个重要修正：

γ 不影响：

```text
B raw annotation
```

γ 只影响：

```text
B previous AI interpretation
```

这防止 Agent 把自己的旧解释误当成事实。

---

# 20. v1 核心设计原则

整个插件可以压缩成五句话：

### 1. Annotation 是事实

原文永远优先于 AI。

### 2. Analysis 是当前理解

可以随着新的阅读上下文而变化。

### 3. Context 是时间相关的

过去的 Annotation 可以被未来获得的知识重新解释。

### 4. Agent 可以自主，但必须可审计

自动化不能以不可解释为代价。

### 5. PDF 本身成为认知界面

Freshness Color 让用户一眼看到：

**哪些地方最近重新理解过，哪些地方还是旧理解。**

---

# 21. Residual Risks

目前剩余的不确定性不阻塞 v1 开发，但实现阶段需要做决定：

1. PDF.js / Obsidian 原生 PDF Viewer 的 annotation overlay 接入方式
2. Region Selection 如何稳定截图
3. Analysis PNG 的具体用途与渲染格式
4. Context Selector 使用 embedding、LLM rerank 或混合方案
5. Margin 卡片碰撞布局算法
6. γ 默认值
7. User Background Profile 的具体 schema
8. Agent Provider/API 配置
9. 同时快速创建大量 Annotation 时的并发与限流策略

这些属于**实现决策**，不需要重新打开需求访谈。

---

# 22. 推荐下一步 Handoff

下一阶段不应继续做需求访谈，而应该进入：

**Architecture / Technical Planning**

重点验证三件事情：

1. Obsidian 当前 PDF Viewer 是否能可靠挂载 annotation overlay 与 selection event
2. 如何设计 page + normalized coordinates 的稳定双向索引
3. 如何实现异步 Queue，使 PDF 阅读体验不被 LLM 请求阻塞

完成这一步后，再进入插件实现。