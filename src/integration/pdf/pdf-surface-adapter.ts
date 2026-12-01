import type { NormalizedRect, ViewportRect, ViewportTransform } from "../../domain/coordinates";
import type { DocumentTextAnchor } from "../../domain/annotation";

export const PDF_WORKBENCH_VIEW_TYPE = "pdf-contextual-annotation-agent-workbench";

export interface PdfDocumentSource {
  readonly path: string;
  readonly hash: string;
  readonly bytes: ArrayBuffer;
}

export interface PdfPageDescriptor {
  readonly page: number;
  readonly label: string;
  readonly transform: ViewportTransform;
  readonly element: HTMLElement;
  readonly textLayer: HTMLElement;
  readonly overlayLayer: HTMLElement;
}

export interface PdfTextSelection {
  readonly type: "text";
  readonly page: number;
  readonly selectedText: string;
  readonly rects: readonly ViewportRect[];
  readonly textAnchor?: DocumentTextAnchor;
}

export interface PdfRegionSelection {
  readonly type: "region";
  readonly page: number;
  readonly rect: ViewportRect;
  readonly imagePng: Uint8Array;
}

export type PdfCaptureSelection = PdfTextSelection | PdfRegionSelection;

export interface NormalizedPdfCapture {
  readonly pdfPath: string;
  readonly pdfHash: string;
  readonly page: number;
  readonly type: "text" | "region";
  readonly rects: readonly NormalizedRect[];
  readonly selectedText?: string;
  readonly textAnchor?: DocumentTextAnchor;
  readonly imagePng: Uint8Array;
  readonly imageFingerprintSeed?: Uint8Array;
}

export interface PdfSurfaceAdapter {
  readonly kind: "owned" | "native" | "document";
  readonly nativeEnabled: boolean;
  getCurrentSource?(): PdfDocumentSource | null;
  setVisiblePages?(pages: ReadonlySet<number>): Promise<void>;
  mountVaultFile?(container: HTMLElement, path: string, readBinary: () => Promise<ArrayBuffer>): Promise<readonly PdfPageDescriptor[]>;
  mount(container: HTMLElement, source: PdfDocumentSource): Promise<readonly PdfPageDescriptor[]>;
  getPageTransform(page: number): ViewportTransform;
  getPageDescriptor(page: number): PdfPageDescriptor;
  normalizeSelection(selection: PdfCaptureSelection): Promise<NormalizedPdfCapture>;
  navigateTo(page: number, rects: readonly NormalizedRect[], annotationId?: string): Promise<void>;
  destroy(): void;
}
