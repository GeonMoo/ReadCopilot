import type { App } from "obsidian";

const key = "pdf-read-copilot:reading-activity";

export interface ActivityDay {
  readingMs: number;
  ai: number;
}

export interface ActivitySnapshot {
  since: string;
  days: Record<string, ActivityDay>;
}

export function localDay(date: Date): string {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0")).join("-");
}

export class ReadingActivity {
  constructor(private readonly app: Pick<App, "loadLocalStorage" | "saveLocalStorage">,
    private readonly onError: (error: unknown) => void) {}

  start(): void {
    try { this.snapshot(); } catch (error) { this.onError(error); }
  }

  snapshot(now = new Date()): ActivitySnapshot {
    const saved: unknown = this.app.loadLocalStorage(key);
    if (saved == null) {
      const initial = { since: localDay(now), days: {} };
      this.app.saveLocalStorage(key, initial);
      return initial;
    }
    const { since, days } = saved as Partial<ActivitySnapshot>;
    if (typeof since !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(since) || !days || typeof days !== "object" ||
        Array.isArray(days) || Object.values(days).some((day) => !day || !Number.isFinite(day.readingMs) ||
          day.readingMs < 0 || !Number.isSafeInteger(day.ai) || day.ai < 0)) {
      throw new Error("Invalid reading activity history.");
    }
    return { since, days: Object.fromEntries(Object.entries(days).map(([date, day]) => [date, { ...day }])) };
  }

  read(milliseconds: number, end = new Date()): void {
    if (!(milliseconds > 0 && milliseconds <= 10000)) return;
    const start = new Date(end.getTime() - milliseconds);
    const midnight = new Date(end.getFullYear(), end.getMonth(), end.getDate()).getTime();
    const beforeMidnight = Math.max(0, midnight - start.getTime());
    this.update(start, (days) => {
      if (beforeMidnight > 0) this.day(days, start).readingMs += beforeMidnight;
      if (beforeMidnight < milliseconds) this.day(days, end).readingMs += milliseconds - beforeMidnight;
    });
  }

  aiCompleted(now = new Date()): void {
    this.update(now, (days) => { this.day(days, now).ai++; });
  }

  private day(days: ActivitySnapshot["days"], date: Date): ActivityDay {
    return days[localDay(date)] ??= { readingMs: 0, ai: 0 };
  }

  private update(date: Date, change: (days: ActivitySnapshot["days"]) => void): void {
    try {
      const entry = this.snapshot(date);
      change(entry.days);
      this.app.saveLocalStorage(key, entry);
    } catch (error) {
      this.onError(error);
    }
  }
}
