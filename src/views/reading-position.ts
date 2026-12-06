import { shortExcerpt, type ReadingPosition } from "../storage/reading-trail";

import type { RecentDocument } from "../storage/recent-reading";

const blocks = "p, h1, h2, h3, h4, h5, h6, li, pre, td, th, dt, dd";

export function visibleReadingPosition(reader: HTMLElement, surface: HTMLElement, flow: boolean): ReadingPosition | undefined {
  const viewport = reader.getBoundingClientRect();
  if (!viewport.height || !viewport.width) return;
  const area = (bounds: DOMRect) =>
    Math.max(0, Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top))
    * Math.max(0, Math.min(bounds.right, viewport.right) - Math.max(bounds.left, viewport.left));
  if (flow) {
    const textLayer = surface.querySelector<HTMLElement>(".pdf-agent-document-text");
    if (!textLayer || textLayer.querySelector(".pdf-agent-empty-document")) return;
    const paragraphs = Array.from(textLayer.querySelectorAll<HTMLElement>(blocks));
    for (const [index, paragraph] of paragraphs.entries()) {
      if (area(paragraph.getBoundingClientRect()) === 0) continue;
      const visible = visibleText([paragraph], viewport, area);
      if (visible) return flowPosition(textLayer, visible, index + 1);
    }
    const visible = visibleText([textLayer], viewport, area);
    return visible ? flowPosition(textLayer, visible) : undefined;
  }

  let page: HTMLElement | undefined;
  let greatest = 0;
  for (const element of Array.from(surface.querySelectorAll<HTMLElement>("[data-pdf-agent-page]"))) {
    const overlap = area(element.getBoundingClientRect());
    if (overlap > greatest) {
      page = element;
      greatest = overlap;
    }
  }
  if (!page) return;
  const runs = Array.from(page.querySelectorAll<HTMLElement>("[data-testid='pdf-agent-text-run']"))
    .filter((run) => area(run.getBoundingClientRect()) > 0);
  return { page: Number(page.dataset.pdfAgentPage), excerpt: visibleText(runs, viewport, area)?.excerpt };
}

interface VisibleText {
  readonly excerpt: string;
  readonly start: { readonly node: Node; readonly offset: number };
}

function flowPosition(textLayer: HTMLElement, visible: VisibleText, paragraph?: number): ReadingPosition {
  const before = textLayer.ownerDocument.createRange();
  before.selectNodeContents(textLayer);
  before.setEnd(visible.start.node, visible.start.offset);
  return { excerpt: visible.excerpt, paragraph, textOffset: before.toString().length };
}

function visibleText(elements: readonly HTMLElement[], viewport: DOMRect, area: (bounds: DOMRect) => number): VisibleText | undefined {
  const parts: string[] = [];
  let length = 0;
  let first: VisibleText["start"] | undefined;
  for (const element of elements) {
    const owner = element.ownerDocument;
    const range = owner.createRange();
    const walker = owner.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const read = (node: Node, text: string, start: number, end: number): void => {
      if (length >= 360 || start >= end) return;
      range.setStart(node, start);
      range.setEnd(node, end);
      const bounds = range.getBoundingClientRect();
      if (area(bounds) === 0) return;
      if (bounds.left >= viewport.left - 0.5 && bounds.right <= viewport.right + 0.5
        && bounds.top >= viewport.top - 0.5 && bounds.bottom <= viewport.bottom + 0.5) {
        const part = text.slice(start, Math.min(end, start + 360 - length));
        if (part.trim()) first ??= { node, offset: start };
        parts.push(part);
        length += part.length;
      } else if (end - start > 1) {
        const middle = Math.floor((start + end) / 2);
        read(node, text, start, middle);
        read(node, text, middle, end);
      }
    };
    for (let node = walker.nextNode(); node && length < 360; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      const previous = parts.length;
      if (text.trim()) read(node, text, 0, text.length);
      if (parts.length > previous) parts.push(" ");
    }
    if (length >= 360) break;
  }
  const excerpt = shortExcerpt(parts.join(""));
  return excerpt && first ? { excerpt, start: first } : undefined;
}

export function restoreReadingPosition(reader: HTMLElement, surface: HTMLElement, position: RecentDocument): void {
  const viewport = reader.getBoundingClientRect();
  const { page, textOffset, paragraph, fraction } = position;
  const textLayer = surface.querySelector<HTMLElement>(".pdf-agent-document-text");
  if (textLayer && textOffset !== undefined) {
    const owner = textLayer.ownerDocument;
    const walker = owner.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT);
    let offset = textOffset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (offset < length) {
        const range = owner.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const bounds = range.getBoundingClientRect();
        if (bounds.height) {
          reader.scrollTop += bounds.top - viewport.top;
          return;
        }
        break;
      }
      offset -= length;
    }
  }
  const element = page !== undefined
    ? surface.querySelector<HTMLElement>(`[data-pdf-agent-page="${page}"]`)
    : paragraph ? textLayer?.querySelectorAll<HTMLElement>(blocks)[paragraph - 1] : textLayer;
  const bounds = element?.getBoundingClientRect();
  if (!bounds) return;
  reader.scrollTop += bounds.top - viewport.top + (fraction === undefined || textLayer ? 0 : bounds.height * fraction - viewport.height / 2);
}
