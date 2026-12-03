import type { PdfPageDescriptor } from "../integration/pdf/pdf-surface-adapter";
import { DWELL_BANDS, ReadingDwell } from "../storage/reading-dwell";

// Page coordinates stay stable as the reader zooms or changes the sidebar width.
export function centerBand(pages: readonly PdfPageDescriptor[], center: number) {
  let low = 0;
  let high = pages.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (pages[mid].element.getBoundingClientRect().bottom < center) low = mid + 1;
    else high = mid;
  }
  let page = pages[Math.min(low, pages.length - 1)];
  if (!page) return;
  let rect = page.element.getBoundingClientRect();
  if (low > 0 && center < rect.top) {
    const previous = pages[low - 1];
    const previousRect = previous.element.getBoundingClientRect();
    if (center - previousRect.bottom <= rect.top - center) {
      page = previous;
      rect = previousRect;
    }
  }
  if (!rect.height) return;
  const fraction = Math.max(0, (center - rect.top) / rect.height);
  return { page: page.page, band: Math.min(DWELL_BANDS - 1, Math.floor(fraction * DWELL_BANDS)) };
}

export class ReadingHeatmap {
  private current?: { page: number; band: number; since: number };
  private timer?: number;
  private failed = false;
  private readonly win: Window;

  constructor(private readonly reader: HTMLElement, private readonly surface: HTMLElement,
    private readonly track: HTMLElement, private readonly pages: readonly PdfPageDescriptor[],
    private readonly dwell: ReadingDwell, private readonly active: () => boolean,
    private readonly onError: (error: unknown) => void) {
    this.win = reader.ownerDocument.defaultView!;
    try {
      this.paint();
    } catch (error) {
      this.failed = true;
      this.onError(error);
    }
    this.settle();
  }

  stop(): void {
    this.win.clearTimeout(this.timer);
    this.timer = undefined;
    this.credit();
  }

  settle(): void {
    this.stop();
    if (!this.failed && this.active()) this.timer = this.win.setTimeout(() => this.sample(), 350);
  }

  private sample(): void {
    this.credit();
    if (this.failed || !this.active()) return;
    const viewport = this.reader.getBoundingClientRect();
    const content = this.surface.getBoundingClientRect();
    const top = Math.max(viewport.top, content.top);
    const bottom = Math.min(viewport.bottom, content.bottom);
    const position = bottom > top && centerBand(this.pages, (top + bottom) / 2);
    if (position) this.current = { ...position, since: this.win.performance.now() };
    this.timer = this.win.setTimeout(() => this.sample(), 5000);
  }

  private credit(): void {
    const last = this.current;
    this.current = undefined;
    if (!last) return;
    const ms = Math.round(this.win.performance.now() - last.since);
    // A suspended window can resume hours after its timer was due.
    if (ms <= 0 || ms > 10000) return;
    try {
      this.dwell.add(last.page, last.band, ms);
      this.paint();
    } catch (error) {
      this.failed = true;
      this.onError(error);
    }
  }

  private paint(): void {
    const surface = this.surface.getBoundingClientRect();
    if (!surface.height) return;
    const entries = Array.from(this.dwell.entries()).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const stops: string[] = [];
    let previousPage = 0;
    let rect: DOMRect | undefined;
    for (const [page, band, ms] of entries) {
      if (previousPage !== page) {
        rect = this.pages[page - 1]?.element.getBoundingClientRect();
        previousPage = page;
      }
      if (!rect?.height) continue;
      const step = rect.height / DWELL_BANDS;
      const start = (rect.top - surface.top + step * band) * 100 / surface.height;
      const end = start + step * 100 / surface.height;
      const tint = Math.round(88 * ms / (ms + 30000));
      const color = `color-mix(in srgb, var(--pdf-agent-heat-ink) ${tint}%, transparent)`;
      stops.push(`transparent ${start}%, ${color} ${start}% ${end}%, transparent ${end}%`);
    }
    this.track.style.setProperty("--pdf-agent-heat", stops.length ? `linear-gradient(to right, ${stops.join(", ")})` : "none");
  }
}
