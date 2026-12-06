import type { TextMark } from "../domain/annotation";
import { distinctTextRects, type ViewportRect } from "../domain/coordinates";
import { anchorDocumentRange, documentQuoteRanges } from "../integration/document/text-anchor";
import type { PdfCaptureSelection } from "../integration/pdf/pdf-surface-adapter";

export interface PdfWorkbenchInteractionController {
  capture(selection: PdfCaptureSelection, mark?: TextMark): Promise<unknown>;
  showCapturing(): void;
}

export interface PdfWorkbenchInteractionOptions {
  readonly root: HTMLElement;
  readonly controller: PdfWorkbenchInteractionController;
  readonly onModeChange?: (mode: InteractionMode) => void;
  readonly onRegionPreview?: (preview: { page: number; rect: ViewportRect } | null) => void;
  readonly getSelection?: () => Selection | null;
  readonly requestFrame?: (callback: FrameRequestCallback) => number;
  readonly createRegionImage?: (page: number, rect: ViewportRect) => Uint8Array;
}

type TextMode = "select" | "cursor";
type InteractionMode = TextMode | "region" | "pan";

export class PdfWorkbenchInteractions {
  private textMode: TextMode = "select";
  private currentMode: InteractionMode = this.textMode;
  private drag: { readonly page: number; readonly pointerId?: number; readonly startX: number; readonly startY: number; currentX: number; currentY: number } | null = null;
  private pan: { readonly pointerId: number; readonly x: number; readonly y: number; readonly left: number; readonly top: number } | null = null;
  private readonly getSelection: () => Selection | null;
  private readonly requestFrame: (callback: FrameRequestCallback) => number;
  private readonly createRegionImage: (page: number, rect: ViewportRect) => Uint8Array;

  constructor(private readonly options: PdfWorkbenchInteractionOptions) {
    this.getSelection = options.getSelection ?? (() => options.root.ownerDocument.getSelection());
    this.requestFrame = options.requestFrame ?? ((callback) => options.root.ownerDocument.defaultView!.requestAnimationFrame(callback));
    this.createRegionImage = options.createRegionImage ?? ((page, rect) => new TextEncoder().encode(`region:${page}:${JSON.stringify(rect)}`));
  }

  bind(): void {
    this.options.root.addEventListener("mouseup", this.onMouseUp);
    this.options.root.addEventListener("pointerdown", this.onPointerDown);
    this.options.root.addEventListener("pointermove", this.onPointerMove);
    this.options.root.addEventListener("pointerup", this.onPointerUp);
    this.options.root.addEventListener("pointercancel", this.cancelPointer);
    this.options.root.addEventListener("lostpointercapture", this.cancelPointer);
    this.options.root.addEventListener("keydown", this.onKeyDown);
  }

  unbind(): void {
    this.options.root.removeEventListener("mouseup", this.onMouseUp);
    this.options.root.removeEventListener("pointerdown", this.onPointerDown);
    this.options.root.removeEventListener("pointermove", this.onPointerMove);
    this.options.root.removeEventListener("pointerup", this.onPointerUp);
    this.options.root.removeEventListener("pointercancel", this.cancelPointer);
    this.options.root.removeEventListener("lostpointercapture", this.cancelPointer);
    this.options.root.removeEventListener("keydown", this.onKeyDown);
    this.cancelPointer();
  }

  setRegionMode(enabled: boolean): void {
    this.setMode(enabled ? "region" : this.textMode);
  }

  setPanMode(enabled: boolean): void {
    this.setMode(enabled ? "pan" : this.textMode);
  }

  get mode(): InteractionMode {
    return this.currentMode;
  }

  setTextMode(mode: TextMode): void {
    this.textMode = mode;
    this.resetMode();
  }

  resetMode(): void {
    this.setMode(this.textMode);
  }

  captureCursorSelection(mark: TextMark): boolean {
    return this.mode === "cursor" && this.saveTextSelection(mark);
  }

  private setMode(mode: InteractionMode): void {
    const { root } = this.options;
    this.cancelPointer();
    this.currentMode = mode;
    root.dataset.pdfAgentRegionMode = String(mode === "region");
    root.dataset.pdfAgentPanMode = String(mode === "pan");
    root.dataset.pdfAgentCursorMode = String(mode === "cursor");
    this.options.onModeChange?.(mode);
  }

  private readonly cancelPointer = (): void => {
    const { root, onRegionPreview } = this.options;
    const pointerId = this.pan?.pointerId ?? this.drag?.pointerId;
    const hadDrag = this.drag !== null;
    this.pan = null;
    this.drag = null;
    if (pointerId !== undefined && root.hasPointerCapture(pointerId)) {
      root.releasePointerCapture(pointerId);
    }
    if (hadDrag) {
      onRegionPreview?.(null);
    }
  };

  private readonly onMouseUp = (event: MouseEvent): void => {
    if (this.mode === "select" && event.button === 0) {
      this.saveTextSelection();
    }
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }
    const { root } = this.options;
    if (this.mode === "pan") {
      root.setPointerCapture(event.pointerId);
      this.pan = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: root.scrollLeft, top: root.scrollTop };
      event.preventDefault();
      return;
    }
    if (this.mode !== "region" || this.drag?.pointerId !== undefined) {
      return;
    }
    const page = pageFromTarget(event.target);
    if (!page) {
      return;
    }
    const point = pagePoint(page.element, event);
    root.focus({ preventScroll: true });
    root.setPointerCapture(event.pointerId);
    this.drag = {
      page: page.page,
      pointerId: event.pointerId,
      startX: point.x,
      startY: point.y,
      currentX: point.x,
      currentY: point.y
    };
    this.options.onRegionPreview?.(null);
    event.preventDefault();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const pan = this.pan;
    if (pan && pan.pointerId === event.pointerId) {
      const { root } = this.options;
      root.scrollLeft = pan.left + pan.x - event.clientX;
      root.scrollTop = pan.top + pan.y - event.clientY;
      return;
    }
    if (!this.drag || this.drag.pointerId !== event.pointerId) {
      return;
    }
    const page = this.options.root.querySelector<HTMLElement>(`[data-pdf-agent-page="${this.drag.page}"]`);
    if (!page) {
      return;
    }
    const point = pagePoint(page, event);
    this.drag.currentX = point.x;
    this.drag.currentY = point.y;
    this.options.onRegionPreview?.(this.getRegionPreview());
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (this.pan && this.pan.pointerId === event.pointerId) {
      this.pan = null;
      return;
    }
    if (this.drag?.pointerId === event.pointerId) {
      this.onPointerMove(event);
      this.captureRegion();
    }
  };

  private getRegionPreview(): { page: number; rect: ViewportRect } | null {
    if (!this.drag) {
      return null;
    }
    const page = this.drag.page;
    const element = this.options.root.querySelector<HTMLElement>(`[data-pdf-agent-page="${page}"]`);
    if (!element) {
      return null;
    }
    const { bounds, scale } = pageGeometry(element);
    const rect = rectFromDrag(this.drag, bounds.width / scale, bounds.height / scale);
    return rect.width > 0 && rect.height > 0 ? { page, rect } : null;
  }

  private captureRegion(): void {
    const preview = this.getRegionPreview();
    this.setRegionMode(false);
    if (!preview) {
      return;
    }
    const { page, rect } = preview;
    this.captureAfterFrame({
      type: "region",
      page,
      rect,
      imagePng: this.createRegionImage(page, rect)
    });
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.mode === "pan" && event.key === "Escape") {
      this.setPanMode(false);
      event.preventDefault();
      return;
    }
    if (this.mode !== "region") {
      return;
    }
    if (event.key === "Escape") {
      this.setRegionMode(false);
      event.preventDefault();
      return;
    }
    if (!this.drag) {
      this.drag = { page: firstVisiblePage(this.options.root) ?? 1, startX: 24, startY: 24, currentX: 104, currentY: 84 };
    }
    if (event.key === "Enter") {
      this.captureRegion();
      event.preventDefault();
      return;
    }
    const step = event.shiftKey ? 16 : 4;
    if (event.key === "ArrowRight") {
      this.drag.currentX += step;
    } else if (event.key === "ArrowLeft") {
      this.drag.currentX -= step;
    } else if (event.key === "ArrowDown") {
      this.drag.currentY += step;
    } else if (event.key === "ArrowUp") {
      this.drag.currentY -= step;
    } else {
      return;
    }
    this.options.onRegionPreview?.(this.getRegionPreview());
    event.preventDefault();
  };

  private saveTextSelection(mark?: TextMark): boolean {
    const selection = this.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount < 1 || !selection.toString().trim()) {
      return false;
    }
    const range = selection.getRangeAt(0);
    const page = pageFromTarget(range.commonAncestorContainer);
    if (!page || !this.options.root.contains(page.element)) {
      return false;
    }
    const documentText = page.element.querySelector<HTMLElement>(".pdf-agent-document-text");
    const textAnchor = documentText ? anchorDocumentRange(range, documentText) : undefined;
    if (documentText && !textAnchor) return false;
    if (!mark && !documentText && overlapsPdfAnnotation(range, page.element)) return false;
    const rects = documentText && textAnchor
      ? Array.from(documentQuoteRanges(documentText, textAnchor)).flatMap((part) => measureTextRange(part, page.element))
      : measureTextRange(range, page.element);
    if (rects.length === 0) {
      return false;
    }
    const capture: PdfCaptureSelection = {
      type: "text",
      page: page.page,
      selectedText: selection.toString(),
      rects,
      ...(textAnchor ? { textAnchor } : {})
    };
    selection.removeAllRanges();
    void this.options.controller.capture(capture, mark);
    return true;
  }

  private captureAfterFrame(selection: PdfCaptureSelection): void {
    this.options.controller.showCapturing();
    this.requestFrame(() => {
      void this.options.controller.capture(selection);
    });
  }
}

function overlapsPdfAnnotation(range: Range, page: HTMLElement): boolean {
  const overlays = page.querySelectorAll<HTMLButtonElement>("button.pdf-agent-overlay[data-annotation-id]");
  if (!overlays.length) return false;
  const selected = Array.from(range.getClientRects());
  return Array.from(overlays).some((overlay) => {
    const bounds = overlay.getBoundingClientRect();
    return selected.some((rect) => rect.width > 0 && rect.height > 0 &&
      rect.left < bounds.right && bounds.left < rect.right && rect.top < bounds.bottom && bounds.top < rect.bottom);
  });
}

export function measureTextRange(range: Range, page: HTMLElement): ViewportRect[] {
  const { bounds, scale } = pageGeometry(page);
  const rects = Array.from(range.getClientRects()).map((rect) => rectFromDrag({
    startX: (rect.left - bounds.left) / scale,
    startY: (rect.top - bounds.top) / scale,
    currentX: (rect.left + rect.width - bounds.left) / scale,
    currentY: (rect.top + rect.height - bounds.top) / scale
  }, bounds.width / scale, bounds.height / scale)).filter((rect) => rect.width > 0 && rect.height > 0);
  return distinctTextRects(rects);
}

export interface VisiblePageTrackerOptions {
  readonly root: HTMLElement;
  readonly onVisiblePagesChange: (visiblePages: ReadonlySet<number>) => void;
  readonly onCurrentPageChange?: (page: number | undefined) => void;
}

export class VisiblePageTracker {
  private pages: readonly HTMLElement[] = [];
  private visiblePages: ReadonlySet<number> | null = null;
  private currentPage?: number;

  constructor(private readonly options: VisiblePageTrackerOptions) {}

  observe(): void {
    this.pages = Array.from(this.options.root.querySelectorAll<HTMLElement>("[data-pdf-agent-page]"));
    this.update();
  }

  update(): void {
    if (!this.pages.length) {
      return;
    }
    const viewport = this.options.root.getBoundingClientRect();
    const visible = new Set<number>();
    const preloadMargin = 180;
    let currentPage: number | undefined;
    let mostVisible = 0;
    if (viewport.height > 0) {
      for (const page of this.pages) {
        const bounds = page.getBoundingClientRect();
        const pageNumber = Number(page.dataset.pdfAgentPage);
        const visibleHeight = Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top);
        if (visibleHeight > mostVisible) {
          currentPage = pageNumber;
          mostVisible = visibleHeight;
        }
        if (bounds.bottom > viewport.top - preloadMargin && bounds.top < viewport.bottom + preloadMargin) {
          visible.add(pageNumber);
        }
      }
    }
    if (currentPage !== this.currentPage) {
      this.currentPage = currentPage;
      this.options.onCurrentPageChange?.(currentPage);
    }
    const previous = this.visiblePages;
    if (!previous || visible.size !== previous.size || Array.from(visible).some((page) => !previous.has(page))) {
      this.visiblePages = visible;
      this.options.onVisiblePagesChange(visible);
    }
  }

  disconnect(): void {
    this.pages = [];
    this.visiblePages = null;
    this.currentPage = undefined;
  }
}

function pageFromTarget(target: EventTarget | Node | null): { readonly page: number; readonly element: HTMLElement } | null {
  const node = target instanceof Element
    ? target
    : target && "parentElement" in target
      ? target.parentElement
      : null;
  const element = node?.closest("[data-pdf-agent-page]");
  if (!(element instanceof HTMLElement)) {
    return null;
  }
  const page = Number(element.dataset.pdfAgentPage);
  return Number.isInteger(page) ? { page, element } : null;
}

function firstVisiblePage(root: HTMLElement): number | null {
  const page = root.querySelector("[data-pdf-agent-page]");
  if (!(page instanceof HTMLElement)) {
    return null;
  }
  const parsed = Number(page.dataset.pdfAgentPage);
  return Number.isInteger(parsed) ? parsed : null;
}

function pageGeometry(element: HTMLElement): { bounds: DOMRect; scale: number } {
  const bounds = element.getBoundingClientRect();
  const width = Number.parseFloat(element.style.width) || element.offsetWidth;
  // Convert screen coordinates to unzoomed page pixels.
  return { bounds, scale: width > 0 && bounds.width > 0 ? bounds.width / width : 1 };
}

function pagePoint(element: HTMLElement, event: PointerEvent): { x: number; y: number } {
  const { bounds, scale } = pageGeometry(element);
  return { x: (event.clientX - bounds.left) / scale, y: (event.clientY - bounds.top) / scale };
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, 0), max);
}

function rectFromDrag(
  drag: { readonly startX: number; readonly startY: number; readonly currentX: number; readonly currentY: number },
  maxWidth: number,
  maxHeight: number
): ViewportRect {
  const left = clamp(Math.min(drag.startX, drag.currentX), maxWidth);
  const top = clamp(Math.min(drag.startY, drag.currentY), maxHeight);
  return {
    left,
    top,
    width: clamp(Math.max(drag.startX, drag.currentX), maxWidth) - left,
    height: clamp(Math.max(drag.startY, drag.currentY), maxHeight) - top
  };
}
