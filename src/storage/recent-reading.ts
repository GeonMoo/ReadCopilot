import type { App } from "obsidian";
import type { TrailEvent } from "./reading-trail";

const key = "readcopilot-recent-reading";
const limit = 12;

export interface RecentDocument {
  readonly path: string;
  readonly page?: number;
  readonly fraction?: number;
  readonly textOffset?: number;
  readonly paragraph?: number;
}

export class RecentReading {
  private entries: readonly RecentDocument[];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly app: Pick<App, "loadLocalStorage" | "saveLocalStorage">, trail: readonly TrailEvent[]) {
    const stored: unknown = app.loadLocalStorage(key);
    if (Array.isArray(stored)) {
      this.entries = stored.filter(isRecentDocument).slice(0, limit);
      return;
    }
    const older = new Map<string, RecentDocument>();
    for (const { kind, source } of [...trail].reverse()) {
      const { document: path, page, textOffset, paragraph } = source;
      if (kind === "visit" && !older.has(path)) older.set(path, { path, page, textOffset, paragraph });
    }
    this.entries = [...older.values()].slice(0, limit);
  }

  list(): readonly RecentDocument[] {
    return this.entries;
  }

  subscribe(refresh: () => void): () => void {
    this.listeners.add(refresh);
    return () => this.listeners.delete(refresh);
  }

  record(entry: RecentDocument): void {
    const [first] = this.entries;
    if (first?.path === entry.path && first.page === entry.page && first.fraction === entry.fraction
        && first.textOffset === entry.textOffset && first.paragraph === entry.paragraph) return;
    this.save([entry, ...this.entries.filter(({ path }) => path !== entry.path)].slice(0, limit));
  }

  move(from: string, to?: string): void {
    if (!this.entries.some(({ path }) => path === from || path.startsWith(from + "/"))) return;
    const updated = new Map<string, RecentDocument>();
    for (const entry of this.entries) {
      const match = entry.path === from || entry.path.startsWith(from + "/");
      if (match && to === undefined) continue;
      const path = match ? to + entry.path.slice(from.length) : entry.path;
      if (!updated.has(path)) updated.set(path, { ...entry, path });
    }
    this.save([...updated.values()]);
  }

  private save(entries: readonly RecentDocument[]): void {
    this.app.saveLocalStorage(key, entries);
    this.entries = entries;
    for (const refresh of this.listeners) refresh();
  }
}

function isRecentDocument(value: unknown): value is RecentDocument {
  if (typeof value !== "object" || value === null) return false;
  const { path, page, fraction, textOffset, paragraph } = value as Partial<RecentDocument>;
  return typeof path === "string" && path.length > 0
    && [page, textOffset, paragraph].every((part) => part === undefined || (Number.isSafeInteger(part) && part >= 0))
    && (fraction === undefined || (typeof fraction === "number" && fraction >= 0 && fraction <= 1));
}
