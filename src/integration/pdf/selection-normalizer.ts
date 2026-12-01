import { normalizeViewportRect, type ViewportTransform } from "../../domain/coordinates";
import { createImageFingerprint } from "../../domain/annotation";
import type { NormalizedPdfCapture, PdfCaptureSelection } from "./pdf-surface-adapter";

export interface SelectionNormalizerOptions {
  readonly pdfPath: string;
  readonly pdfHash: string;
  readonly transformForPage: (page: number) => ViewportTransform;
  readonly capturePng: (selection: PdfCaptureSelection) => Promise<Uint8Array>;
}

export async function normalizePdfSelection(selection: PdfCaptureSelection, options: SelectionNormalizerOptions): Promise<NormalizedPdfCapture> {
  const transform = options.transformForPage(selection.page);
  const imagePng = await options.capturePng(selection);
  if (selection.type === "text") {
    return {
      pdfPath: options.pdfPath,
      pdfHash: options.pdfHash,
      page: selection.page,
      type: "text",
      selectedText: selection.selectedText,
      ...(selection.textAnchor ? { textAnchor: selection.textAnchor } : {}),
      rects: selection.rects.map((rect) => normalizeViewportRect(rect, transform)),
      imagePng
    };
  }

  const imageFingerprintSeed = imagePng.length > 0
    ? imagePng
    : new TextEncoder().encode(await createImageFingerprint(JSON.stringify(selection.rect)));
  return {
    pdfPath: options.pdfPath,
    pdfHash: options.pdfHash,
    page: selection.page,
    type: "region",
    rects: [normalizeViewportRect(selection.rect, transform)],
    imagePng,
    imageFingerprintSeed
  };
}
