import { Component, MarkdownRenderer, type App } from "obsidian";
import type { NormalizedRect } from "../../domain/coordinates";
import { normalizePdfSelection } from "../pdf/selection-normalizer";
import type { PdfCaptureSelection, PdfDocumentSource, PdfPageDescriptor, PdfSurfaceAdapter } from "../pdf/pdf-surface-adapter";
import { decodeDocument } from "./formats";
import { renderHtmlPreview } from "./html-preview";

export class TextDocumentSurface implements PdfSurfaceAdapter {
  readonly kind = "document" as const;
  readonly nativeEnabled = false;
  private source: PdfDocumentSource | null = null;
  private page: PdfPageDescriptor | null = null;
  private component: Component | null = null;

  constructor(
    private readonly app: App,
    private readonly owner: Component,
    private readonly extension: string,
    private readonly sourceUrl?: string
  ) {}

  getCurrentSource(): PdfDocumentSource | null {
    return this.source;
  }

  updateSourcePath(path: string): void {
    if (this.source) this.source = { ...this.source, path };
  }

  async mount(container: HTMLElement, source: PdfDocumentSource): Promise<readonly PdfPageDescriptor[]> {
    const element = container.createDiv({ cls: "pdf-agent-document-page", attr: { "data-pdf-agent-page": "1", tabindex: "-1" } });
    const textLayer = element.createDiv({ cls: "pdf-agent-document-text markdown-rendered" });
    const overlayLayer = element.createDiv("pdf-agent-page-overlays");
    const page: PdfPageDescriptor = {
      page: 1,
      label: "Document",
      element,
      textLayer,
      overlayLayer,
      get transform(): PdfPageDescriptor["transform"] {
        const bounds = element.getBoundingClientRect();
        const width = element.offsetWidth || 1;
        const height = Math.max(1, bounds.width ? bounds.height * width / bounds.width : element.offsetHeight);
        return { zoom: 1, rotationDegrees: 0, pageBox: { width, height }, cropBox: { left: 0, top: 0, width, height } };
      }
    };
    this.page = page;
    const html = this.extension === "html" || this.extension === "htm";
    const text = decodeDocument(source.bytes, html);
    if (this.extension === "md") {
      this.component = this.owner.addChild(new Component());
      await MarkdownRenderer.render(this.app, text, textLayer, source.path, this.component);
    } else if (html) {
      renderHtmlPreview(textLayer, text, this.app.vault, source.path, this.sourceUrl);
    } else {
      textLayer.createEl("pre", { cls: "pdf-agent-plain-text", text });
    }
    if (!textLayer.textContent?.trim() && !textLayer.querySelector("img")) {
      textLayer.createEl("p", { cls: "pdf-agent-empty-document", text: "No readable content." });
    }
    if (this.page !== page) return [];
    this.source = source;
    return [page];
  }

  getPageTransform(page: number) {
    return this.getPageDescriptor(page).transform;
  }

  getPageDescriptor(page: number): PdfPageDescriptor {
    if (!this.page || page !== 1) throw new Error("Document is not mounted.");
    return this.page;
  }

  async normalizeSelection(selection: PdfCaptureSelection) {
    if (!this.source || selection.type !== "text" || !selection.textAnchor) {
      throw new Error("Select text inside the document to annotate it.");
    }
    return normalizePdfSelection(selection, {
      pdfPath: this.source.path,
      pdfHash: this.source.hash,
      transformForPage: (page) => this.getPageTransform(page),
      capturePng: async () => new Uint8Array()
    });
  }

  async navigateTo(page: number, _rects: readonly NormalizedRect[], annotationId?: string): Promise<void> {
    const descriptor = this.getPageDescriptor(page);
    const target = annotationId
      ? descriptor.overlayLayer.querySelector<HTMLElement>(`[data-annotation-id="${CSS.escape(annotationId)}"]`)
      : null;
    const anchor = target ?? descriptor.textLayer;
    anchor.scrollIntoView({ block: target ? "center" : "start", inline: "nearest" });
    target?.focus({ preventScroll: true });
  }

  destroy(): void {
    if (this.component) this.owner.removeChild(this.component);
    this.component = null;
    this.page?.element.remove();
    this.page = null;
    this.source = null;
  }
}
