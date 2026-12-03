import { afterEach, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type { PdfPageDescriptor } from "../../src/integration/pdf/pdf-surface-adapter";
import { ReadingDwell } from "../../src/storage/reading-dwell";
import { centerBand, ReadingHeatmap } from "../../src/views/reading-heatmap";

function element(top: number, height: number) {
  return {
    getBoundingClientRect: () => ({ top, height, bottom: top + height }),
    ownerDocument: { defaultView: globalThis },
    style: { setProperty: vi.fn() }
  } as unknown as HTMLElement;
}

const pages = [0, 180].map((top, index) => ({
  element: element(top, 160), page: index + 1
} as PdfPageDescriptor));

afterEach(() => vi.useRealTimers());

it("maps the viewport center and page gaps to the nearest page band", () => {
  expect(centerBand(pages, 161)).toEqual({ page: 1, band: 15 });
  expect(centerBand(pages, 179)).toEqual({ page: 2, band: 0 });
  expect(centerBand(pages, 260)).toEqual({ page: 2, band: 8 });
});

it("credits settled foreground intervals and repaints from persisted totals on reopen", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const saved = new Map<string, unknown>();
  const app = { loadLocalStorage: saved.get.bind(saved), saveLocalStorage: saved.set.bind(saved) } as unknown as App;
  const store = new ReadingDwell(app, "document");
  const track = element(0, 5);
  let active = true;
  const open = () => new ReadingHeatmap(element(180, 80), element(0, 340), track, pages,
    store, () => active, (error) => { throw error; });
  const heat = open();
  vi.advanceTimersByTime(250);
  heat.settle();
  vi.advanceTimersByTime(350 + 6300);
  active = false;
  heat.settle();
  vi.advanceTimersByTime(12000);
  expect(store.entries()).toEqual([[2, 4, 6300]]);
  active = true;
  const reopened = open();
  expect(track.style.setProperty).toHaveBeenLastCalledWith("--pdf-agent-heat", expect.stringContaining("linear-gradient"));
  vi.advanceTimersByTime(350 + 2000);
  reopened.stop();
  expect(store.entries()).toEqual([[2, 4, 8300]]);
});
