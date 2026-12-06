import { afterEach, describe, expect, it, vi } from "vitest";
import { denormalizeToViewportRect, type ViewportTransform } from "../../src/domain/coordinates";
import { OwnedPdfSurfaceAdapter } from "../../src/integration/pdf/owned-pdf-view";
import type { PdfCaptureSelection, PdfSurfaceAdapter } from "../../src/integration/pdf/pdf-surface-adapter";
import { PdfWorkbenchController, type PdfWorkbenchState } from "../../src/views/pdf-workbench-controller";
import { PdfWorkbenchInteractions, VisiblePageTracker } from "../../src/views/pdf-workbench-interactions";
import { PdfWorkbenchView } from "../../src/views/pdf-workbench-view";
import { DEFAULT_SETTINGS } from "../../src/settings/plugin-settings";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

describe("owned PDF surface and interactions", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders visible canvases, frees them after scrolling or closing, and keeps page anchors", async () => {
    const calls: string[] = [];
    const adapter = new OwnedPdfSurfaceAdapter({
      createElement: (tag) => new FakeElement(tag) as unknown as HTMLElementTagNameMap[typeof tag],
      loadPdfLibrary: async () => fakePdfJs(calls, [
        fakePdfPage(300, 400, "first page"),
        fakePdfPage(320, 480, "second page")
      ]),
      scale: 1
    });
    const container = new FakeElement("div") as unknown as HTMLElement;

    const descriptors = await adapter.mountVaultFile(container, "paper.pdf", async () => new Uint8Array([1, 2, 3]).buffer);

    expect(calls.filter((call) => call.startsWith("render:"))).toEqual(["render:300x400"]);
    expect(descriptors.map((page) => page.page)).toEqual([1, 2]);
    expect(descriptors[1].transform.pageBox).toEqual({ width: 320, height: 480 });
    const first = descriptors[0].element.querySelector<HTMLCanvasElement>("canvas");
    expect(first?.width).toBe(300);
    expect(descriptors[1].element.querySelector("canvas")).toBeNull();
    expect((container as unknown as FakeElement).querySelectorAll("[data-testid='pdf-agent-text-run']").map((node) => node.textContent)).toEqual(["first page", "second page"]);
    expect(adapter.getCurrentSource?.()?.path).toBe("paper.pdf");

    await adapter.setVisiblePages(new Set([2]));
    expect(first?.width).toBe(0);
    expect(descriptors[0].element.querySelector("canvas")).toBeNull();
    const second = descriptors[1].element.querySelector<HTMLCanvasElement>("canvas");
    expect(second?.width).toBe(320);
    await adapter.setVisiblePages(new Set([1]));
    expect(second?.width).toBe(0);
    const reopened = descriptors[0].element.querySelector<HTMLCanvasElement>("canvas");
    expect(reopened?.width).toBe(300);
    adapter.destroy();
    expect(reopened?.width).toBe(0);
    expect(calls).toContain("destroy");
  });

  it("uses default scale 1.5 for canvas rendering and page transforms", async () => {
    const calls: string[] = [];
    const adapter = new OwnedPdfSurfaceAdapter({
      createElement: (tag) => new FakeElement(tag) as unknown as HTMLElementTagNameMap[typeof tag],
      loadPdfLibrary: async () => fakePdfJs(calls, [fakePdfPage(300, 400, "scaled page")])
    });

    const [page] = await adapter.mount(new FakeElement("div") as unknown as HTMLElement, {
      path: "paper.pdf",
      hash: "hash",
      bytes: new Uint8Array([1]).buffer
    });

    expect(calls).toContain("render:450x600");
    expect(page.transform.zoom).toBe(1.5);
    expect(page.transform.pageBox).toEqual({ width: 300, height: 400 });
  });

  it("resolves named and explicit PDF bookmark targets and reads their descendants on demand", async () => {
    const reference = { num: 9, gen: 0 };
    const named = vi.fn(async () => [reference]);
    const index = vi.fn(async () => 1);
    const adapter = new OwnedPdfSurfaceAdapter({
      createElement: (tag) => new FakeElement(tag) as unknown as HTMLElementTagNameMap[typeof tag],
      loadPdfLibrary: async () => ({
        getDocument: () => ({ promise: Promise.resolve({
          numPages: 3,
          getPage: async () => fakePdfPage(300, 400, "text"),
          getOutline: async () => [{ title: "Chapter", dest: "chapter", items: [
            { title: "Section", dest: [2], items: [] }
          ] }],
          getDestination: named,
          getPageIndex: index
        }) })
      })
    });
    await adapter.mount(new FakeElement("div") as unknown as HTMLElement, {
      path: "paper.pdf", hash: "hash", bytes: new Uint8Array([1]).buffer
    });
    const loading = new AbortController();
    const [chapter] = await adapter.getBookmarks(loading.signal);
    expect(named).toHaveBeenCalledWith("chapter");
    expect(index).toHaveBeenCalledWith(reference);
    expect(chapter).toMatchObject({ title: "Chapter", page: 2 });
    expect(await chapter.children()).toMatchObject([{ title: "Section", page: 3 }]);
    loading.abort();
    await expect(chapter.children()).rejects.toThrow();
    adapter.destroy();
  });

  it("captures valid PNG crops from the rendered page canvas for text selections and region boxes", async () => {
    const captures = installFakeOffscreenCanvas();
    const adapter = new OwnedPdfSurfaceAdapter({
      createElement: (tag) => new FakeElement(tag) as unknown as HTMLElementTagNameMap[typeof tag],
      loadPdfLibrary: async () => fakePdfJs([], [fakePdfPage(300, 400, "text capture"), fakePdfPage(300, 400, "region capture")]),
      scale: 1
    });
    await adapter.mount(new FakeElement("div") as unknown as HTMLElement, {
      path: "paper.pdf",
      hash: "hash",
      bytes: new Uint8Array([1]).buffer
    });

    const textCapture = await adapter.normalizeSelection({
      type: "text",
      page: 1,
      selectedText: "capture me",
      rects: [
        { left: 10.2, top: 20.8, width: 30.1, height: 10.2 },
        { left: 14, top: 36, width: 40, height: 9 }
      ]
    });
    const regionCapture = await adapter.normalizeSelection({
      type: "region",
      page: 2,
      rect: { left: 100.4, top: 120.1, width: 50.2, height: 60.8 },
      imagePng: new Uint8Array([1, 2, 3])
    });

    expect([...textCapture.imagePng.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect([...regionCapture.imagePng.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(textCapture.imagePng).not.toEqual(regionCapture.imagePng);
    expect(adapter.getPageDescriptor(2).element.querySelector("canvas")).toBeNull();
    expect(captures.map((capture) => capture.crop)).toEqual([
      { sx: 10, sy: 20, sw: 44, sh: 25, dw: 44, dh: 25 },
      { sx: 100, sy: 120, sw: 51, sh: 61, dw: 51, dh: 61 }
    ]);
  });

  it("positions text spans with the same pdf.js viewport transform used by canvas rendering, including rotation and crop", async () => {
    const adapter = new OwnedPdfSurfaceAdapter({
      createElement: (tag) => new FakeElement(tag) as unknown as HTMLElementTagNameMap[typeof tag],
      loadPdfLibrary: async () => fakePdfJs([], [
        fakePdfPage(450, 600, "rotated text", {
          rotation: 90,
          scale: 1.5,
          viewBox: [12, 18, 572, 718],
          transform: [0, 1.5, 1.5, 0, 5, 7]
        })
      ])
    });
    const [page] = await adapter.mount(new FakeElement("div") as unknown as HTMLElement, {
      path: "paper.pdf",
      hash: "hash",
      bytes: new Uint8Array([1]).buffer
    });

    const span = (page.textLayer as unknown as FakeElement).querySelector("[data-testid='pdf-agent-text-run']")!;
    expect(span.style.getPropertyValue("left")).toBe("50px");
    expect(span.style.getPropertyValue("top")).toBe("37px");
    expect(span.style.getPropertyValue("width")).toBe("75px");
    expect(span.style.getPropertyValue("height")).toBe("18px");
    expect(page.transform).toMatchObject({
      zoom: 1.5,
      rotationDegrees: 90,
      cropBox: { left: 12, top: 18, width: 560, height: 700 }
    });
  });

  it("starts text capture and publishes the capturing indicator in the mouseup event", async () => {
    installFakeDomGlobals();
    const fs = new InMemoryVaultFileSystem();
    const root = pageTree(1);
    const statuses: PdfWorkbenchState["status"][] = [];
    const surface = new DelayedSurface();
    const controller = new PdfWorkbenchController({
      fs,
      settings: DEFAULT_SETTINGS,
      surface,
      onStateChange: (state) => statuses.push(state.status)
    });
    const interactions = new PdfWorkbenchInteractions({
      root: root.reader as unknown as HTMLElement,
      controller,
      requestFrame: () => {
        throw new Error("text capture must begin before the next frame");
      },
      getSelection: () => fakeSelection(root.text, [{ left: 20, top: 30, width: 80, height: 12 } as unknown as DOMRect], "selected text")
    });
    interactions.bind();

    root.reader.dispatch("mouseup", { target: root.text, button: 0 });

    expect(statuses[0]).toBe("capturing");
    expect(surface.selections[0]).toMatchObject({ type: "text", page: 1, selectedText: "selected text" });
  });

  it("captures each selected text fragment once when a browser range includes both span and glyph bounds", () => {
    installFakeDomGlobals();
    const { reader, text } = pageTree(1);
    const capture = vi.fn().mockResolvedValue(undefined);
    const span = { left: 30, top: 40, width: 80, height: 14 };
    const bold = { left: 112, top: 40, width: 40, height: 14 };
    const nextLine = { left: 30, top: 55, width: 90, height: 14 };
    const bounds = [
      { ...span, top: 42, height: 10 }, span, { ...span },
      bold, { ...bold, top: 42, height: 10 }, nextLine
    ] as DOMRect[];
    const interactions = new PdfWorkbenchInteractions({
      root: reader as unknown as HTMLElement,
      controller: { showCapturing: vi.fn(), capture },
      getSelection: () => fakeSelection(text, bounds, "selected text across two lines")
    });
    interactions.bind();

    reader.dispatch("mouseup", { target: text, button: 0 });

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({
      rects: [
        { left: 20, top: 20, width: 80, height: 14 },
        { left: 102, top: 20, width: 40, height: 14 },
        { left: 20, top: 35, width: 90, height: 14 }
      ]
    }), undefined);
  });

  it("uses U and H to mark a cursor selection or switch tools when there is no selection in this reader", () => {
    installFakeDomGlobals();
    const { reader, text } = pageTree(1);
    const other = pageTree(2);
    const capture = vi.fn().mockResolvedValue(undefined);
    const rects = [{ left: 30, top: 40, width: 60, height: 20 } as DOMRect];
    let selection: Selection | null = fakeSelection(text, rects, "reading focus");
    const interactions = new PdfWorkbenchInteractions({
      root: reader as unknown as HTMLElement,
      controller: { showCapturing: vi.fn(), capture },
      getSelection: () => selection
    });
    const underline = { click: vi.fn(() => interactions.setTextMode("select")) };
    const highlight = { click: vi.fn(() => interactions.setTextMode("select")) };
    const cursor = { click: vi.fn(() => interactions.setTextMode("cursor")) };
    const view = Object.assign(Object.create(PdfWorkbenchView.prototype), {
      app: { workspace: { getActiveViewOfType: () => view } },
      controller: {},
      interactions,
      textMark: { style: "highlight", color: "#258563" },
      plugin: { settings: DEFAULT_SETTINGS },
      hotkeyButtons: new Map([["underline", underline], ["highlight", highlight], ["cursor", cursor]])
    });
    const press = (key: string) => Reflect.apply(PdfWorkbenchView.prototype["onWorkbenchHotkey"], view, [{
      key, getModifierState: () => false, preventDefault() {}, stopPropagation() {}
    }]);
    interactions.bind();
    press("c");
    expect(cursor.click).toHaveBeenCalledOnce();
    reader.dispatch("mouseup", { target: text, button: 0 });
    expect(capture).not.toHaveBeenCalled();
    expect(selection.removeAllRanges).not.toHaveBeenCalled();

    press("u");
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({ page: 1, selectedText: "reading focus" }),
      { style: "underline", color: "#258563" });
    expect(selection.removeAllRanges).toHaveBeenCalledOnce();

    interactions.setPanMode(true);
    interactions.setPanMode(false);
    expect(interactions.mode).toBe("cursor");
    selection = null;
    press("h");
    expect(highlight.click).toHaveBeenCalledOnce();
    expect(interactions.mode).toBe("select");

    press("c");
    press("u");
    expect(underline.click).toHaveBeenCalledOnce();
    expect(interactions.mode).toBe("select");

    press("c");
    selection = fakeSelection(other.text, rects, "other reader");
    press("h");
    expect(highlight.click).toHaveBeenCalledTimes(2);
    expect(interactions.mode).toBe("select");
    expect(selection.removeAllRanges).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledTimes(1);

    press("c");
    selection = fakeSelection(text, rects, "second selection");
    reader.dispatch("mouseup", { target: text, button: 0 });
    press("h");
    expect(capture).toHaveBeenLastCalledWith(expect.objectContaining({ selectedText: "second selection" }),
      { style: "highlight", color: "#258563" });
    expect(highlight.click).toHaveBeenCalledTimes(2);
    expect(interactions.mode).toBe("cursor");
  });

  it("keeps a text selection that overlaps an existing PDF annotation available to copy", () => {
    installFakeDomGlobals();
    const { reader, page, text } = pageTree(1);
    const overlay = new FakeElement("button");
    overlay.dataset.annotationId = "existing";
    overlay.getBoundingClientRect = () => ({ left: 30, right: 90, top: 40, bottom: 60 }) as DOMRect;
    page.append(overlay);
    const selection = fakeSelection(text, [{ left: 20, right: 65, top: 44, bottom: 55, width: 45, height: 11 } as DOMRect], "marked text");
    const capture = vi.fn();
    const interactions = new PdfWorkbenchInteractions({
      root: reader as unknown as HTMLElement,
      controller: { showCapturing: vi.fn(), capture },
      getSelection: () => selection
    });
    interactions.bind();

    reader.dispatch("mouseup", { target: text, button: 0 });

    expect(selection.removeAllRanges).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });

  it("captures pointer and keyboard region boxes", async () => {
    installFakeDomGlobals();
    const root = pageTree(2);
    const captured: PdfCaptureSelection[] = [];
    const onRegionPreview = vi.fn();
    const interactions = new PdfWorkbenchInteractions({
      root: root.reader as unknown as HTMLElement,
      onRegionPreview,
      controller: {
        showCapturing: vi.fn(),
        capture: (selection) => {
          captured.push(selection);
          return Promise.resolve();
        }
      },
      requestFrame: (callback) => {
        callback(0);
        return 0;
      }
    });
    interactions.bind();
    interactions.setRegionMode(true);

    root.reader.dispatch("pointerdown", pointer(root.page, 30, 40));
    root.reader.dispatch("pointermove", pointer(root.page, 130, 90));
    expect(onRegionPreview).toHaveBeenLastCalledWith({ page: 2, rect: { left: 20, top: 20, width: 100, height: 50 } });
    root.reader.dispatch("pointerup", pointer(root.page, 130, 90));
    expect(onRegionPreview).toHaveBeenLastCalledWith(null);
    interactions.setRegionMode(true);
    root.reader.dispatch("keydown", key("ArrowRight"));
    root.reader.dispatch("keydown", key("ArrowDown", true));
    expect(onRegionPreview).toHaveBeenLastCalledWith({ page: 2, rect: { left: 24, top: 24, width: 84, height: 76 } });
    root.reader.dispatch("keydown", key("Enter"));

    interactions.setRegionMode(true);
    root.reader.dispatch("pointerdown", pointer(root.page, 130, 90));
    root.reader.dispatch("pointermove", pointer(root.page, 30, 40));
    expect(onRegionPreview).toHaveBeenLastCalledWith({ page: 2, rect: { left: 20, top: 20, width: 100, height: 50 } });
    root.reader.dispatch("keydown", key("Escape"));
    expect(onRegionPreview).toHaveBeenLastCalledWith(null);
    expect(captured).toHaveLength(2);

    expect(captured[0]).toMatchObject({ type: "region", page: 2, rect: { left: 20, top: 20, width: 100, height: 50 } });
    expect(captured[1]).toMatchObject({ type: "region", page: 2, rect: { left: 24, top: 24, width: 84, height: 76 } });
  });

  it("converts zoomed text and region geometry to canvas coordinates and pans without capturing", () => {
    installFakeDomGlobals();
    const { reader, page, text } = pageTree(1);
    page.style.width = "100px";
    page.width = 200;
    const capture = vi.fn().mockResolvedValue(undefined);
    const interactions = new PdfWorkbenchInteractions({
      root: reader as unknown as HTMLElement,
      controller: { showCapturing: vi.fn(), capture },
      requestFrame: (callback) => { callback(0); return 0; },
      getSelection: () => fakeSelection(text, [{ left: 30, top: 40, width: 60, height: 20 } as DOMRect], "zoomed text")
    });
    interactions.bind();

    reader.dispatch("mouseup", { target: text, button: 0 });
    expect(capture).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "text", rects: [{ left: 10, top: 10, width: 30, height: 10 }]
    }), undefined);

    interactions.setRegionMode(true);
    reader.dispatch("pointerdown", pointer(page, 30, 40));
    reader.dispatch("pointerup", pointer(page, 230, 110));
    expect(capture).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "region", rect: { left: 10, top: 10, width: 90, height: 35 }
    }));

    interactions.setPanMode(true);
    reader.scrollLeft = 90;
    reader.scrollTop = 110;
    reader.dispatch("pointerdown", pointer(page, 140, 130));
    reader.dispatch("pointermove", pointer(page, 100, 80));
    reader.dispatch("pointerup", pointer(page, 100, 80));
    reader.dispatch("mouseup", { target: text, button: 0 });
    expect([reader.scrollLeft, reader.scrollTop]).toEqual([130, 160]);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(reader.dataset.pdfAgentRegionMode).toBe("false");
  });

  it("tracks page visibility from the reader's scroll and releases hidden readers", () => {
    const root = new FakeElement("div");
    const page1 = new FakeElement("section");
    page1.dataset.pdfAgentPage = "1";
    const page2 = new FakeElement("section");
    page2.dataset.pdfAgentPage = "2";
    root.append(page1, page2);
    let scroll = 0;
    let height = 400;
    root.getBoundingClientRect = () => ({ top: 0, bottom: height, height }) as DOMRect;
    page1.getBoundingClientRect = () => ({ top: -scroll, bottom: 600 - scroll }) as DOMRect;
    page2.getBoundingClientRect = () => ({ top: 620 - scroll, bottom: 1220 - scroll }) as DOMRect;
    const visible: number[][] = [];
    const current: Array<number | undefined> = [];
    const tracker = new VisiblePageTracker({
      root: root as unknown as HTMLElement,
      onVisiblePagesChange: (pages) => visible.push([...pages].sort()),
      onCurrentPageChange: (page) => current.push(page)
    });

    tracker.observe();
    scroll = 450;
    tracker.update();
    scroll = 800;
    tracker.update();
    tracker.update();
    height = 0;
    tracker.update();
    tracker.disconnect();
    tracker.update();

    expect(visible).toEqual([[1], [1, 2], [2], []]);
    expect(current).toEqual([1, 2, undefined]);
  });

  it("computes page-local overlay geometry from canonical coordinates", () => {
    const transform: ViewportTransform = {
      zoom: 2,
      rotationDegrees: 0,
      pageBox: { width: 100, height: 200 },
      cropBox: { left: 0, top: 0, width: 100, height: 200 }
    };

    expect(denormalizeToViewportRect({ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }, transform)).toEqual({
      left: 20,
      top: 80,
      width: 60,
      height: 40
    });
  });

  it("navigates notes to the matching annotation anchor on a page with multiple annotations", async () => {
    const adapter = new OwnedPdfSurfaceAdapter({
      createElement: (tag) => new FakeElement(tag) as unknown as HTMLElementTagNameMap[typeof tag],
      loadPdfLibrary: async () => fakePdfJs([], [fakePdfPage(300, 400, "page")]),
      scale: 1
    });
    const container = new FakeElement("div") as unknown as HTMLElement;
    const [page] = await adapter.mount(container, {
      path: "paper.pdf",
      hash: "hash",
      bytes: new Uint8Array([1]).buffer
    });
    const first = new FakeElement("button");
    first.dataset.testid = "pdf-agent-overlay";
    first.style.setProperty("--left", "30px");
    first.style.setProperty("--top", "40px");
    first.style.setProperty("--width", "30px");
    first.style.setProperty("--height", "40px");
    const second = new FakeElement("button");
    second.dataset.testid = "pdf-agent-overlay";
    second.style.setProperty("--left", "150px");
    second.style.setProperty("--top", "100px");
    second.style.setProperty("--width", "30px");
    second.style.setProperty("--height", "40px");
    (page.overlayLayer as unknown as FakeElement).append(first, second);

    await adapter.navigateTo(1, [{ left: 0.5, top: 0.25, width: 0.1, height: 0.1 }]);

    expect(first.scrollCalls).toEqual([]);
    expect(second.scrollCalls).toEqual([{ block: "center", inline: "center" }]);
    expect(second.focusCalls).toEqual([{ preventScroll: true }]);
    expect(second.style.getPropertyValue("--left")).toBe("150px");
    expect(second.style.getPropertyValue("--top")).toBe("100px");
  });
});

class DelayedSurface implements PdfSurfaceAdapter {
  readonly kind = "owned" as const;
  readonly nativeEnabled = false;
  readonly selections: PdfCaptureSelection[] = [];
  private readonly transform: ViewportTransform = {
    zoom: 1,
    rotationDegrees: 0,
    pageBox: { width: 200, height: 200 },
    cropBox: { left: 0, top: 0, width: 200, height: 200 }
  };

  mount(): Promise<readonly []> {
    return Promise.resolve([]);
  }

  getPageTransform(): ViewportTransform {
    return this.transform;
  }

  getPageDescriptor() {
    return {
      page: 1,
      label: "Page 1",
      transform: this.transform,
      element: {} as HTMLElement,
      textLayer: {} as HTMLElement,
      overlayLayer: {} as HTMLElement
    };
  }

  async normalizeSelection(selection: PdfCaptureSelection) {
    this.selections.push(selection);
    return {
      pdfPath: "paper.pdf",
      pdfHash: "hash",
      page: selection.page,
      type: selection.type,
      rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.1 }],
      selectedText: selection.type === "text" ? selection.selectedText : undefined,
      imagePng: new Uint8Array([1])
    };
  }

  navigateTo(): Promise<void> {
    return Promise.resolve();
  }

  destroy(): void {
    return;
  }
}

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style = new FakeStyle();
  readonly listeners = new Map<string, Array<(event: any) => void>>();
  readonly scrollCalls: unknown[] = [];
  readonly focusCalls: unknown[] = [];
  textContent = "";
  className = "";
  parentElement: FakeElement | null = null;
  tabIndex = 0;
  width = 0;
  height = 0;
  scrollLeft = 0;
  scrollTop = 0;
  setPointerCapture = vi.fn();
  hasPointerCapture = vi.fn().mockReturnValue(false);
  releasePointerCapture = vi.fn();

  constructor(readonly tagName: string) {}

  append(...children: FakeElement[]): void {
    children.forEach((child) => {
      child.parentElement = this;
      this.children.push(child);
    });
  }

  appendChild(child: FakeElement): FakeElement {
    this.append(child);
    return child;
  }

  prepend(child: FakeElement): void {
    child.parentElement = this;
    this.children.unshift(child);
  }

  replaceChildren(...children: FakeElement[]): void {
    this.children.length = 0;
    this.append(...children);
  }

  setAttribute(name: string, value: string): void {
    if (name === "data-testid") {
      this.dataset.testid = value;
    }
  }

  getContext(): CanvasRenderingContext2D {
    return { drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
  }

  getBoundingClientRect(): DOMRect {
    return { left: 10, top: 20, width: this.width || 200, height: this.height || 200 } as DOMRect;
  }

  scrollIntoView(options?: unknown): void {
    this.scrollCalls.push(options);
  }

  focus(options?: unknown): void {
    this.focusCalls.push(options);
  }

  remove(): void {
    if (!this.parentElement) {
      return;
    }
    this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
    this.parentElement = null;
  }

  addEventListener(type: string, listener: (event: any) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener(type: string, listener: (event: any) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener));
  }

  dispatch(type: string, event: Record<string, unknown>): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ preventDefault: vi.fn(), ...event });
    }
  }

  closest(selector: string): FakeElement | null {
    if (selector === "[data-pdf-agent-page]" && this.dataset.pdfAgentPage) {
      return this;
    }
    return this.parentElement?.closest(selector) ?? null;
  }

  contains(node: FakeElement): boolean {
    return node === this || this.children.some((child) => child.contains(node));
  }

  querySelectorAll(selector: string): FakeElement[] {
    const matches: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (matchesSelector(node, selector)) {
        matches.push(node);
      }
      node.children.forEach(visit);
    };
    this.children.forEach(visit);
    return matches;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeStyle {
  readonly values = new Map<string, string>();
  set width(value: string) { this.values.set("width", value); }
  set height(value: string) { this.values.set("height", value); }
  set aspectRatio(value: string) { this.values.set("aspect-ratio", value); }
  set left(value: string) { this.values.set("left", value); }
  set top(value: string) { this.values.set("top", value); }
  set position(value: string) { this.values.set("position", value); }
  set opacity(value: string) { this.values.set("opacity", value); }
  set pointerEvents(value: string) { this.values.set("pointer-events", value); }
  get left(): string { return this.values.get("left") ?? ""; }
  get top(): string { return this.values.get("top") ?? ""; }
  get width(): string { return this.values.get("width") ?? ""; }
  get height(): string { return this.values.get("height") ?? ""; }
  setProperty(name: string, value: string): void { this.values.set(name, value); }
  getPropertyValue(name: string): string { return this.values.get(name) ?? ""; }
}

function fakePdfJs(calls: string[], pages: readonly ReturnType<typeof fakePdfPage>[]) {
  currentCalls = calls;
  return {
    getDocument: ({ data }: { readonly data: Uint8Array }) => {
      calls.push(`getDocument:${data.length}`);
      return {
        destroy: async () => { calls.push("destroy"); },
        promise: Promise.resolve({
          numPages: pages.length,
          getPage: async (pageNumber: number) => {
            calls.push(`getPage:${pageNumber}`);
            return pages[pageNumber - 1];
          }
        })
      };
    }
  };
}

function fakePdfPage(width: number, height: number, text: string, viewportOverrides: Record<string, unknown> = {}) {
  return {
    getViewport: ({ scale }: { readonly scale: number }) => ({
      width: width * scale,
      height: height * scale,
      rotation: 0,
      scale,
      transform: [scale, 0, 0, scale, 0, 0],
      viewBox: [0, 0, width, height],
      ...viewportOverrides
    }),
    render: ({ viewport }: { readonly viewport: { readonly width: number; readonly height: number } }) => {
      return {
        promise: Promise.resolve().then(() => {
          // Recording inside the promise proves mount awaits canvas rendering.
          currentCalls?.push(`render:${viewport.width}x${viewport.height}`);
        })
      };
    },
    getTextContent: async () => {
      currentCalls?.push(`text:${text}`);
      return { items: [{ str: text, width: 5, height: 1, transform: [10, 0, 0, 12, 20, 30] }] };
    }
  };
}

let currentCalls: string[] | null = null;

function pageTree(pageNumber: number) {
  const reader = new FakeElement("main");
  const page = new FakeElement("section");
  page.dataset.pdfAgentPage = String(pageNumber);
  const text = new FakeElement("span");
  page.append(text);
  reader.append(page);
  return { reader, page, text };
}

function fakeSelection(target: FakeElement, rects: readonly DOMRect[], text: string): Selection {
  return {
    isCollapsed: false,
    rangeCount: 1,
    removeAllRanges: vi.fn(),
    toString: () => text,
    getRangeAt: () => ({
      commonAncestorContainer: target,
      getClientRects: () => rects
    })
  } as unknown as Selection;
}

function pointer(target: FakeElement, clientX: number, clientY: number) {
  return { target, clientX, clientY, button: 0, pointerId: 1 };
}

function key(keyValue: string, shiftKey = false) {
  return { key: keyValue, shiftKey };
}

function matchesSelector(node: FakeElement, selector: string): boolean {
  if (selector === "button.pdf-agent-overlay[data-annotation-id]") {
    return node.tagName === "button" && Boolean(node.dataset.annotationId);
  }
  if (selector === "canvas") {
    return node.tagName === "canvas";
  }
  if (selector.includes(",")) {
    return selector.split(",").some((part) => matchesSelector(node, part.trim()));
  }
  const testId = selector.match(/\[data-testid='([^']+)'\]/)?.[1];
  if (testId) {
    return node.dataset.testid === testId;
  }
  if (selector === "[data-pdf-agent-anchor]") {
    return Boolean(node.dataset.pdfAgentAnchor);
  }
  if (selector === "[data-pdf-agent-page]") {
    return Boolean(node.dataset.pdfAgentPage);
  }
  const page = selector.match(/\[data-pdf-agent-page="([^"]+)"\]/)?.[1];
  if (page) {
    return node.dataset.pdfAgentPage === page;
  }
  return false;
}

function installFakeDomGlobals(): void {
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLElement", FakeElement);
}

function installFakeOffscreenCanvas(): Array<{ readonly crop: { readonly sx: number; readonly sy: number; readonly sw: number; readonly sh: number; readonly dw: number; readonly dh: number } }> {
  const captures: Array<{ crop: { sx: number; sy: number; sw: number; sh: number; dw: number; dh: number } }> = [];
  vi.stubGlobal("OffscreenCanvas", class {
    constructor(readonly width: number, readonly height: number) {}

    getContext(): Pick<CanvasRenderingContext2D, "drawImage"> {
      return {
        drawImage: (_source: unknown, sx: number, sy: number, sw: number, sh: number, _dx: number, _dy: number, dw: number, dh: number) => {
          captures.push({ crop: { sx, sy, sw, sh, dw, dh } });
        }
      } as Pick<CanvasRenderingContext2D, "drawImage">;
    }

    async convertToBlob(): Promise<Blob> {
      const crop = captures.at(-1)?.crop;
      const body = crop ? [crop.sx, crop.sy, crop.sw, crop.sh] : [this.width, this.height, 0, 0];
      return new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...body])], { type: "image/png" });
    }
  });
  return captures;
}
