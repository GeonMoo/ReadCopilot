import { describe, expect, it } from "vitest";
import type { App } from "obsidian";
import { DWELL_BANDS, ReadingDwell } from "../../src/storage/reading-dwell";

function appWithStorage(initial?: unknown): { app: App; saved: Map<string, unknown> } {
  const saved = new Map<string, unknown>();
  if (initial !== undefined) saved.set("pdf-read-copilot:reading-dwell:books/example.pdf", initial);
  return {
    app: {
      loadLocalStorage: (key: string) => saved.get(key) ?? null,
      saveLocalStorage: (key: string, value: unknown) => { saved.set(key, structuredClone(value)); }
    } as unknown as App,
    saved
  };
}

describe("reading dwell", () => {
  it("accumulates per document, page, and band across reopened and concurrent views", () => {
    const { app } = appWithStorage();
    const first = new ReadingDwell(app, "books/example.pdf");
    const second = new ReadingDwell(app, "books/example.pdf");

    first.add(2, 3, 800);
    second.add(2, 3, 200);
    second.add(2, 4, 500);

    expect(new ReadingDwell(app, "books/example.pdf").entries()).toEqual([
      [2, 3, 1000],
      [2, 4, 500]
    ]);
    expect(new ReadingDwell(app, "books/other.pdf").entries()).toEqual([]);
  });

  it("rejects invalid input and ignores malformed stored data", () => {
    const { app } = appWithStorage({ version: 1, totals: [[1, DWELL_BANDS, 100]] });
    const dwell = new ReadingDwell(app, "books/example.pdf");

    expect(dwell.entries()).toEqual([]);
    expect(() => dwell.add(0, 0, 100)).toThrow(RangeError);
    expect(() => dwell.add(1, DWELL_BANDS, 100)).toThrow(RangeError);
    expect(() => dwell.add(1, 0, Number.NaN)).toThrow(RangeError);
  });
});
