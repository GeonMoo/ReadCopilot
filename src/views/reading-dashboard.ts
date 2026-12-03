import { FileView, type TFile } from "obsidian";
import { nodeProperty, nodeVersionId } from "../knowledge/knowledge-node";
import { MaterialSnapshots } from "../knowledge/material-snapshots";
import type PdfContextualAnnotationPlugin from "../main";
import { PositionIndex } from "../storage/position-index";
import { localDay, type ActivitySnapshot } from "../storage/reading-activity";
import { ReadingDwell } from "../storage/reading-dwell";
import { SHORTCUT_EXTENSION } from "../integration/document/remote-document";
import { readFileReadingKeys } from "./file-reading-badges";
import { notifyWorkbenchFailure } from "./pdf-workbench-view";

const boardPath = "AI 阅读看板.md";
const activityPath = "AI 阅读活动.md";
const boardMarker = "readcopilot-dashboard: true";
const activityNote = [
  "[[AI 阅读看板|返回阅读看板]]",
  "",
  "```readcopilot-activity",
  "```",
  "",
  "## 统计口径",
  "",
  "- **阅读时长**是 ReadCopilot 前台 PDF 阅读工作台的停留采样，包含 URL PDF。工作台失焦会暂停计时，前台停在同一页仍会计时。",
  "- **AI 交互**每次成功回答、保存标注解读或完成知识研究草稿计一次。解读包含自动生成和手动重跑，网络重试和内部模型调用按一次结果计。",
  "- **新建节点**按当前库内 ReadCopilot 知识节点的首版快照日期计数。更新节点不会增加创建数量。",
  "- **待阅 PDF**按直接所属文件夹计数。未发现累计停留、标注或近期访问记录的本地 PDF 计为待阅。各榜单以当前库内 PDF 和 URL PDF 为范围，笔记数以保存的标注为单位。",
  "- 阅读和 AI 日数据从部署起记录，保存在当前设备的 Obsidian 本地存储。历史累计阅读时间仍可用于排行，缺少日期的历史时长和 AI 交互无法回填。日期按设备本地时间划分。",
  ""
].join("\n");

export interface DashboardDocument {
  path: string;
  title: string;
  folder?: string;
  notes: number;
  milliseconds: number;
  visited: boolean;
}

interface Day {
  date: string;
  readingMs?: number;
  ai?: number;
  nodes: number;
}

const duration = (ms: number) => ms === 0 ? "0 分钟" : ms < 60000 ? "<1 分钟" : Math.floor(ms / 60000) + " 分钟";
const text = (value: string) => value.replace(/[\\`*_~\[\]<>]/g, "\\$&").replace(/[\r\n]/g, " ");
const link = (path: string, label: string) => `[${text(label)}](<${encodeURI(path).replace(/#/g, "%23")}>)`;

export function calendar(snapshot: ActivitySnapshot, nodeCounts: Record<string, number>, today: Date): Day[] {
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (today.getDay() + 6) % 7);
  const last = localDay(today);
  const days: Day[] = [];
  for (let i = -77; i < 7; i++) {
    const date = localDay(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
    if (date > last) break;
    const record = snapshot.days[date];
    const covered = date >= snapshot.since;
    days.push({ date, readingMs: record?.readingMs ?? (covered ? 0 : undefined),
      ai: record?.ai ?? (covered ? 0 : undefined), nodes: nodeCounts[date] ?? 0 });
  }
  return days;
}

export function dashboardBoard(documents: readonly DashboardDocument[], days: readonly Day[]): string {
  const rank = (metric: "notes" | "milliseconds") => documents.filter((doc) => doc[metric] > 0)
    .sort((a, b) => b[metric] - a[metric] || a.path.localeCompare(b.path)).slice(0, 10)
    .map((doc) => `${link(doc.path, doc.title)} · ${doc.notes} 条标注 · ${duration(doc.milliseconds)}`);
  const folders = new Map<string, { total: number; unread: DashboardDocument[] }>();
  for (const doc of documents) {
    if (doc.folder === undefined) continue;
    const folder = folders.get(doc.folder) ?? { total: 0, unread: [] };
    folder.total++;
    if (!doc.visited && !doc.notes && !doc.milliseconds) folder.unread.push(doc);
    folders.set(doc.folder, folder);
  }
  const pending = [...folders].sort(([a, x], [b, y]) => y.unread.length - x.unread.length || a.localeCompare(b))
    .map(([folder, { total, unread }]) => `**${text(folder || "库根目录")}** · ${unread.length} / ${total} 待阅` +
      unread.sort((a, b) => a.path.localeCompare(b.path)).map((doc) => `<br>${link(doc.path, doc.title)}`).join(""));
  const week = days.slice(-7);
  const read = week.reduce((sum, day) => sum + (day.readingMs ?? 0), 0);
  const ai = week.reduce((sum, day) => sum + (day.ai ?? 0), 0);
  const active = week.filter((day) => day.readingMs).length;
  const nodes = week.reduce((sum, day) => sum + day.nodes, 0);
  const covered = week.filter((day) => day.readingMs !== undefined).length;
  const column = (name: string, cards: string[]) => [
    `## ${name}`, "", ...(cards.length ? cards : ["暂无记录"]).map((card) => "- [ ] " + card), ""
  ];
  return ["---", "kanban-plugin: board", boardMarker, "---", "",
    ...column("近 7 天", [
      "[[AI 阅读活动|查看每日热力图与统计口径]]",
      covered ? `阅读 ${duration(read)} · 有阅读记录 ${active} 天 · AI 交互 ${ai} 次` : "阅读与 AI 暂无日数据",
      `新建知识节点 ${nodes} 个`,
      ...(covered > 0 && covered < 7 ? [`日统计覆盖 ${covered} / 7 天`] : [])
    ]),
    ...column("标注最多", rank("notes")),
    ...column("累计阅读最久", rank("milliseconds")),
    ...column("文件夹待阅 · 每层直属 PDF", pending),
    ""
  ].join("\n");
}

export function registerReadingDashboard(plugin: PdfContextualAnnotationPlugin, pluginDir: string): void {
  const { app, vaultFileSystem: fs, readingActivity } = plugin;
  const snapshots = new MaterialSnapshots(fs, pluginDir + "/knowledge-snapshots");
  const keys = new WeakMap<TFile, { modified: number; value: readonly string[] }>();

  async function activity() {
    const nodeCounts: Record<string, number> = {};
    const seen = new Set<string>();
    let missing = 0;
    for (const file of app.vault.getMarkdownFiles()) {
      const id: unknown = app.metadataCache.getFileCache(file)?.frontmatter?.[nodeProperty];
      if (typeof id !== "string" || seen.has(id)) continue;
      try {
        let digest = nodeVersionId(await app.vault.cachedRead(file));
        const visited = new Set<string>();
        while (digest && !visited.has(digest)) {
          visited.add(digest);
          const version = await snapshots.readNode(digest);
          if (version.id !== id) break;
          if (!version.previous) {
            const date = new Date(version.createdAt);
            if (!Number.isFinite(date.getTime())) break;
            const key = localDay(date);
            nodeCounts[key] = (nodeCounts[key] ?? 0) + 1;
            seen.add(id);
            break;
          }
          digest = version.previous;
        }
      } catch {
        // A missing or damaged snapshot cannot establish a creation date.
      }
      if (!seen.has(id)) missing++;
    }
    return { days: calendar(readingActivity.snapshot(), nodeCounts, new Date()), missing };
  }

  let pending: Promise<TFile> | undefined;
  function refresh(): Promise<TFile> {
    if (pending) return pending;
    pending = (async () => {
      const [index, recent, daily] = await Promise.all([
        new PositionIndex(fs, plugin.settings.annotationsRoot).load(),
        plugin.readingTrail.snapshot(),
        activity()
      ]);
      const visited = new Set(recent.map(({ source }) => source.document));
      const files = app.vault.getFiles().filter((file) => ["pdf", SHORTCUT_EXTENSION].includes(file.extension.toLowerCase()));
      const documents: DashboardDocument[] = [];
      for (let offset = 0; offset < files.length; offset += 4) {
        const batch = await Promise.all(files.slice(offset, offset + 4).map(async (file) => {
          const modified = file.stat.mtime;
          const cached = keys.get(file);
          const value = cached?.modified === modified ? cached.value : await readFileReadingKeys(app.vault, file);
          keys.set(file, { modified, value });
          const local = file.extension.toLowerCase() === "pdf";
          const hash = value[0];
          const notes = index.byPdfHash[hash]?.length ?? 0;
          const milliseconds = new ReadingDwell(app, hash).entries().reduce((sum, [, , elapsed]) => sum + elapsed, 0);
          if (!local && !notes && !milliseconds) return;
          return {
            path: file.path, title: file.basename, folder: local ? file.parent?.path.replace(/^\/$/, "") ?? "" : undefined,
            notes, milliseconds, visited: visited.has(file.path)
          };
        }));
        for (const doc of batch) if (doc) documents.push(doc);
      }
      const content = dashboardBoard(documents, daily.days);
      if (!app.vault.getFileByPath(activityPath)) await app.vault.create(activityPath, activityNote);
      const board = app.vault.getFileByPath(boardPath);
      if (!board) return app.vault.create(boardPath, content);
      await app.vault.process(board, (current) => {
        if (!current.split(/\r?\n/).includes(boardMarker)) throw new Error("已有同名笔记 AI 阅读看板，无法更新生成的看板。");
        return content;
      });
      return board;
    })().finally(() => { pending = undefined; });
    return pending;
  }

  plugin.addCommand({
    id: "open-reading-dashboard", name: "打开或刷新 AI 阅读看板",
    callback: () => void refresh().then(async (file) => {
      const leaf = app.workspace.getActiveFile() === file ? app.workspace.getLeaf(false) : app.workspace.getLeaf("tab");
      if (leaf.view.getViewType() !== "kanban") {
        await leaf.setViewState({ type: "kanban", state: { file: file.path }, active: true }).catch(() => leaf.openFile(file));
      }
    }).catch(notifyWorkbenchFailure)
  });
  plugin.registerEvent(app.workspace.on("file-open", (file) => {
    if (file?.path === boardPath) void refresh().catch(notifyWorkbenchFailure);
  }));
  plugin.registerDomEvent(app.workspace.containerEl, "click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.targetNode;
    if (!target?.instanceOf(HTMLElement)) return;
    const link = target.closest<HTMLAnchorElement>("a.internal-link[data-href]");
    if (!link) return;
    const owner = app.workspace.getLeavesOfType("kanban").find(({ view }) => view.containerEl.contains(link))?.view;
    if (!(owner instanceof FileView) || owner.file?.path !== boardPath) return;
    const destination = app.metadataCache.getFirstLinkpathDest(link.dataset.href!, boardPath);
    if (!destination || !["pdf", SHORTCUT_EXTENSION].includes(destination.extension.toLowerCase())) return;
    event.preventDefault();
    event.stopPropagation();
    void plugin.activateWorkbench(destination).catch(notifyWorkbenchFailure);
  }, { capture: true });
  plugin.registerMarkdownCodeBlockProcessor("readcopilot-activity", async (_source, el) => {
    try {
      const { days, missing } = await activity();
      renderHeatmap(el, days);
      if (missing) el.createEl("p", { text: `${missing} 个节点缺少有效的首版快照，创建日期未知。` });
    } catch (error) {
      el.createEl("p", { text: "无法加载阅读活动：" + (error instanceof Error ? error.message : String(error)) });
    }
  });
}

const metrics = {
  readingMs: { label: "阅读时长", thresholds: [300000, 900000, 1800000], format: duration },
  ai: { label: "AI 交互", thresholds: [2, 5, 10], format: (n: number) => n + " 次" },
  nodes: { label: "新建节点", thresholds: [2, 3, 5], format: (n: number) => n + " 个" }
};

function renderHeatmap(el: HTMLElement, days: readonly Day[]): void {
  const root = el.createDiv({ cls: "pdf-agent-activity" });
  root.createEl("h2", { text: "近 12 周活动" });
  const controls = root.createDiv({ cls: "pdf-agent-activity-controls" });
  const picker = controls.createEl("label", { text: "显示 " }).createEl("select");
  for (const [value, { label }] of Object.entries(metrics)) picker.createEl("option", { text: label, value });
  const chart = root.createDiv({ cls: "pdf-agent-activity-chart" });
  const weekdays = chart.createDiv({ cls: "pdf-agent-activity-week" });
  for (const day of ["一", "二", "三", "四", "五", "六", "日"]) weekdays.createSpan({ text: day });
  const grid = chart.createDiv({ cls: "pdf-agent-activity-grid" });
  const legend = root.createEl("p", { cls: "pdf-agent-activity-legend" });
  const details = root.createEl("p", { attr: { "aria-live": "polite" } });
  let selected = days.length - 1;
  const describe = (day: Day) => [
    day.date,
    day.readingMs === undefined ? "阅读无日记录" : "阅读 " + duration(day.readingMs),
    day.ai === undefined ? "AI 无日记录" : "AI 交互 " + day.ai + " 次",
    "新建节点 " + day.nodes + " 个"
  ].join(" · ");
  const cells = days.map((day) => grid.createEl("button", { attr: { type: "button", title: describe(day), "aria-label": describe(day) } }));
  const select = (index: number, focus: boolean) => {
    selected = index;
    cells.forEach((cell, i) => {
      cell.tabIndex = i === index ? 0 : -1;
      cell.setAttribute("aria-pressed", String(i === index));
    });
    details.setText(describe(days[index]));
    if (focus) cells[index].focus();
  };
  cells.forEach((cell, i) => {
    cell.onclick = () => select(i, false);
    cell.onkeydown = (event) => {
      const delta = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[event.key];
      if (delta === undefined) return;
      event.preventDefault();
      select(Math.max(0, Math.min(days.length - 1, selected + delta)), true);
    };
  });
  const paint = () => {
    const metric = picker.value as keyof typeof metrics;
    const { thresholds, format } = metrics[metric];
    for (const [i, day] of days.entries()) {
      const value = day[metric];
      cells[i].dataset.level = value === undefined ? "unknown" : value === 0 ? "0"
        : String(1 + thresholds.filter((threshold) => value >= threshold).length);
    }
    legend.setText("浅 → 深 · 从 0 到 " + format(thresholds[2]) + "及以上 · 虚线表示缺少日记录");
  };
  picker.onchange = paint;
  select(selected, false);
  paint();
}
