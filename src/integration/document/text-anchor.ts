import type { DocumentTextAnchor } from "../../domain/annotation";

export function anchorDocumentRange(range: Range, textLayer: HTMLElement): DocumentTextAnchor | undefined {
  if (!textLayer.contains(range.commonAncestorContainer)) return;
  const quote = range.toString();
  if (!quote.trim()) return;
  const before = textLayer.ownerDocument.createRange();
  before.selectNodeContents(textLayer);
  before.setEnd(range.startContainer, range.startOffset);
  return { start: before.toString().length, quote };
}

export function locateDocumentQuote(text: string, { start, quote }: DocumentTextAnchor): number {
  if (!quote) return -1;
  if (text.startsWith(quote, start)) return start;
  const first = text.indexOf(quote);
  return first >= 0 && text.indexOf(quote, first + 1) === -1 ? first : -1;
}

export function* documentQuoteRanges(textLayer: HTMLElement, anchor: DocumentTextAnchor): Iterable<Range> {
  const start = locateDocumentQuote(textLayer.textContent ?? "", anchor);
  if (start < 0) return;
  const end = start + anchor.quote.length;
  const owner = textLayer.ownerDocument;
  const walker = owner.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = walker.nextNode(); node && offset < end; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    const next = offset + length;
    if (next > start && length && node.textContent?.trim()) {
      const range = owner.createRange();
      range.setStart(node, Math.max(start - offset, 0));
      range.setEnd(node, Math.min(end - offset, length));
      if (range.toString().trim()) yield range;
    }
    offset = next;
  }
}
