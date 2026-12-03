import { describe, expect, it } from "vitest";
import { ReadingActivity } from "../../src/storage/reading-activity";
import { calendar, dashboardBoard, type DashboardDocument } from "../../src/views/reading-dashboard";

describe("reading activity", () => {
  it("keeps old dates unknown, splits foreground time at midnight, and records a successful result once", () => {
    const storage = new Map<string, unknown>();
    const activity = new ReadingActivity({
      loadLocalStorage: (key) => storage.get(key),
      saveLocalStorage: (key, value) => { storage.set(key, value); }
    }, (error) => { throw error; });

    const afterMidnight = new Date(2026, 11, 3, 0, 0, 2);
    activity.read(5000, afterMidnight);
    activity.aiCompleted(afterMidnight);
    const snapshot = activity.snapshot(afterMidnight);
    expect(snapshot).toEqual({
      since: "2026-12-02",
      days: {
        "2026-12-02": { readingMs: 3000, ai: 0 },
        "2026-12-03": { readingMs: 2000, ai: 1 }
      }
    });
    const days = calendar(snapshot, { "2026-12-01": 1 }, new Date(2026, 11, 4));
    expect(days.slice(-4)).toEqual([
      { date: "2026-12-01", readingMs: undefined, ai: undefined, nodes: 1 },
      { date: "2026-12-02", readingMs: 3000, ai: 0, nodes: 0 },
      { date: "2026-12-03", readingMs: 2000, ai: 1, nodes: 0 },
      { date: "2026-12-04", readingMs: 0, ai: 0, nodes: 0 }
    ]);
    expect(days[0].date).toBe("2026-09-14");
  });

  it("keeps the two rankings independent and counts only local PDFs with no evidence as pending", () => {
    const docs: DashboardDocument[] = [
      { path: "研究/标注 (A).pdf", title: "标注 (A)", folder: "研究", notes: 5, milliseconds: 0, visited: false },
      { path: "研究/长读.pdf", title: "长读", folder: "研究", notes: 1, milliseconds: 125000, visited: false },
      { path: "研究/刚打开.pdf", title: "刚打开", folder: "研究", notes: 0, milliseconds: 0, visited: true },
      { path: "研究/待读, P+1.pdf", title: "待读", folder: "研究", notes: 0, milliseconds: 0, visited: false },
      { path: "网上.readlink", title: "网上", notes: 0, milliseconds: 60000, visited: false }
    ];
    const board = dashboardBoard(docs, []);
    const [, notes, time, unread] = board.split("## ").slice(1);
    expect(board).toContain("kanban-plugin: board");
    expect(notes.indexOf("[标注 (A)]")).toBeLessThan(notes.indexOf("[长读]"));
    expect(time.indexOf("[长读]")).toBeLessThan(time.indexOf("[网上]"));
    expect(unread).toContain("**研究** · 1 / 4 待阅<br>[待读]");
    expect(unread).toContain("/%E5%BE%85%E8%AF%BB,%20P+1.pdf");
    expect(unread).not.toContain("刚打开");
    expect(unread).not.toContain("网上");
  });
});
