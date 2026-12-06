import { expect, it, vi } from "vitest";
import { RecentReading } from "../../src/storage/recent-reading";
import { restoreReadingPosition } from "../../src/views/reading-position";

it("migrates visits, persists one location per document, and follows folder renames", () => {
  let saved: unknown = null;
  const app = {
    loadLocalStorage: () => saved,
    saveLocalStorage: vi.fn((_key: string, entries: unknown) => { saved = JSON.parse(JSON.stringify(entries)); })
  };
  const reading = new RecentReading(app, [
    { id: "1", kind: "visit", source: { document: "Paper/A.pdf", page: 2 } },
    { id: "2", kind: "visit", source: { document: "B.pdf", page: 1 } },
    { id: "3", kind: "visit", source: { document: "Paper/A.pdf", page: 4 } },
    { id: "4", kind: "question", source: { document: "B.pdf", page: 7 }, question: "Why?" }
  ]);
  expect(reading.list()).toEqual([{ path: "Paper/A.pdf", page: 4 }, { path: "B.pdf", page: 1 }]);

  const stop = reading.subscribe(vi.fn());
  reading.record({ path: "B.pdf", page: 8, fraction: 0.25 });
  reading.record({ path: "B.pdf", page: 8, fraction: 0.25 });
  expect(app.saveLocalStorage).toHaveBeenCalledOnce();
  stop();
  reading.move("Paper", "Archive");
  const reopened = new RecentReading(app, []);
  expect(reopened.list()).toEqual([{ path: "B.pdf", page: 8, fraction: 0.25 }, { path: "Archive/A.pdf", page: 4 }]);
  reopened.move("Archive");
  expect(new RecentReading(app, []).list()).toEqual([{ path: "B.pdf", page: 8, fraction: 0.25 }]);
});

it("restores a PDF position relative to its page at the current zoom", () => {
  const reader = { scrollTop: 50, getBoundingClientRect: () => ({ top: 100, height: 500 }) };
  const surface = { querySelector: vi.fn((selector) => selector === '[data-pdf-agent-page="8"]'
    ? { getBoundingClientRect: () => ({ top: 3000, height: 800 }) } : null) };
  restoreReadingPosition(reader as unknown as HTMLElement, surface as unknown as HTMLElement,
    { path: "B.pdf", page: 8, fraction: 0.25 });
  expect(reader.scrollTop).toBe(2900);
});
