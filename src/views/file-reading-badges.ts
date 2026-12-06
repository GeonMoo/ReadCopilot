import { TFile, type App, type TAbstractFile, type TFolder, type Vault, type View } from "obsidian";
import { createPdfHash } from "../domain/annotation";
import { isReadingDocument, readingDocumentKey } from "../integration/document/formats";
import { normalizeDocumentUrl, SHORTCUT_EXTENSION } from "../integration/document/remote-document";
import { PositionIndex, type PositionIndexSnapshot } from "../storage/position-index";
import { ReadingDwell } from "../storage/reading-dwell";
import type { VaultFileSystem } from "../storage/write-plan";
import { renderFileRisk, type FileRisk } from "./file-protection";

// shortcut: uses the core explorer's row markup until Obsidian exposes a decoration API.
const FILE_ROW = ".nav-files-container .nav-file-title[data-path]";
const EXPLORER_ROW = FILE_ROW + ", .nav-files-container .nav-folder-title[data-path]";
const BADGES = "pdf-agent-file-reading-badges";
const READ_BADGE = "pdf-agent-file-read";
const READ_STORAGE_KEY = "readcopilot-read-documents";

type ExplorerItem = { file: TAbstractFile };
type ExplorerView = View & {
  getSortedFolderItems?: (folder: TFolder) => ExplorerItem[];
  requestSort?: () => void;
};

export class FileReadingBadges {
  private readonly hashes = new WeakMap<TFile, Promise<readonly string[]>>();
  private readonly dwell = new Map<string, number>();
  private observer?: MutationObserver;
  private explorers: HTMLElement[] = [];
  private readonly restoreSort = new Map<ExplorerView, () => void>();
  private readPaths: ReadonlySet<string>;
  private indexRoot?: string;
  private index: PositionIndexSnapshot["byPdfHash"] = {};
  private stopped = false;
  private running = false;
  private pending = false;

  constructor(private readonly app: App, private readonly fs: VaultFileSystem,
    private readonly annotationsRoot: () => string, private readonly onError: (error: unknown) => void,
    private readonly fileRisk: (path: string) => FileRisk | undefined) {
    const stored: unknown = app.loadLocalStorage(READ_STORAGE_KEY);
    this.readPaths = new Set(Array.isArray(stored) ? stored.filter((path) => typeof path === "string" && path.length > 0) : []);
  }

  watch(): void {
    if (this.stopped) return;
    const views: ExplorerView[] = this.app.workspace.getLeavesOfType("file-explorer").map(({ view }) => view);
    for (const [view, restore] of this.restoreSort) {
      if (views.includes(view)) continue;
      restore();
      this.restoreSort.delete(view);
    }
    for (const view of views) this.watchSort(view);
    const explorers = views.map(({ containerEl }) => containerEl);
    if (!this.observer || this.explorers.length !== explorers.length || this.explorers.some((el, i) => explorers[i] !== el)) {
      this.observer?.disconnect();
      for (const el of this.explorers) if (!explorers.includes(el)) clearDecorations(el);
      this.explorers = explorers;
      this.observer = new MutationObserver((mutations) => {
        if (mutations.some(isExplorerTreeChange)) this.refresh();
      });
      for (const el of explorers) {
        this.observer.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-path", "class"] });
      }
    }
    this.refresh();
  }

  stop(): void {
    this.stopped = true;
    this.observer?.disconnect();
    for (const [view, restore] of this.restoreSort) {
      restore();
      view.requestSort?.();
    }
    this.restoreSort.clear();
    for (const el of this.explorers) clearDecorations(el);
    this.explorers = [];
  }

  isRead(path: string): boolean {
    return this.readPaths.has(path);
  }

  setRead(path: string, read: boolean): void {
    if (this.isRead(path) === read) return;
    const paths = new Set(this.readPaths);
    if (read) paths.add(path);
    else paths.delete(path);
    this.saveReadPaths(paths);
  }

  moveReadPaths(from: string, to?: string): void {
    const paths = new Set(this.readPaths);
    let changed = false;
    for (const path of this.readPaths) {
      if (path !== from && !path.startsWith(from + "/")) continue;
      paths.delete(path);
      if (to !== undefined) paths.add(to + path.slice(from.length));
      changed = true;
    }
    if (changed) this.saveReadPaths(paths);
  }

  private saveReadPaths(paths: ReadonlySet<string>): void {
    try {
      this.app.saveLocalStorage(READ_STORAGE_KEY, [...paths]);
    } catch (error) {
      this.onError(error);
      return;
    }
    this.readPaths = paths;
    for (const view of this.restoreSort.keys()) view.requestSort?.();
    this.refresh();
  }

  private watchSort(view: ExplorerView): void {
    // shortcut: uses the core explorer's sort hook until Obsidian exposes a public sort API.
    const original = view.getSortedFolderItems;
    if (this.restoreSort.has(view) || typeof original !== "function" || typeof view.requestSort !== "function") return;
    const hadOwnSort = Object.hasOwn(view, "getSortedFolderItems");
    let active = true;
    const sorted = (folder: TFolder) => {
      const items = original.call(view, folder);
      if (!active || !this.readPaths.size) return items;
      const earlier: ExplorerItem[] = [];
      const read: ExplorerItem[] = [];
      for (const item of items) {
        const file = item.file;
        (file instanceof TFile && this.isRead(file.path) ? read : earlier).push(item);
      }
      return read.length ? earlier.concat(read) : items;
    };
    view.getSortedFolderItems = sorted;
    this.restoreSort.set(view, () => {
      active = false;
      if (view.getSortedFolderItems !== sorted) return;
      if (hadOwnSort) view.getSortedFolderItems = original;
      else delete view.getSortedFolderItems;
    });
    if (this.readPaths.size) view.requestSort();
  }

  documentChanged(file: TFile): void {
    if (isReadingDocument(file.extension)) {
      this.hashes.delete(file);
      this.refresh();
    }
  }

  annotationsChanged(): void {
    this.indexRoot = undefined;
    this.refresh();
  }

  dwellChanged(hash: string): void {
    this.dwell.delete(hash);
    this.refresh();
  }

  refresh(): void {
    if (this.stopped || !this.explorers.length) return;
    this.pending = true;
    if (!this.running) void this.render();
  }

  private async render(): Promise<void> {
    this.running = true;
    try {
      while (this.pending && !this.stopped) {
        this.pending = false;
        for (const explorer of this.explorers) {
          explorer.querySelectorAll<HTMLElement>(EXPLORER_ROW).forEach((row) => {
            const path = row.dataset.path;
            renderFileRisk(row, path ? this.fileRisk(path) : undefined);
            const readBadge = row.querySelector<HTMLElement>(`:scope > .${READ_BADGE}`);
            if (path && this.isRead(path) && row.matches(".nav-file-title")) {
              if (!readBadge) row.createSpan({ cls: READ_BADGE, text: "read" });
            } else {
              readBadge?.remove();
            }
          });
        }
        const root = this.annotationsRoot();
        if (root !== this.indexRoot) {
          this.indexRoot = root;
          this.index = await new PositionIndex(this.fs, root).load().then(({ byPdfHash }) => byPdfHash).catch((error: unknown) => {
            this.onError(error);
            return {};
          });
        }
        for (const explorer of this.explorers) {
          const rows = Array.from(explorer.querySelectorAll<HTMLElement>(FILE_ROW)).filter((row) => row.getClientRects().length);
          for (const row of rows) {
            if (this.stopped || !this.explorers.includes(explorer)) break;
            const path = row.dataset.path;
            if (!path) continue;
            const file = this.app.vault.getAbstractFileByPath(path);
            if (!(file instanceof TFile) || !isReadingDocument(file.extension)) {
              clearBadges(row);
              continue;
            }
            const hashes = await this.documentHashes(file);
            if (this.stopped || !this.explorers.includes(explorer) || !explorer.contains(row) || row.dataset.path !== path) continue;
            const annotations = hashes.reduce((sum, key) => sum + (this.index[key]?.length ?? 0), 0);
            const milliseconds = hashes.reduce((sum, key) => sum + this.readDwell(key), 0);
            renderBadges(row, annotations, milliseconds);
          }
        }
      }
    } catch (error) {
      this.onError(error);
    } finally {
      this.running = false;
    }
  }

  private documentHashes(file: TFile): Promise<readonly string[]> {
    let hashes = this.hashes.get(file);
    if (!hashes) {
      hashes = readFileReadingKeys(this.app.vault, file).catch(() => []);
      this.hashes.set(file, hashes);
    }
    return hashes;
  }

  private readDwell(key: string): number {
    let ms = this.dwell.get(key);
    if (ms === undefined) {
      ms = new ReadingDwell(this.app, key).entries().reduce((sum, [, , elapsed]) => sum + elapsed, 0);
      this.dwell.set(key, ms);
    }
    return ms;
  }
}

export async function readFileReadingKeys(vault: Pick<Vault, "cachedRead" | "readBinary">, file: TFile): Promise<readonly string[]> {
  const extension = file.extension.toLowerCase();
  if (extension === SHORTCUT_EXTENSION) {
    const digest = await createPdfHash(normalizeDocumentUrl(await vault.cachedRead(file)));
    return [readingDocumentKey("pdf", digest, true), readingDocumentKey("html", digest, true)];
  }
  return [readingDocumentKey(extension, await createPdfHash(await vault.readBinary(file)), false)];
}

function fileReadingIndicators(annotations: number, milliseconds: number) {
  if (!annotations && !milliseconds) return [];
  const minutes = Math.floor(milliseconds / 60000);
  const subMinute = milliseconds > 0 && !minutes;
  return [
    { kind: "annotations", text: String(annotations), label: `${annotations} ${annotations === 1 ? "annotation" : "annotations"}`,
      weight: badgeWeight(annotations, 6) },
    { kind: "minutes", text: subMinute ? "<1" : String(minutes), label: subMinute ? "Less than 1 minute read" : `${minutes} ${minutes === 1 ? "minute" : "minutes"} read`,
      weight: badgeWeight(subMinute ? 0.5 : minutes, 12) }
  ];
}

function badgeWeight(value: number, scale: number): string {
  return `${Math.round(18 + 66 * (value / (value + scale)))}%`;
}

function renderBadges(row: HTMLElement, annotations: number, milliseconds: number): void {
  const indicators = fileReadingIndicators(annotations, milliseconds);
  const existing = row.querySelector<HTMLElement>(`:scope > .${BADGES}`);
  if (!indicators.length) {
    existing?.remove();
    return;
  }
  const display = indicators.map(({ text }) => text).join(":");
  if (existing?.dataset.display === display) return;
  const badges = existing ?? row.createSpan(BADGES);
  badges.dataset.display = display;
  badges.replaceChildren();
  for (const { kind, text, label, weight } of indicators) {
    const badge = badges.createSpan({ cls: "pdf-agent-file-reading-badge", text,
      attr: { "data-kind": kind, role: "img", "aria-label": label, "data-tooltip-position": "top" } });
    badge.style.setProperty("--pdf-agent-badge-weight", weight);
  }
}

function clearBadges(container: HTMLElement): void {
  container.querySelectorAll(`.${BADGES}`).forEach((badge) => badge.remove());
}

function clearDecorations(container: HTMLElement): void {
  container.querySelectorAll(`.${BADGES}, .pdf-agent-file-risk, .${READ_BADGE}`).forEach((badge) => badge.remove());
}

function isExplorerTreeChange(record: MutationRecord): boolean {
  if (record.type === "attributes") {
    return record.attributeName === "data-path" || record.target.instanceOf(Element) && record.target.matches(".nav-folder");
  }
  return Array.from(record.addedNodes).concat(Array.from(record.removedNodes)).some((node) => node.instanceOf(Element)
    && (node.matches(".nav-file, .nav-file-title, .nav-folder, .nav-folder-title, .nav-files-container") || node.querySelector(EXPLORER_ROW)));
}
