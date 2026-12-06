import { ItemView, Notice, setIcon, setTooltip, TFile, type App, type WorkspaceLeaf } from "obsidian";
import type PdfContextualAnnotationPlugin from "../main";
import { notifyWorkbenchFailure } from "./pdf-workbench-view";

const viewType = "readcopilot-recent-reading";
const locateLabel = "Locate current document in file explorer";

export function registerRecentReading(plugin: PdfContextualAnnotationPlugin): void {
  const { app, recentReading } = plugin;
  const { workspace } = app;
  plugin.registerView(viewType, (leaf) => new RecentReadingView(leaf, plugin));
  let opening: Promise<WorkspaceLeaf | null> | undefined;
  const open = () => {
    opening ??= Promise.resolve().then(async () => {
      const [existing, ...duplicates] = workspace.getLeavesOfType(viewType);
      for (const duplicate of duplicates) duplicate.detach();
      if (existing) return existing;
      const explorer = workspace.getLeavesOfType("file-explorer").find((leaf) => leaf.getRoot() === workspace.leftSplit);
      const leaf = explorer ? workspace.createLeafBySplit(explorer, "horizontal") : workspace.getLeftLeaf(true);
      await leaf?.setViewState({ type: viewType });
      return leaf;
    }).finally(() => { opening = undefined; });
    return opening;
  };
  plugin.addCommand({
    id: "show-recent-reading",
    name: "Show recently read documents",
    callback: () => {
      void open().then((leaf) => leaf && workspace.revealLeaf(leaf)).catch(notifyWorkbenchFailure);
    }
  });
  plugin.addCommand({
    id: "locate-current-document",
    name: locateLabel,
    checkCallback: (checking) => Boolean(app.workspace.getActiveFile()) && (checking || locateCurrentDocument(app))
  });
  workspace.onLayoutReady(() => {
    void open().catch(notifyWorkbenchFailure);
    plugin.registerEvent(app.vault.on("rename", (file, oldPath) => recentReading.move(oldPath, file.path)));
    plugin.registerEvent(app.vault.on("delete", (file) => recentReading.move(file.path)));
    addLocateButton(plugin);
  });
}

function locateCurrentDocument(app: App): boolean {
  if (!app.workspace.getActiveFile()) return false;
  // shortcut: Obsidian does not expose the file explorer's reveal action in its public API.
  const commands = (app as App & { commands?: { executeCommandById(id: string): boolean } }).commands;
  if (commands?.executeCommandById("file-explorer:reveal-active-file")) return true;
  new Notice("Enable File explorer to locate the current document.");
  return false;
}

function addLocateButton(plugin: PdfContextualAnnotationPlugin): void {
  const { workspace } = plugin.app;
  const button = workspace.containerEl.ownerDocument.createElement("button");
  button.className = "clickable-icon pdf-agent-locate-document";
  button.type = "button";
  button.setAttribute("aria-label", locateLabel);
  setTooltip(button, locateLabel, { placement: "bottom" });
  setIcon(button, "folder-search");
  const update = () => {
    // shortcut: the left tab strip has no public action API.
    const tabs = workspace.containerEl.querySelector(".workspace-split.mod-left-split .workspace-tab-header-container-inner");
    if (tabs && button.parentElement !== tabs) tabs.append(button);
    button.disabled = !workspace.getActiveFile();
  };
  update();
  plugin.registerDomEvent(button, "click", () => { locateCurrentDocument(plugin.app); });
  plugin.registerEvent(workspace.on("layout-change", update));
  plugin.registerEvent(workspace.on("file-open", update));
  plugin.register(() => button.remove());
}

class RecentReadingView extends ItemView {
  constructor(leaf: WorkspaceLeaf, private readonly plugin: PdfContextualAnnotationPlugin) {
    super(leaf);
  }

  getViewType(): string { return viewType; }
  getDisplayText(): string { return "Recently read"; }
  getIcon(): string { return "history"; }

  async onOpen(): Promise<void> {
    const { app, recentReading } = this.plugin;
    this.contentEl.addClass("pdf-agent-recent-reading");
    const heading = this.contentEl.createEl("h2", { text: this.getDisplayText() });
    const list = this.contentEl.createEl("ul", { attr: { "aria-label": heading.textContent ?? this.getDisplayText() } });
    const empty = this.contentEl.createEl("p", { cls: "pdf-agent-recent-empty", text: "Documents you read in ReadCopilot appear here." });
    const refresh = () => {
      const keep = new Set<string>();
      let row = list.firstElementChild;
      for (const { path, page, paragraph } of recentReading.list()) {
        const file = app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) continue;
        keep.add(path);
        let current = list.querySelector<HTMLLIElement>(`[data-path="${CSS.escape(path)}"]`);
        if (!current) {
          current = list.createEl("li", { attr: { "data-path": path } });
          const button = current.createEl("button", { attr: { type: "button" } });
          button.createSpan({ text: file.basename });
          button.createSpan({ cls: "pdf-agent-recent-position" });
        }
        const button = current.querySelector("button")!;
        const position = page ? `Page ${page}` : paragraph ? `¶ ${paragraph}` : "";
        button.lastElementChild?.setText(position);
        button.title = position ? `${path} · ${position}` : path;
        if (row !== current) list.insertBefore(current, row);
        row = current.nextElementSibling;
      }
      for (const item of Array.from(list.children)) {
        if (!keep.has(item.getAttribute("data-path") ?? "")) item.remove();
      }
      empty.hidden = Boolean(keep.size);
    };
    refresh();
    this.register(recentReading.subscribe(refresh));
    this.registerDomEvent(list, "click", (event) => {
      const path = event.targetNode?.instanceOf(HTMLElement) ? event.targetNode.closest("button")?.parentElement?.dataset.path : undefined;
      if (!path) return;
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return;
      void this.plugin.activateWorkbench(file).catch(notifyWorkbenchFailure);
    });
  }

  async onClose(): Promise<void> {
    this.contentEl.empty();
  }
}
