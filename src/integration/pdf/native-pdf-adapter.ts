import type { PdfCaptureSelection, PdfDocumentSource, PdfPageDescriptor, PdfSurfaceAdapter } from "./pdf-surface-adapter";

export class DisabledNativePdfAdapter implements PdfSurfaceAdapter {
  readonly kind = "native" as const;
  readonly nativeEnabled = false;

  mount(_container: HTMLElement, _source: PdfDocumentSource): Promise<readonly PdfPageDescriptor[]> {
    throw new Error("Native Obsidian PDF adapter is disabled by the compatibility decision; use the plugin-owned PDF surface.");
  }

  getPageTransform(): never {
    throw new Error("Native Obsidian PDF adapter is disabled.");
  }

  getPageDescriptor(): never {
    throw new Error("Native Obsidian PDF adapter is disabled.");
  }

  normalizeSelection(_selection: PdfCaptureSelection): never {
    throw new Error("Native Obsidian PDF adapter is disabled.");
  }

  navigateTo(): Promise<void> {
    return Promise.reject(new Error("Native Obsidian PDF adapter is disabled."));
  }

  destroy(): void {
    return;
  }
}
