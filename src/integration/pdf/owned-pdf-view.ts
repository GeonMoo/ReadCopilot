import { loadPdfJs } from "obsidian";
import { denormalizeToViewportRect, type NormalizedRect, type ViewportTransform } from "../../domain/coordinates";
import { createPdfHash } from "../../domain/annotation";
import type { PdfCaptureSelection, PdfDocumentSource, PdfPageDescriptor, PdfSurfaceAdapter } from "./pdf-surface-adapter";
import { normalizePdfSelection } from "./selection-normalizer";
import { readEmbeddedMarks, type EmbeddedPdfAnnotation, type PdfJsAnnotation } from "./embedded-pdf-annotations";
import { SYNCED_ANNOTATION_AUTHOR } from "./pdf-annotation-sync";

interface PdfJsViewport {
  readonly width: number;
  readonly height: number;
  readonly rotation?: number;
  readonly scale?: number;
  readonly userUnit?: number;
  readonly transform?: readonly number[];
  readonly viewBox?: readonly number[];
}

interface PdfJsTextItem {
  readonly str: string;
  readonly hasEOL?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly transform?: readonly number[];
}

interface PdfJsPage {
  getViewport(options: { readonly scale: number }): PdfJsViewport;
  render(options: { readonly canvasContext: CanvasRenderingContext2D; readonly viewport: PdfJsViewport; readonly annotationMode?: number }): { readonly promise: Promise<void> };
  getTextContent(): Promise<{ readonly items: readonly PdfJsTextItem[] }>;
  getAnnotations?(options: { readonly intent: "display" }): Promise<readonly PdfJsAnnotation[]>;
  cleanup?(): boolean;
}

interface PdfJsDocument {
  readonly numPages: number;
  readonly annotationStorage?: { setValue(id: string, value: { noView: boolean }): void };
  getPage(pageNumber: number): Promise<PdfJsPage>;
  getOutline?(): Promise<readonly PdfJsOutlineItem[] | null>;
  getDestination?(name: string): Promise<readonly unknown[] | null>;
  getPageIndex?(ref: { num: number; gen: number }): Promise<number>;
  getMetadata?(): Promise<{
    readonly info: Readonly<Record<string, unknown>>;
    readonly metadata: { get(key: string): unknown } | null;
  }>;
}

interface PdfJsOutlineItem {
  readonly title: string;
  readonly dest: string | readonly unknown[] | null;
  readonly items: readonly PdfJsOutlineItem[];
}

async function bookmarkPage(pdf: PdfJsDocument, dest: PdfJsOutlineItem["dest"]): Promise<number | undefined> {
  const target = (typeof dest === "string" ? await pdf.getDestination?.(dest) : dest)?.[0];
  const index = typeof target === "number" ? target :
    target && typeof target === "object" && "num" in target && "gen" in target &&
    typeof target.num === "number" && typeof target.gen === "number"
      ? await pdf.getPageIndex?.({ num: target.num, gen: target.gen }) : undefined;
  return index !== undefined && Number.isInteger(index) && index >= 0 && index < pdf.numPages ? index + 1 : undefined;
}

export interface PdfBookmark {
  readonly title: string;
  readonly page: number;
  readonly children: () => Promise<readonly PdfBookmark[]>;
}

interface PdfJsLoadingTask {
  readonly promise: Promise<PdfJsDocument>;
  destroy?(): Promise<void>;
}

interface PdfJsLibrary {
  getDocument(options: { readonly data: Uint8Array }): PdfJsLoadingTask;
  readonly TextLayer?: new (options: {
    readonly textContentSource: Awaited<ReturnType<PdfJsPage["getTextContent"]>>;
    readonly container: HTMLElement;
    readonly viewport: PdfJsViewport;
  }) => { render(): Promise<void>; readonly textDivs: readonly HTMLElement[] };
}

interface OwnedPage extends PdfPageDescriptor {
  readonly pdfPage: PdfJsPage;
  readonly viewport: PdfJsViewport;
  canvas?: HTMLCanvasElement;
}

export interface OwnedPdfSurfaceOptions {
  readonly loadPdfLibrary?: () => Promise<PdfJsLibrary>;
  readonly createElement?: <K extends keyof HTMLElementTagNameMap>(tagName: K) => HTMLElementTagNameMap[K];
  readonly scale?: number;
  readonly hideSyncedAnnotations?: boolean;
}

export class OwnedPdfSurfaceAdapter implements PdfSurfaceAdapter {
  readonly kind = "owned" as const;
  readonly nativeEnabled = false;
  private source: PdfDocumentSource | null = null;
  private container: HTMLElement | null = null;
  private readonly pages = new Map<number, OwnedPage>();
  private loading: AbortController | null = null;
  private pdf: PdfJsDocument | null = null;
  private visiblePages: ReadonlySet<number> = new Set();
  private rendering = Promise.resolve();
  private readonly loadPdfLibrary: () => Promise<PdfJsLibrary>;
  private readonly createElement: <K extends keyof HTMLElementTagNameMap>(tagName: K) => HTMLElementTagNameMap[K];
  private readonly scale: number;
  private readonly hideSyncedAnnotations: boolean;

  constructor(options: OwnedPdfSurfaceOptions = {}) {
    this.loadPdfLibrary = options.loadPdfLibrary ?? loadObsidianPdfJs;
    this.createElement = options.createElement ?? ((tagName) => document.createElement(tagName));
    this.scale = options.scale ?? 1.5;
    this.hideSyncedAnnotations = options.hideSyncedAnnotations ?? false;
  }

  static async fromBytes(path: string, bytes: ArrayBuffer): Promise<PdfDocumentSource> {
    return {
      path,
      hash: await createPdfHash(bytes),
      bytes
    };
  }

  async mountVaultFile(container: HTMLElement, path: string, readBinary: () => Promise<ArrayBuffer>): Promise<readonly PdfPageDescriptor[]> {
    return this.mountDocument(container, readBinary().then((bytes) => OwnedPdfSurfaceAdapter.fromBytes(path, bytes)));
  }

  getCurrentSource(): PdfDocumentSource | null {
    return this.source;
  }

  updateSourcePath(path: string): void {
    if (this.source) this.source = { ...this.source, path };
  }

  async mount(container: HTMLElement, source: PdfDocumentSource): Promise<readonly PdfPageDescriptor[]> {
    return this.mountDocument(container, source);
  }

  private async mountDocument(container: HTMLElement, source: PdfDocumentSource | Promise<PdfDocumentSource>): Promise<readonly PdfPageDescriptor[]> {
    this.destroy();
    const loading = new AbortController();
    this.loading = loading;
    this.container = container;
    container.replaceChildren();
    try {
      const [documentSource, pdfjs] = await Promise.all([source, this.loadPdfLibrary()]);
      loading.signal.throwIfAborted();
      this.source = documentSource;
      const documentTask = pdfjs.getDocument({ data: new Uint8Array(documentSource.bytes) });
      loading.signal.addEventListener("abort", () => void documentTask.destroy?.().catch(() => undefined), { once: true });
      const pdf = await documentTask.promise;
      loading.signal.throwIfAborted();
      this.pdf = pdf;

      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        loading.signal.throwIfAborted();
        const page = await pdf.getPage(pageNumber);
        if (this.hideSyncedAnnotations && pdf.annotationStorage) {
          const embedded = await page.getAnnotations?.({ intent: "display" });
          for (const { id, titleObj } of embedded ?? []) {
            if (id && titleObj?.str === SYNCED_ANNOTATION_AUTHOR) pdf.annotationStorage.setValue(id, { noView: true });
          }
        }
        const descriptor = await this.createPage(pageNumber, pdf.numPages, page, pdfjs);
        loading.signal.throwIfAborted();
        this.pages.set(pageNumber, descriptor);
        container.appendChild(descriptor.element);
        if (pageNumber === 1) {
          await this.setVisiblePages(new Set([1]));
        }
      }
      return Array.from(this.pages.values());
    } catch (error) {
      if (loading.signal.aborted) {
        return [];
      }
      this.destroy();
      throw error;
    }
  }

  setVisiblePages(pages: ReadonlySet<number>): Promise<void> {
    const loading = this.loading;
    if (!loading) {
      return Promise.resolve();
    }
    this.visiblePages = pages;
    for (const page of this.pages.values()) {
      if (!pages.has(page.page)) {
        this.releasePageCanvas(page);
      }
    }
    const render = this.rendering.then(async () => {
      for (const pageNumber of this.visiblePages) {
        if (this.loading !== loading || !this.visiblePages.has(pageNumber)) {
          break;
        }
        const page = this.pages.get(pageNumber);
        if (!page || page.canvas) {
          continue;
        }
        const canvas = await this.renderCanvas(page, loading.signal);
        if (this.loading === loading && this.visiblePages.has(pageNumber)) {
          page.element.prepend(canvas);
          page.canvas = canvas;
        } else {
          releaseCanvas(canvas);
          page.pdfPage.cleanup?.();
        }
      }
    });
    this.rendering = render.catch(() => undefined);
    return render.catch((error: unknown) => {
      if (!loading.signal.aborted) {
        throw error;
      }
    });
  }

  getPageTransform(page: number): ViewportTransform {
    return this.getPageDescriptor(page).transform;
  }

  async getEmbeddedAnnotations(signal: AbortSignal): Promise<readonly EmbeddedPdfAnnotation[]> {
    const annotations: EmbeddedPdfAnnotation[] = [];
    for (const page of this.pages.values()) {
      signal.throwIfAborted();
      const embedded = await page.pdfPage.getAnnotations?.({ intent: "display" });
      signal.throwIfAborted();
      const imported = this.hideSyncedAnnotations ? embedded?.filter(({ titleObj }) => titleObj?.str !== SYNCED_ANNOTATION_AUTHOR) : embedded;
      if (imported?.length) annotations.push(...readEmbeddedMarks(imported, page.page, page.textLayer, page.viewport));
    }
    return annotations;
  }

  async getBookmarks(signal: AbortSignal): Promise<readonly PdfBookmark[]> {
    const pdf = this.pdf;
    if (!pdf?.getOutline) return [];
    const resolve = async (items: readonly PdfJsOutlineItem[]): Promise<readonly PdfBookmark[]> => {
      signal.throwIfAborted();
      const bookmarks = await Promise.all(items.map(async ({ title, dest, items: nested }) => {
        const page = await bookmarkPage(pdf, dest).catch(() => undefined);
        signal.throwIfAborted();
        return page && title.trim() ? [{ title: title.trim(), page, children: () => resolve(nested) }] : resolve(nested);
      }));
      return bookmarks.flat();
    };
    return resolve(await pdf.getOutline() ?? []);
  }

  getPageDescriptor(page: number): OwnedPage {
    const descriptor = this.pages.get(page);
    if (!descriptor) {
      throw new Error(`PDF page is not mounted: ${page}`);
    }
    return descriptor;
  }

  async normalizeSelection(selection: PdfCaptureSelection) {
    if (!this.source) {
      throw new Error("PDF source is not mounted");
    }
    return normalizePdfSelection(selection, {
      pdfPath: this.source.path,
      pdfHash: this.source.hash,
      transformForPage: (page) => this.getPageTransform(page),
      capturePng: (current) => this.captureRenderedRegion(current)
    });
  }

  async navigateTo(page: number, rects: readonly NormalizedRect[], annotationId?: string): Promise<void> {
    const descriptor = this.getPageDescriptor(page);
    const rect = rects[0];
    if (!rect) {
      descriptor.element.scrollIntoView({ block: "center" });
      descriptor.element.focus?.({ preventScroll: true });
      return;
    }

    const viewport = denormalizeToViewportRect(rect, descriptor.transform);
    const overlay = annotationId
      ? Array.from(descriptor.overlayLayer.querySelectorAll<HTMLElement>("[data-annotation-id]"))
        .find((element) => element.dataset.annotationId === annotationId)
      : undefined;
    const existing = overlay ?? findMatchingAnchor(descriptor.overlayLayer, viewport);
    if (existing) {
      existing.scrollIntoView({ block: "center", inline: "center" });
      existing.focus?.({ preventScroll: true });
      return;
    }

    const target = this.createElement("button");
    target.className = "pdf-agent-navigation-anchor";
    target.dataset.pdfAgentAnchor = "temporary";
    target.setAttribute("aria-hidden", "true");
    target.tabIndex = -1;
    target.style.left = `${viewport.left}px`;
    target.style.top = `${viewport.top}px`;
    target.style.width = `${Math.max(1, viewport.width)}px`;
    target.style.height = `${Math.max(1, viewport.height)}px`;
    descriptor.overlayLayer.appendChild(target);
    try {
      target.scrollIntoView({ block: "center", inline: "center" });
      target.focus({ preventScroll: true });
    } finally {
      target.remove();
    }
  }

  destroy(): void {
    this.loading?.abort();
    this.loading = null;
    this.visiblePages = new Set();
    this.rendering = Promise.resolve();
    this.pages.forEach((page) => this.releasePageCanvas(page));
    if (this.container) {
      this.container.replaceChildren();
    }
    this.container = null;
    this.source = null;
    this.pdf = null;
    this.pages.clear();
  }

  private releasePageCanvas(page: OwnedPage): void {
    if (page.canvas) {
      page.canvas.remove();
      releaseCanvas(page.canvas);
      page.canvas = undefined;
      page.pdfPage.cleanup?.();
    }
  }

  private async createPage(pageNumber: number, pageCount: number, page: PdfJsPage, pdfjs: PdfJsLibrary): Promise<OwnedPage> {
    const viewport = page.getViewport({ scale: this.scale });
    const viewportScale = viewport.scale ?? this.scale;
    const viewBox = viewport.viewBox;
    const pageWidth = viewBox ? Math.abs(viewBox[2] - viewBox[0]) : viewport.width / viewportScale;
    const pageHeight = viewBox ? Math.abs(viewBox[3] - viewBox[1]) : viewport.height / viewportScale;
    const transform: ViewportTransform = {
      zoom: viewportScale,
      rotationDegrees: rotationDegrees(viewport.rotation),
      pageBox: { width: pageWidth, height: pageHeight },
      cropBox: { left: viewBox?.[0] ?? 0, top: viewBox?.[1] ?? 0, width: pageWidth, height: pageHeight }
    };
    const element = this.createElement("section");
    element.className = "pdf-agent-page";
    element.dataset.pdfAgentPage = String(pageNumber);
    element.dataset.testid = "pdf-agent-page";
    element.setAttribute("aria-label", `Page ${pageNumber} / ${pageCount}`);
    element.style.width = `${viewport.width}px`;
    element.style.height = `${viewport.height}px`;
    element.style.aspectRatio = `${viewport.width} / ${viewport.height}`;

    const textLayer = this.createElement("div");
    textLayer.className = "pdf-agent-text-layer";
    textLayer.dataset.testid = "pdf-agent-text-layer";
    await this.renderTextLayer(textLayer, page, viewport, pdfjs);

    const overlayLayer = this.createElement("div");
    overlayLayer.className = "pdf-agent-page-overlays";
    overlayLayer.dataset.testid = "pdf-agent-page-overlays";

    element.append(textLayer, overlayLayer);
    return {
      pdfPage: page,
      viewport,
      page: pageNumber,
      label: `Page ${pageNumber}`,
      transform,
      element,
      textLayer,
      overlayLayer
    };
  }

  private async renderCanvas({ pdfPage, viewport }: OwnedPage, signal: AbortSignal): Promise<HTMLCanvasElement> {
    const canvas = this.createElement("canvas");
    canvas.className = "pdf-agent-page-canvas";
    canvas.dataset.testid = "pdf-agent-page-canvas";
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    // Keep page pixels in software since annotations also read the canvas to capture crops.
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      releaseCanvas(canvas);
      throw new Error("Unable to create PDF canvas context");
    }
    try {
      // ENABLE_STORAGE lets the workbench draw its own marks once, through its interactive overlays.
      await pdfPage.render({ canvasContext: context, viewport, ...(this.hideSyncedAnnotations ? { annotationMode: 3 } : {}) }).promise;
      signal.throwIfAborted();
      return canvas;
    } catch (error) {
      releaseCanvas(canvas);
      throw error;
    }
  }

  private async renderTextLayer(textLayer: HTMLElement, page: PdfJsPage, viewport: PdfJsViewport, pdfjs: PdfJsLibrary): Promise<void> {
    const textContent = await page.getTextContent();
    if (pdfjs.TextLayer) {
      const scale = viewport.scale ?? this.scale;
      textLayer.classList.add("pdf-agent-native-text-layer");
      textLayer.style.setProperty("--scale-factor", String(scale));
      textLayer.style.setProperty("--total-scale-factor", String(scale * (viewport.userUnit ?? 1)));
      const layer = new pdfjs.TextLayer({ textContentSource: textContent, container: textLayer, viewport });
      await layer.render();
      for (const span of layer.textDivs) {
        span.dataset.testid = "pdf-agent-text-run";
      }
      return;
    }

    let nextFallbackTop = 0;
    for (const item of textContent.items) {
      if (!item.str) {
        continue;
      }
      const span = this.createElement("span");
      span.className = "pdf-agent-text-run";
      span.dataset.testid = "pdf-agent-text-run";
      span.textContent = item.str;
      const textTransform = viewport.transform && item.transform
        ? multiplyAffine(viewport.transform, item.transform)
        : item.transform;
      const fontWidth = textTransform ? Math.hypot(textTransform[0], textTransform[1]) : 1;
      const fontHeight = textTransform ? Math.hypot(textTransform[2], textTransform[3]) : 1;
      span.style.left = `${textTransform?.[4] ?? 0}px`;
      span.style.top = `${textTransform?.[5] ?? nextFallbackTop}px`;
      span.style.width = `${Math.max(1, (item.width ?? Math.max(12, item.str.length * 7)) * fontWidth)}px`;
      span.style.height = `${Math.max(1, (item.height ?? 14) * fontHeight)}px`;
      nextFallbackTop += 16;
      textLayer.appendChild(span);
    }
  }

  private async captureRenderedRegion(selection: PdfCaptureSelection): Promise<Uint8Array> {
    const descriptor = this.getPageDescriptor(selection.page);
    const rect = selection.type === "text" ? boundingRect(selection.rects) : selection.rect;
    const visibleCanvas = descriptor.canvas;
    const loading = this.loading;
    if (!loading) {
      throw new Error("PDF source is not mounted");
    }
    const canvas = visibleCanvas ?? await this.renderCanvas(descriptor, loading.signal);
    try {
      loading.signal.throwIfAborted();
      const crop = clampRect(rect, canvas.width, canvas.height);
      const target = createCaptureCanvas(crop.width, crop.height);
      const context = target.getContext("2d");
      if (!context) {
        throw new Error("Unable to create capture canvas context");
      }
      context.drawImage(canvas, crop.left, crop.top, crop.width, crop.height, 0, 0, crop.width, crop.height);
      return encodePng(target);
    } finally {
      if (!visibleCanvas) {
        releaseCanvas(canvas);
        descriptor.pdfPage.cleanup?.();
      }
    }
  }
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

interface CaptureCanvas {
  width: number;
  height: number;
  getContext(contextId: "2d"): Pick<CanvasRenderingContext2D, "drawImage"> | null;
  convertToBlob?: (options: { readonly type: "image/png" }) => Promise<Blob>;
  toBlob?: (callback: (blob: Blob | null) => void, type: "image/png") => void;
  toDataURL?: (type: "image/png") => string;
}

function findMatchingAnchor(container: HTMLElement, viewport: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }): HTMLElement | null {
  const anchors = container.querySelectorAll<HTMLElement>("[data-testid='pdf-agent-overlay'],[data-pdf-agent-anchor]");
  for (const anchor of Array.from(anchors)) {
    const candidate = {
      left: stylePx(anchor, "--left", "left"),
      top: stylePx(anchor, "--top", "top"),
      width: stylePx(anchor, "--width", "width"),
      height: stylePx(anchor, "--height", "height")
    };
    if (
      nearlyEqual(candidate.left, viewport.left) &&
      nearlyEqual(candidate.top, viewport.top) &&
      nearlyEqual(candidate.width, viewport.width) &&
      nearlyEqual(candidate.height, viewport.height)
    ) {
      return anchor;
    }
  }
  return null;
}

function stylePx(element: HTMLElement, customProperty: string, property: keyof CSSStyleDeclaration): number {
  const inlineStyle = element.style;
  const raw = inlineStyle.getPropertyValue(customProperty) || String(inlineStyle[property] ?? "");
  return Number.parseFloat(raw);
}

function nearlyEqual(a: number, b: number): boolean {
  return Number.isFinite(a) && Math.abs(a - b) < 0.5;
}

export async function loadObsidianPdfJs(): Promise<PdfJsLibrary> {
  return loadPdfJs() as Promise<PdfJsLibrary>;
}

function rotationDegrees(value: number | undefined): ViewportTransform["rotationDegrees"] {
  const normalized = ((value ?? 0) % 360 + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

function multiplyAffine(left: readonly number[], right: readonly number[]): readonly number[] {
  const [a1, b1, c1, d1, e1, f1] = left;
  const [a2, b2, c2, d2, e2, f2] = right;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1
  ];
}

function boundingRect(rects: readonly { readonly left: number; readonly top: number; readonly width: number; readonly height: number }[]) {
  if (rects.length === 0) {
    throw new Error("text capture requires at least one selected rectangle");
  }
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.left + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.top + rect.height));
  return { left, top, width: right - left, height: bottom - top };
}

function clampRect(rect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }, canvasWidth: number, canvasHeight: number) {
  const left = Math.max(0, Math.floor(rect.left));
  const top = Math.max(0, Math.floor(rect.top));
  const right = Math.min(canvasWidth, Math.ceil(rect.left + rect.width));
  const bottom = Math.min(canvasHeight, Math.ceil(rect.top + rect.height));
  if (right <= left || bottom <= top) {
    throw new Error("capture rectangle is outside the rendered PDF canvas");
  }
  return { left, top, width: right - left, height: bottom - top };
}

function createCaptureCanvas(width: number, height: number): CaptureCanvas {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height) as unknown as CaptureCanvas;
  }
  const canvas = document.createElement("canvas") as unknown as CaptureCanvas;
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function encodePng(canvas: CaptureCanvas): Promise<Uint8Array> {
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: "image/png" })
    : await new Promise<Blob>((resolve, reject) => {
      if (canvas.toBlob) {
        canvas.toBlob((blobValue) => {
          if (blobValue) {
            resolve(blobValue);
          } else {
            reject(new Error("capture canvas PNG encoding failed"));
          }
        }, "image/png");
        return;
      }
      if (canvas.toDataURL) {
        resolve(dataUrlToBlob(canvas.toDataURL("image/png")));
        return;
      }
      reject(new Error("capture canvas PNG encoding is unavailable"));
    });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assertPngSignature(bytes);
  return bytes;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [, base64 = ""] = dataUrl.split(",");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: "image/png" });
}

function assertPngSignature(bytes: Uint8Array): void {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < signature.length || !signature.every((byte, index) => bytes[index] === byte)) {
    throw new Error("capture canvas did not encode a valid PNG");
  }
}
