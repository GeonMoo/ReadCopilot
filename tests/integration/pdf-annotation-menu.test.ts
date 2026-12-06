import { afterEach, expect, it, vi } from "vitest";
import { PdfWorkbenchView } from "../../src/views/pdf-workbench-view";

class TestMenuItem {
  title = "";
  disabled = false;
  click?: () => void;

  setTitle(title: string) { this.title = title; return this; }
  setIcon() { return this; }
  setDisabled(disabled: boolean) { this.disabled = disabled; return this; }
  setChecked() { return this; }
  setIsLabel() { return this; }
  onClick(click: () => void) { this.click = click; return this; }
}

const menuItems: TestMenuItem[] = [];
vi.mock("obsidian", async (importOriginal) => ({
  ...await importOriginal<typeof import("obsidian")>(),
  setIcon: vi.fn(),
  Menu: { forEvent: () => ({
    setUseNativeMenu() { return this; },
    onHide() {},
    showAtMouseEvent() {},
    addSeparator() {},
    addItem(build: (item: TestMenuItem) => void) {
      const item = new TestMenuItem();
      build(item);
      menuItems.push(item);
    }
  }) }
}));

afterEach(() => vi.unstubAllGlobals());

it("shows and expands clipped sidebar previews without changing annotation navigation", () => {
  const observed: SidebarElement[] = [];
  let measure = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(update: (entries: { target: SidebarElement }[]) => void) {
      measure = () => update(observed.map((target) => ({ target })));
    }
    observe(target: SidebarElement) { observed.push(target); }
  });
  const notes = new SidebarElement("aside");
  const getResourcePath = vi.fn((path: string) => "app://vault/" + path);
  const navigateTo = vi.fn().mockResolvedValue(undefined);
  const view = Object.assign(Object.create(PdfWorkbenchView.prototype), {
    app: { vault: { adapter: { getResourcePath } } },
    plugin: { settings: { annotationsRoot: "PDF Notes" } },
    notes, controller: { navigateTo }, searchQuery: "", filterSelect: { value: "" },
    surface: { kind: "owned" }, loadingIndicators: new Map(), expandedNoteSources: new Set(), updateAnalysisLoading() {}, renderConclusion() {}
  });
  Reflect.apply(PdfWorkbenchView.prototype["renderNotes"], view, [[
    { annotationId: "region-id", page: 14, type: "region", status: "COMPLETE", analysisMarkdown: "**一句话摘要：** 该区域展示混合生成。\n\n解释。" },
    { annotationId: "text-id", page: 14, type: "text", selectedText: "A quote", status: "PERSISTED" }
  ], "hash"]);

  const [, region, text] = notes.children[0].children;
  const [summary, regionPreview, toggle] = region.children;
  expect(summary.textContent).toBe("该区域展示混合生成。");
  expect(summary.tag).toBe("p");
  const regionLink = regionPreview.children[0];
  const image = regionLink.children.find(({ tag }) => tag === "img");
  expect(image?.src).toBe("app://vault/PDF Notes/hash/annotations/region-id/capture.png");
  expect(image?.attributes.loading).toBe("lazy");
  expect(regionLink.attributes["aria-label"]).toBe("Page 14: Region");
  const [textPreview, shortToggle] = text.children;
  expect(textPreview.children[0].children.some(({ tag }) => tag === "img")).toBe(false);
  expect(getResourcePath).toHaveBeenCalledOnce();
  regionLink.events.get("click")?.();
  regionLink.offsetHeight = 450;
  regionPreview.clientHeight = 200;
  measure();
  expect(shortToggle.hidden).toBe(true);
  expect(toggle.hidden).toBe(false);
  expect(toggle.attributes["aria-expanded"]).toBe("false");
  toggle.events.get("click")?.();
  expect(toggle.attributes["aria-expanded"]).toBe("true");
  expect(regionPreview.classes.has("is-expanded")).toBe(true);
  toggle.events.get("click")?.();
  expect(toggle.attributes["aria-expanded"]).toBe("false");
  expect(navigateTo.mock.calls).toEqual([["region-id"]]);
});

class SidebarElement {
  readonly children: SidebarElement[] = [];
  readonly dataset = {};
  readonly classes = new Set<string>();
  readonly classList = {
    add: (name: string) => this.classes.add(name),
    toggle: (name: string, enabled: boolean) => enabled ? this.classes.add(name) : this.classes.delete(name)
  };
  readonly style = { setProperty() {} };
  readonly events = new Map<string, () => void>();
  readonly attributes: Record<string, string>;
  textContent: string;
  hidden = false;
  offsetHeight = 36;
  clientHeight = 36;
  src = "";

  constructor(readonly tag: string, options?: { text?: string; attr?: Record<string, string> }) {
    this.attributes = options?.attr ?? {};
    this.textContent = options?.text ?? "";
  }

  replaceChildren() { this.children.length = 0; }
  createEl(tag: string, options?: { text?: string; attr?: Record<string, string> }) {
    const child = new SidebarElement(tag, options);
    this.children.push(child);
    return child;
  }
  createDiv() { return this.createEl("div"); }
  createSpan(options?: { text?: string }) { return this.createEl("span", options); }
  querySelectorAll() { return []; }
  setText(value: string) { this.textContent = value; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  addEventListener(name: string, listener: () => void) { this.events.set(name, listener); }
}

it("copies a text annotation verbatim and supplies its saved PNG to the clipboard", async () => {
  class TestClipboardItem {
    constructor(readonly content: Record<string, Promise<Blob>>) {}
  }
  vi.stubGlobal("ClipboardItem", TestClipboardItem);
  const selectedText = "first line\nsecond line";
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY7sAAAAASUVORK5CYII=", "base64")).buffer;
  let finishRead!: (bytes: ArrayBuffer) => void;
  const readBinary = vi.fn(() => new Promise<ArrayBuffer>((resolve) => { finishRead = resolve; }));
  const clipboard = {
    writeText: vi.fn(async (_text: string) => {}),
    write: vi.fn(async ([_item]: TestClipboardItem[]) => {})
  };
  const file = { path: "PDF Notes/hash/annotations/id/analysis/analysis.md" };
  const getFileByPath = vi.fn(() => file);
  const openFile = vi.fn().mockResolvedValue(undefined);

  const [text, image, conclusion, edit, chat] = openMenu("owned", selectedText, "Complete conclusion");
  expect([text.title, image.title, conclusion.title, edit.title, chat.title]).toEqual(["Copy text", "Copy image", "Add to conclusion", "Edit conclusion", "Chat with this"]);
  expect(edit.disabled).toBe(false);
  edit.click?.();
  expect(getFileByPath).toHaveBeenCalledWith(file.path);
  expect(openFile).toHaveBeenCalledWith(file, { active: true, state: { mode: "source" } });
  text.click?.();
  expect(clipboard.writeText).toHaveBeenCalledWith(selectedText);
  image.click?.();
  expect(readBinary).toHaveBeenCalledWith("PDF Notes/hash/annotations/id/capture.png");
  const [[item]] = clipboard.write.mock.calls[0];
  finishRead(png);
  const blob = await item.content["image/png"];
  expect(blob.type).toBe("image/png");
  expect(await blob.arrayBuffer()).toEqual(png);

  const [regionText, regionImage, , regionEdit] = openMenu("owned");
  expect([regionText.disabled, regionImage.disabled]).toEqual([true, false]);
  expect(regionEdit.disabled).toBe(true);
  const [documentText, documentImage] = openMenu("document", selectedText);
  expect([documentText.disabled, documentImage.disabled]).toEqual([false, true]);

  for (const mode of ["cursor", "pan"] as const) {
    expect(openMenu("owned", selectedText, "Complete conclusion", mode).map(({ title }) => title))
      .toContain("Change annotation color");
  }

  function openMenu(kind: "owned" | "document", text?: string, analysisMarkdown?: string, mode?: "cursor" | "pan") {
    menuItems.length = 0;
    vi.stubGlobal("Element", class {});
    const overlay = {
      dataset: { annotationId: "id" },
      getBoundingClientRect: () => ({ left: 20, top: 25, right: 70, bottom: 40 }),
      ownerDocument: {
        defaultView: { navigator: { clipboard } },
        createDocumentFragment: () => ({ createSpan: () => ({ style: { setProperty() {} } }) })
      }
    };
    const view = Object.assign(Object.create(PdfWorkbenchView.prototype), {
      annotationMenu: null,
      app: { vault: { getFileByPath }, workspace: { getLeaf: () => ({ openFile }) } },
      controller: { getState: () => ({ pdfHash: "hash", annotations: [{ annotationId: "id", type: text ? "text" : "region", selectedText: text, analysisMarkdown }] }) },
      plugin: { settings: { annotationsRoot: "PDF Notes" }, vaultFileSystem: { readBinary } },
      surface: { kind }
    });
    Reflect.apply(PdfWorkbenchView.prototype["openAnnotationMenu"], view, [{
      button: 2,
      clientX: 30,
      clientY: 32,
      targetNode: {
        instanceOf: () => true,
        closest(selector: string) {
          if (!mode) return overlay;
          if (selector === "[data-pdf-agent-page]") return { querySelectorAll: () => [overlay] };
          if (mode === "cursor" && (selector === ".pdf-agent-text-layer" || selector.includes("cursor-mode"))) return this;
          return null;
        }
      },
      preventDefault() {},
      stopPropagation() {}
    }]);
    return menuItems;
  }
});
