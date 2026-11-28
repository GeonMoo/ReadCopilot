import type { NormalizedRect, ViewportRect, ViewportTransform } from "../../domain/coordinates";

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
  readonly imagePng: Uint8Array;
  readonly imageFingerprintSeed?: Uint8Array;
}

export interface PdfSurfaceAdapter {
  readonly kind: "owned" | "native";
  readonly nativeEnabled: boolean;
  getCurrentSource?(): PdfDocumentSource | null;
  mountVaultFile?(container: HTMLElement, path: string, readBinary: () => Promise<ArrayBuffer>): Promise<readonly PdfPageDescriptor[]>;
  mount(container: HTMLElement, source: PdfDocumentSource): Promise<readonly PdfPageDescriptor[]>;
  getPageTransform(page: number): ViewportTransform;
  getPageDescriptor(page: number): PdfPageDescriptor;
  normalizeSelection(selection: PdfCaptureSelection): Promise<NormalizedPdfCapture>;
  navigateTo(page: number, rects: readonly NormalizedRect[], annotationId?: string): Promise<void>;
  destroy(): void;
}
