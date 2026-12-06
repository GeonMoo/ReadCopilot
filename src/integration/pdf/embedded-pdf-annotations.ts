import { normalizeTextMark, type TextMark } from "../../domain/annotation";
import type { PdfTextSelection } from "./pdf-surface-adapter";

export interface PdfJsAnnotation {
  readonly id?: string;
  readonly titleObj?: { readonly str: string };
  readonly subtype?: string;
  readonly rect?: readonly number[];
  readonly quadPoints?: ArrayLike<number> | readonly (readonly { x: number; y: number }[])[] | null;
  readonly color?: ArrayLike<number> | null;
}

export interface EmbeddedPdfAnnotation {
  readonly id: string;
  readonly selection: PdfTextSelection;
  readonly mark: TextMark;
}

export function readEmbeddedMarks(
  annotations: readonly PdfJsAnnotation[],
  page: number,
  textLayer: HTMLElement,
  viewport: { readonly width: number; readonly height: number; readonly transform?: readonly number[] }
): EmbeddedPdfAnnotation[] {
  const marks = annotations.filter(({ subtype, id }) => id && (subtype === "Highlight" || subtype === "Underline"));
  const matrix = viewport.transform;
  const textNode = textLayer.ownerDocument.defaultView?.Text;
  if (!marks.length || !matrix || !textNode) return [];
  const [a, b, c, d, e, f] = matrix;
  const vertical = Math.abs(b) > Math.abs(a);
  const bounds = textLayer.parentElement?.getBoundingClientRect();
  if (!bounds) return [];
  const scaleX = bounds.width / viewport.width;
  const scaleY = bounds.height / viewport.height;
  if (!scaleX || !scaleY) return [];
  const toViewport = (rect: DOMRect) => ({
    left: (rect.left - bounds.left) / scaleX,
    top: (rect.top - bounds.top) / scaleY,
    right: (rect.right - bounds.left) / scaleX,
    bottom: (rect.bottom - bounds.top) / scaleY
  });
  const runs = Array.from(textLayer.querySelectorAll("[data-testid='pdf-agent-text-run']"))
    .flatMap((span) => span.firstChild instanceof textNode && span.firstChild.length
      ? [{ node: span.firstChild, rect: toViewport(span.getBoundingClientRect()) }] : []);
  const range = textLayer.ownerDocument.createRange();

  return marks.flatMap((annotation) => {
    const lines = annotationBoxes(annotation).flatMap((points) => {
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < points.length; i += 2) {
        const x = points[i];
        const y = points[i + 1];
        xs.push(a * x + c * y + e);
        ys.push(b * x + d * y + f);
      }
      const left = Math.max(0, Math.min(...xs));
      const right = Math.min(viewport.width, Math.max(...xs));
      const top = Math.max(0, Math.min(...ys));
      const bottom = Math.min(viewport.height, Math.max(...ys));
      if (!(right > left && bottom > top)) return [];
      const text = runs.filter(({ rect }) => intersects(rect, { left, right, top, bottom }))
        .map(({ node }) => {
          let start = 0;
          const characters = Array.from(node.data, (character) => {
            const end = start + character.length;
            range.setStart(node, start);
            range.setEnd(node, end);
            start = end;
            const glyph = toViewport(range.getBoundingClientRect());
            const center = vertical ? (glyph.top + glyph.bottom) / 2 : (glyph.left + glyph.right) / 2;
            const overlap = vertical
              ? Math.min(glyph.right, right) - Math.max(glyph.left, left)
              : Math.min(glyph.bottom, bottom) - Math.max(glyph.top, top);
            const thickness = vertical ? Math.min(glyph.right - glyph.left, right - left) : Math.min(glyph.bottom - glyph.top, bottom - top);
            return { character, selected: center >= (vertical ? top : left) && center <= (vertical ? bottom : right) && overlap > thickness / 2 };
          });
          let offset = 0;
          return (node.data.match(/\p{L}+|\s+|[^\p{L}\s]+/gu) ?? []).map((token) => {
            const length = Array.from(token).length;
            const selected = characters.slice(offset, offset + length).filter((glyph) => glyph.selected);
            offset += length;
            // A selection near a whole word can miss one edge glyph because the text layer uses substitute font metrics.
            if (/^\p{L}{3,}$/u.test(token) && selected.length === length - 1) return token;
            return selected.map(({ character }) => character).join("");
          }).join("").trim();
        }).filter(Boolean).join(" ");
      return [{ text, rect: { left, top, width: right - left, height: bottom - top } }];
    });
    // shortcut: Scanned text markup needs an OCR text layer before it can supply an excerpt.
    const selectedText = lines.map(({ text }) => text).filter(Boolean).join(" ").replace(/\s+/g, " ");
    if (!selectedText) return [];
    const rgb = Array.from(annotation.color ?? []);
    const color = rgb.length === 3 ? `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}` : undefined;
    return [{
      id: annotation.id!,
      selection: { type: "text", page, selectedText, rects: lines.map(({ rect }) => rect) },
      mark: normalizeTextMark({ style: annotation.subtype === "Highlight" ? "highlight" : "underline", color })
    }];
  });
}

function annotationBoxes({ quadPoints, rect }: PdfJsAnnotation): number[][] {
  const quads = Array.from<number | readonly { x: number; y: number }[]>(quadPoints ?? []);
  if (quads.length && quads.length % 8 === 0 && quads.every((point) => typeof point === "number")) {
    return Array.from({ length: quads.length / 8 }, (_, index) => quads.slice(index * 8, index * 8 + 8));
  }
  const pointGroups = quads.flatMap((quad) => typeof quad !== "number" && quad.length === 4 ? [quad.flatMap(({ x, y }) => [x, y])] : []);
  if (pointGroups.length) return pointGroups;
  return rect?.length === 4 ? [[rect[0], rect[1], rect[2], rect[3]]] : [];
}

function intersects(a: { left: number; right: number; top: number; bottom: number }, b: typeof a): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
