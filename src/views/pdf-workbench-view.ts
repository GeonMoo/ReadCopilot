import { ButtonComponent, Component, DropdownComponent, ItemView, MarkdownRenderer, Menu, Modal, Notice, SearchComponent, setIcon, TFile, type HoverParent, type HoverPopover, type WorkspaceLeaf } from "obsidian";
import { AgentOrchestrator } from "../analysis/agent-orchestrator";
import { askAboutAnnotation } from "../analysis/annotation-chat";
import { splitConclusion } from "../analysis/conclusion-appendix";
import type PdfContextualAnnotationPlugin from "../main";
import { OwnedPdfSurfaceAdapter } from "../integration/pdf/owned-pdf-view";
import { PDF_WORKBENCH_VIEW_TYPE } from "../integration/pdf/pdf-surface-adapter";
import { PdfWorkbenchController, type PdfWorkbenchState } from "./pdf-workbench-controller";
import { denormalizeToViewportRect, distinctTextRects, type ViewportRect } from "../domain/coordinates";
import { DEFAULT_TEXT_MARK, type TextMark } from "../domain/annotation";
import { annotationColor, annotationSearchPattern, highlightSearchMatches, matchesConclusion, matchingAnnotations } from "./annotation-search";
import { normalizeConclusionMath } from "./conclusion-markdown";
import { createAnnotationChatModal, type ChatTurn } from "./annotation-chat-modal";
import { measureTextRange, PdfWorkbenchInteractions, VisiblePageTracker } from "./pdf-workbench-interactions";
import type { PdfPageDescriptor } from "../integration/pdf/pdf-surface-adapter";
import type { WorkbenchAnnotationViewModel } from "./pdf-workbench-controller";
import { analysisArtifactDirectory, joinVaultPath } from "../storage/vault-paths";
import type { AnalysisQueueRecord } from "../queue/queue-record";

const MARK_COLORS = [
  ["Amber", DEFAULT_TEXT_MARK.color],
  ["Coral", "#d64c58"],
  ["Green", "#258563"],
  ["Blue", "#417bd2"],
  ["Violet", "#9257c5"]
] as const;

interface AnnotationConclusion {
  readonly block: HTMLElement;
  readonly details: HTMLDetailsElement;
  readonly article: HTMLElement;
  readonly actions: HTMLFieldSetElement;
  readonly component: Component;
  readonly markdown: string;
  query: RegExp | null;
  openBeforeSearch: boolean;
}

export class PdfWorkbenchView extends ItemView implements HoverParent {
  hoverPopover: HoverPopover | null = null;
  private controller: PdfWorkbenchController | null = null;
  private surface = new OwnedPdfSurfaceAdapter();
  private interactions: PdfWorkbenchInteractions | null = null;
  private visibility: VisiblePageTracker | null = null;
  private readonly legacyAnchors = new Map<string, readonly ViewportRect[]>();
  private readonly root = document.createElement("div");
  private readonly pdfSurface = document.createElement("div");
  private readonly notes = document.createElement("aside");
  private readonly conclusions = new Map<string, AnnotationConclusion>();
  private readonly runningAnalyses = new Map<string, AnalysisQueueRecord>();
  private readonly loadingIndicators = new Map<string, { status: HTMLElement; elapsed: HTMLElement; retry?: HTMLElement }>();
  private loadingTimer: number | undefined;
  private searchQuery = "";
  private filterSelect!: HTMLSelectElement;
  private filterColors!: HTMLOptGroupElement;
  private readonly status = document.createElement("div");
  private readonly reader = this.containerEl.ownerDocument.createElement("main");
  private readonly zoomLabel = this.containerEl.ownerDocument.createElement("output");
  private zoomPercent = 100;
  private pageWidth = 0;
  private readerResize: ResizeObserver | null = null;
  private textMark = DEFAULT_TEXT_MARK;
  private annotationMenu: Menu | null = null;
  private annotationModal: Modal | null = null;
  private readonly annotationChats = new Map<string, ChatTurn[]>();

  constructor(leaf: WorkspaceLeaf, private readonly plugin: PdfContextualAnnotationPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return PDF_WORKBENCH_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "PDF Research Workbench";
  }

  async onOpen(): Promise<void> {
    this.root.className = "pdf-agent-workbench";
    this.root.dataset.testid = "pdf-agent-workbench";
    this.status.className = "pdf-agent-status";
    this.status.dataset.testid = "pdf-agent-status";
    this.status.setAttribute("role", "status");
    this.status.setAttribute("aria-live", "polite");
    this.pdfSurface.className = "pdf-agent-surface";
    this.pdfSurface.dataset.testid = "pdf-agent-surface";
    this.notes.className = "pdf-agent-notes";
    this.notes.dataset.testid = "pdf-agent-notes";
    this.textMark = this.plugin.settings.textMark;
    const readingPanel = this.root.createDiv("pdf-agent-reading-panel");
    const toolbar = readingPanel.createDiv({ cls: "pdf-agent-toolbar", attr: { role: "group", "aria-label": "PDF tools" } });
    const annotationTools = toolbar.createDiv({ cls: "pdf-agent-tool-group", attr: { role: "group", "aria-label": "Annotation tools" } });
    const regionMode = this.toolButton(annotationTools, "Region capture (R)", "scan", () => {
      const enabled = this.reader.dataset.pdfAgentRegionMode !== "true";
      this.interactions?.setRegionMode(enabled);
      if (enabled) {
        this.reader.focus({ preventScroll: true });
      }
    });
    regionMode.dataset.testid = "pdf-agent-region-mode";
    regionMode.setAttribute("aria-pressed", "false");
    this.addTextMarkTools(annotationTools);

    const zoomTools = toolbar.createDiv({ cls: "pdf-agent-tool-group", attr: { role: "group", "aria-label": "Zoom and pan" } });
    this.toolButton(zoomTools, "Zoom out", "zoom-out", () => this.setZoom(this.zoomPercent - 25)).dataset.testid = "pdf-agent-zoom-out";
    this.zoomLabel.className = "pdf-agent-zoom-label";
    this.zoomLabel.dataset.testid = "pdf-agent-zoom-level";
    this.zoomLabel.setAttribute("aria-label", "Zoom relative to fit width");
    this.zoomLabel.value = "100%";
    zoomTools.appendChild(this.zoomLabel);
    this.toolButton(zoomTools, "Zoom in", "zoom-in", () => this.setZoom(this.zoomPercent + 25)).dataset.testid = "pdf-agent-zoom-in";
    const fitWidth = this.toolButton(zoomTools, "Fit width", null, () => this.setZoom(100));
    fitWidth.dataset.testid = "pdf-agent-fit-width";
    const panMode = this.toolButton(zoomTools, "Drag to pan", "hand", () => {
      this.interactions?.setPanMode(this.reader.dataset.pdfAgentPanMode !== "true");
    });
    panMode.dataset.testid = "pdf-agent-pan-mode";
    panMode.setAttribute("aria-pressed", "false");

    this.reader.className = "pdf-agent-reader";
    this.reader.tabIndex = 0;
    this.reader.setAttribute("aria-label", "PDF reader");
    this.reader.append(this.pdfSurface);
    readingPanel.append(this.reader);
    const side = this.root.createEl("section");
    side.className = "pdf-agent-side";
    const sideLabel = side.createEl("span", { text: "PDF annotations" });
    sideLabel.hidden = true;
    sideLabel.id = `pdf-agent-side-${crypto.randomUUID()}`;
    side.setAttribute("aria-labelledby", sideLabel.id);
    const searchRow = side.createDiv("pdf-agent-search-row");
    const renderResults = () => {
      if (this.controller) {
        this.renderAnnotationResults(this.controller.getState());
      }
    };
    const search = new SearchComponent(searchRow.createDiv("pdf-agent-search"));
    const searchLabel = "Search annotations and conclusions";
    search.setPlaceholder(searchLabel).onChange((value) => {
      this.searchQuery = value.trim();
      renderResults();
    });
    search.inputEl.setAttribute("aria-label", searchLabel);
    search.inputEl.dataset.testid = "pdf-agent-annotation-search";
    const filter = new DropdownComponent(searchRow).addOption("", "All").onChange(renderResults);
    this.filterSelect = filter.selectEl;
    this.filterSelect.setAttribute("aria-label", "Filter annotations");
    const types = this.filterSelect.createEl("optgroup", { attr: { label: "Type" } });
    for (const [value, label] of [["underline", "Underline"], ["highlight", "Highlight"], ["capture", "Capture"]]) {
      types.createEl("option", { text: label, attr: { value } });
    }
    this.filterColors = this.filterSelect.createEl("optgroup", { attr: { label: "Color" } });
    side.append(this.status, this.notes);
    this.containerEl.empty();
    this.containerEl.appendChild(this.root);

    this.controller = new PdfWorkbenchController({
      fs: this.plugin.vaultFileSystem,
      settings: this.plugin.settings,
      surface: this.surface,
      processQueued: (annotationId) => new AgentOrchestrator({
        fs: this.plugin.vaultFileSystem,
        settings: this.plugin.settings,
        secrets: this.plugin.secrets,
        ownerId: "pdf-workbench",
        onAnalysisChange: (record, running) => this.setAnalysisLoading(record, running)
      }).processQueued(undefined, annotationId),
      onStateChange: (state) => {
        if (this.controller) {
          this.render(state);
        }
      }
    });
    let regionPreview: HTMLElement | undefined;
    this.interactions = new PdfWorkbenchInteractions({
      root: this.reader,
      onModeChange: (mode) => {
        regionMode.setAttribute("aria-pressed", String(mode === "region"));
        panMode.setAttribute("aria-pressed", String(mode === "pan"));
      },
      onRegionPreview: (preview) => {
        if (!preview) {
          regionPreview?.remove();
          regionPreview = undefined;
          return;
        }
        if (!regionPreview) {
          const page = this.surface.getPageDescriptor(preview.page);
          regionPreview = this.addOverlay(page, preview.rect, "region", this.textMark.color);
          regionPreview.classList.add("pdf-agent-region-preview");
        } else {
          positionOverlay(regionPreview, preview.rect);
        }
      },
      controller: {
        showCapturing: () => this.controller?.showCapturing(),
        capture: async (selection) => {
          const preview: HTMLElement[] = [];
          const clearPreview = () => preview.forEach((overlay) => overlay.remove());
          const mark = this.textMark;
          try {
            const page = this.surface.getPageDescriptor(selection.page);
            const style = selection.type === "text" ? mark.style : "region";
            const rects = selection.type === "text" ? selection.rects : [selection.rect];
            for (const rect of rects) {
              preview.push(this.addOverlay(page, rect, style, mark.color));
            }
            await this.controller?.capture(selection, mark, clearPreview);
          } catch (error) {
            this.controller?.showCaptureError(error);
          } finally {
            clearPreview();
          }
        }
      }
    });
    this.interactions.bind();
    this.readerResize = new ResizeObserver(() => {
      this.applyZoom();
      this.visibility?.update();
    });
    this.readerResize.observe(this.reader);
    this.visibility = new VisiblePageTracker({
      root: this.reader,
      onVisiblePagesChange: (visiblePages) => {
        void this.surface.setVisiblePages(visiblePages).catch(notifyWorkbenchFailure);
      }
    });
    this.registerDomEvent(this.reader, "scroll", () => this.visibility?.update(), { passive: true });
    this.registerDomEvent(this.pdfSurface, "click", (event) => this.openAnnotationMenu(event));
    this.render(this.controller.getState());
  }

  async openPdf(file: TFile): Promise<void> {
    if (!this.controller) {
      throw new Error("PDF workbench is not open");
    }
    this.annotationMenu?.hide();
    this.annotationModal?.close();
    this.visibility?.disconnect();
    const pages = await this.surface.mountVaultFile(this.pdfSurface, file.path, () => this.app.vault.readBinary(file));
    if (!this.controller) {
      return;
    }
    this.pageWidth = pages.reduce((width, page) => Math.max(width, Number.parseFloat(page.element.style.width)), 0);
    this.applyZoom(false);
    this.visibility?.observe();
    const source = this.surface.getCurrentSource?.();
    if (!source) {
      throw new Error("PDF source failed to load");
    }
    await this.controller.setCurrentPdf(source.hash);
  }

  async onClose(): Promise<void> {
    this.annotationMenu?.hide();
    this.annotationModal?.close();
    this.annotationChats.clear();
    this.interactions?.unbind();
    this.visibility?.disconnect();
    this.readerResize?.disconnect();
    this.legacyAnchors.clear();
    this.runningAnalyses.clear();
    this.loadingIndicators.clear();
    this.updateAnalysisLoading();
    for (const { component } of this.conclusions.values()) {
      this.removeChild(component);
    }
    this.conclusions.clear();
    this.notes.replaceChildren();
    this.surface.destroy();
    this.controller = null;
  }

  private toolButton(parent: HTMLElement, label: string, icon: string | null, click: () => void): HTMLButtonElement {
    const button = parent.createEl("button", {
      cls: "pdf-agent-tool",
      text: icon ? undefined : label,
      attr: { type: "button", title: label, "aria-label": label }
    });
    if (icon) {
      setIcon(button, icon);
    }
    this.registerDomEvent(button, "click", click);
    return button;
  }

  private addTextMarkTools(parent: HTMLElement): void {
    const styleButtons = new Map<TextMark["style"], HTMLButtonElement>();
    const swatches = new Map<string, HTMLButtonElement>();
    const custom = parent.ownerDocument.createElement("input");
    custom.type = "color";
    custom.className = "pdf-agent-custom-color";
    custom.dataset.testid = "pdf-agent-text-color";
    custom.setAttribute("aria-label", "Custom annotation color");
    custom.title = "Custom annotation color";

    const updateControls = () => {
      styleButtons.forEach((button, style) => button.setAttribute("aria-pressed", String(style === this.textMark.style)));
      swatches.forEach((button, color) => button.setAttribute("aria-pressed", String(color === this.textMark.color)));
      custom.value = this.textMark.color;
    };
    const choose = (mark: TextMark) => {
      this.textMark = mark;
      this.plugin.settings = { ...this.plugin.settings, textMark: mark };
      updateControls();
      void this.plugin.persistSettings().catch(notifyWorkbenchFailure);
    };

    for (const [style, label, icon] of [["underline", "Underline", "underline"], ["highlight", "Highlight", "highlighter"]] as const) {
      const button = this.toolButton(parent, label, icon, () => {
        this.interactions?.setPanMode(false);
        choose({ ...this.textMark, style });
      });
      button.dataset.testid = `pdf-agent-${style}`;
      styleButtons.set(style, button);
    }
    const palette = parent.createDiv({ cls: "pdf-agent-palette", attr: { role: "group", "aria-label": "Annotation colors" } });
    for (const [name, color] of MARK_COLORS) {
      const button = this.toolButton(palette, name, null, () => choose({ ...this.textMark, color }));
      button.textContent = "";
      button.classList.add("pdf-agent-swatch");
      button.style.setProperty("--pdf-agent-mark-color", color);
      swatches.set(color, button);
    }
    palette.append(custom);
    this.registerDomEvent(custom, "change", () => choose({ ...this.textMark, color: custom.value }));
    updateControls();
  }

  private setZoom(percent: number): void {
    this.zoomPercent = Math.min(300, Math.max(50, percent));
    this.zoomLabel.value = `${this.zoomPercent}%`;
    this.applyZoom();
    this.visibility?.update();
  }

  private applyZoom(preserveCenter = true): void {
    const view = this.reader.ownerDocument.defaultView;
    if (!view || !this.pageWidth || !this.reader.clientWidth) {
      return;
    }
    const style = view.getComputedStyle(this.reader);
    const width = this.reader.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
    if (width <= 0) {
      return;
    }
    const zoom = width / this.pageWidth * this.zoomPercent / 100;
    const previousZoom = Number(this.pdfSurface.style.zoom) || 1;
    if (Math.abs(zoom - previousZoom) < 0.0001) {
      return;
    }
    // shortcut: magnifies the existing canvas; rerender visible pages if high-zoom sharpness is needed.
    const previous = this.pdfSurface.getBoundingClientRect();
    this.pdfSurface.style.zoom = String(zoom);
    if (preserveCenter) {
      const after = this.pdfSurface.getBoundingClientRect();
      const reader = this.reader.getBoundingClientRect();
      const x = reader.left + this.reader.clientWidth / 2;
      const y = reader.top + this.reader.clientHeight / 2;
      const ratio = zoom / previousZoom;
      this.reader.scrollBy(after.left + (x - previous.left) * ratio - x, after.top + (y - previous.top) * ratio - y);
    }
  }

  private render(state: PdfWorkbenchState): void {
    this.status.textContent = statusText(state.status, state.error);
    this.status.hidden = state.status !== "capturing" && state.status !== "analyzing" && state.status !== "error";
    this.root.dataset.pdfAgentState = state.status;
    this.renderOverlays(state);
    this.renderAnnotationResults(state);
  }

  private renderAnnotationResults(state: PdfWorkbenchState): void {
    const filter = this.filterSelect.value;
    this.updateFilterColors(state.annotations, filter);
    const conclusionIds = new Set(state.annotations.filter(({ analysisMarkdown }) => analysisMarkdown).map(({ annotationId }) => annotationId));
    for (const [id, note] of this.conclusions) {
      if (!conclusionIds.has(id)) {
        this.removeChild(note.component);
        this.conclusions.delete(id);
      }
    }
    const annotations = matchingAnnotations(state.annotations, this.searchQuery, filter);
    this.renderNotes(annotations, state.pdfHash);
  }

  private get hasAnnotationFilter(): boolean {
    return Boolean(this.searchQuery || this.filterSelect.value);
  }

  private updateFilterColors(annotations: readonly WorkbenchAnnotationViewModel[], selected: string): void {
    const palette = new Map<string, string>(MARK_COLORS.map(([label, color]) => [color, label]));
    const custom = new Set(annotations.map(annotationColor));
    if (selected.startsWith("#")) {
      custom.add(selected);
    }
    for (const color of [...custom].sort()) {
      if (color && !palette.has(color)) {
        palette.set(color, color);
      }
    }
    const colors = [...palette];
    if (this.filterColors.children.length === colors.length && colors.every(([color], index) =>
      this.filterColors.children[index].getAttribute("value") === color
    )) {
      return;
    }
    this.filterColors.replaceChildren();
    for (const [value, label] of colors) {
      this.filterColors.createEl("option", { text: label, attr: { value } });
    }
    this.filterSelect.value = selected;
  }

  private renderOverlays(state: PdfWorkbenchState): void {
    this.pdfSurface.querySelectorAll(".pdf-agent-overlay[data-annotation-id]").forEach((overlay) => overlay.remove());
    for (const annotation of state.annotations) {
      const descriptor = this.surface.getPageDescriptor(annotation.page);
      const style = annotation.type === "text" ? (annotation.textMark ?? DEFAULT_TEXT_MARK).style : "region";
      const color = annotationColor(annotation);
      const rects = this.overlayRects(annotation, descriptor);
      for (const viewport of style === "region" ? rects : distinctTextRects(rects)) {
        this.addOverlay(descriptor, viewport, style, color, annotation.annotationId);
      }
    }
  }

  private addOverlay(page: PdfPageDescriptor, rect: ViewportRect, style: TextMark["style"] | "region", color: string, annotationId?: string): HTMLElement {
    const overlay = page.overlayLayer.createEl(annotationId ? "button" : "span", { cls: "pdf-agent-overlay" });
    overlay.dataset.markStyle = style;
    positionOverlay(overlay, rect);
    overlay.style.setProperty("--pdf-agent-mark-color", color);
    if (annotationId) {
      overlay.dataset.testid = "pdf-agent-overlay";
      overlay.dataset.annotationId = annotationId;
      overlay.setAttribute("type", "button");
      overlay.setAttribute("aria-label", "Annotation actions");
      overlay.setAttribute("aria-haspopup", "menu");
    } else {
      overlay.setAttribute("aria-hidden", "true");
    }
    return overlay;
  }

  private openAnnotationMenu(event: MouseEvent): void {
    const target = event.targetNode;
    if (event.button !== 0 || !target?.instanceOf(Element)) return;
    const overlay = target.closest<HTMLElement>("button.pdf-agent-overlay[data-annotation-id]");
    if (!overlay) return;
    const annotation = this.controller?.getState().annotations.find((item) => item.annotationId === overlay.dataset.annotationId);
    if (!annotation) return;

    this.annotationMenu?.hide();
    const menu = Menu.forEvent(event).setUseNativeMenu(false);
    this.annotationMenu = menu;
    menu.onHide(() => { this.annotationMenu = null; });
    menu.addItem((item) => item.setTitle("Add to conclusion").setIcon("square-pen").onClick(() => {
      this.openAppendixEditor(annotation.annotationId);
    }));
    menu.addItem((item) => item.setTitle("Chat with this").setIcon("message-circle").onClick(() => {
      this.openAnnotationChat(annotation);
    }));
    menu.addSeparator();
    const currentColor = annotationColor(annotation);
    menu.addItem((item) => item.setTitle("Change annotation color").setIsLabel(true));
    for (const [name, color] of MARK_COLORS) {
      const title = overlay.ownerDocument.createDocumentFragment();
      const swatch = title.createSpan({ cls: "pdf-agent-swatch pdf-agent-menu-swatch", text: name });
      swatch.style.setProperty("--pdf-agent-mark-color", color);
      menu.addItem((item) => item.setTitle(title).setChecked(color === currentColor).onClick(() => {
        if (color !== currentColor) {
          void this.controller?.setAnnotationColor(annotation.annotationId, color).catch(notifyWorkbenchFailure);
        }
      }));
    }
    if (event.detail) {
      menu.showAtMouseEvent(event);
    } else {
      const bounds = overlay.getBoundingClientRect();
      menu.showAtPosition({ x: bounds.left, y: bounds.bottom }, overlay.ownerDocument);
    }
  }

  private openAppendixEditor(id: string): void {
    const controller = this.controller;
    if (!controller) return;
    const modal = new Modal(this.app).setTitle("Add to conclusion");
    modal.contentEl.addClass("pdf-agent-annotation-modal");
    const input = modal.contentEl.createEl("textarea", {
      cls: "pdf-agent-conclusion-editor",
      attr: { rows: 6, "aria-label": "Appendix entry", placeholder: "Write an idea to keep in the appendix…" }
    });
    const buttons = modal.contentEl.createDiv("modal-button-container");
    new ButtonComponent(buttons).setButtonText("Cancel").onClick(() => modal.close());
    const add = new ButtonComponent(buttons).setButtonText("Add").setCta().onClick(() => {
      add.setDisabled(true);
      void controller.appendToConclusion(id, input.value).then(() => {
        modal.close();
        new Notice("Added to conclusion.");
      }).catch((error: unknown) => {
        notifyWorkbenchFailure(error);
        add.setDisabled(false);
        input.focus();
      });
    });
    this.showAnnotationModal(modal);
    input.focus();
  }

  private openAnnotationChat(annotation: WorkbenchAnnotationViewModel): void {
    const controller = this.controller;
    const pdfHash = controller?.getState().pdfHash;
    if (!controller || !pdfHash) return;
    const { annotationId, page, selectedText } = annotation;
    const textLayer = this.surface.getPageDescriptor(page).textLayer;
    const pageText = Array.from(textLayer.querySelectorAll("[data-testid='pdf-agent-text-run']"), (run) => run.textContent ?? "")
      .join(" ").slice(0, 12000);
    const turns = this.annotationChats.get(annotationId) ?? [];
    this.annotationChats.set(annotationId, turns);
    const directory = analysisArtifactDirectory(this.plugin.settings.annotationsRoot, pdfHash, annotationId);
    const modal = createAnnotationChatModal(this.app, this, { page, selectedText, sourcePath: joinVaultPath(directory, "analysis.md") }, turns,
      (question, signal) => askAboutAnnotation(this.plugin.vaultFileSystem, this.plugin.settings, this.plugin.secrets,
        { annotationId, pdfHash, pageText, question, history: turns.map(({ question, answer }) => ({ question, answer })) }, signal),
      (entry) => controller.appendToConclusion(annotationId, entry)
    );
    this.showAnnotationModal(modal);
  }

  private showAnnotationModal(modal: Modal): void {
    this.annotationModal?.close();
    this.annotationModal = modal;
    const cleanup = modal.onClose.bind(modal);
    modal.onClose = () => {
      if (this.annotationModal === modal) this.annotationModal = null;
      cleanup();
    };
    modal.open();
  }

  private overlayRects(annotation: WorkbenchAnnotationViewModel, page: PdfPageDescriptor): readonly ViewportRect[] {
    if (!annotation.textMark && annotation.selectedText && page.textLayer.classList.contains("pdf-agent-native-text-layer")) {
      const cached = this.legacyAnchors.get(annotation.annotationId);
      if (cached) {
        return cached;
      }
      const found = findLegacyTextRects(annotation.selectedText, page);
      if (found.length) {
        this.legacyAnchors.set(annotation.annotationId, found);
        return found;
      }
    }
    return annotation.rects.map((rect) => denormalizeToViewportRect(rect, page.transform));
  }

  private renderNotes(annotations: readonly WorkbenchAnnotationViewModel[], pdfHash: string | null): void {
    this.notes.replaceChildren();
    this.loadingIndicators.clear();
    const pattern = annotationSearchPattern(this.searchQuery);
    if (this.hasAnnotationFilter && !annotations.length) {
      this.notes.createDiv({ cls: "pdf-agent-search-empty", text: "No matching annotations." });
    }
    for (const annotation of annotations) {
      const row = this.notes.createDiv("pdf-agent-note-row");
      const button = row.createEl("button", { cls: "pdf-agent-note-link", attr: { type: "button" } });
      button.dataset.testid = "pdf-agent-note-link";
      button.createSpan({ cls: "pdf-agent-note-page", text: String(annotation.page), attr: { "aria-label": `Page ${annotation.page}` } });
      const text = button.createSpan({ cls: "pdf-agent-note-text", text: annotation.selectedText ?? "Region" });
      highlightSearchMatches(text, pattern);
      row.style.setProperty("--pdf-agent-mark-color", annotationColor(annotation));
      button.addEventListener("click", () => void this.controller?.navigateTo(annotation.annotationId).catch(notifyWorkbenchFailure));
      const deleteButton = row.createEl("button", {
        cls: "pdf-agent-note-delete",
        attr: { type: "button", title: "Delete annotation", "aria-label": `Delete annotation: ${annotation.selectedText?.slice(0, 80) ?? `region on page ${annotation.page}`}` }
      });
      deleteButton.dataset.testid = "pdf-agent-note-delete";
      setIcon(deleteButton, "x");
      deleteButton.addEventListener("click", async () => {
        deleteButton.disabled = true;
        try {
          await this.controller?.deleteAnnotation(annotation.annotationId);
          this.legacyAnchors.delete(annotation.annotationId);
          this.annotationChats.delete(annotation.annotationId);
        } catch (error) {
          deleteButton.disabled = false;
          notifyWorkbenchFailure(error);
        }
      });
      const markdown = annotation.analysisMarkdown;
      const hasConclusion = Boolean(markdown && splitConclusion(markdown).conclusion.trim());
      if (pdfHash && markdown) {
        this.renderConclusion(row, annotation.annotationId, pdfHash, markdown, pattern, hasConclusion);
      }
      const status = row.createDiv({ cls: "pdf-agent-analysis-loading", attr: { role: "status" } });
      status.hidden = true;
      status.createSpan({ cls: "pdf-agent-analysis-spinner", attr: { "aria-hidden": "true" } });
      status.createSpan({ text: "Generating conclusion" });
      const elapsed = status.createSpan({ cls: "pdf-agent-analysis-elapsed", attr: { "aria-hidden": "true" } });
      let retry: HTMLElement | undefined;
      if (annotation.status === "QUEUED" && (annotation.analysisError || (annotation.type === "region" && !hasConclusion))) {
        retry = row.createDiv("pdf-agent-analysis-retry");
        if (annotation.analysisError) {
          retry.createDiv({ text: `Analysis failed: ${annotation.analysisError}`, attr: { role: "status" } });
        }
        if (!hasConclusion) {
          const retryButton = retry.createEl("button", { text: "Retry analysis", attr: { type: "button" } });
          retryButton.addEventListener("click", () => void this.retryAnalysis(retryButton, annotation.annotationId));
        }
      }
      this.loadingIndicators.set(annotation.annotationId, { status, elapsed, retry });
    }
    this.updateAnalysisLoading();
  }

  private renderConclusion(row: HTMLElement, id: string, pdfHash: string, markdown: string, pattern: RegExp | null, hasConclusion: boolean): void {
    let note = this.conclusions.get(id);
    const markdownChanged = note?.markdown !== markdown;
    if (!note || markdownChanged) {
      const previous = note;
      if (previous) {
        this.removeChild(previous.component);
      }
      const block = row.createDiv("pdf-agent-conclusion-block");
      const details = block.createEl("details", { cls: "pdf-agent-conclusion" });
      details.createEl("summary", { text: "Conclusion" });
      const article = details.createEl("article", { cls: "pdf-agent-conclusion-content markdown-rendered" });
      article.dataset.testid = "pdf-agent-conclusion-content";
      const actions = block.createEl("fieldset", { cls: "pdf-agent-conclusion-actions", attr: { "aria-label": "Conclusion actions" } });
      actions.disabled = this.runningAnalyses.has(id);
      actions.hidden = !hasConclusion;
      const component = this.addChild(new Component());
      for (const [label, icon] of [["Edit conclusion", "pencil"], ["Regenerate conclusion", "rotate-cw"]] as const) {
        const button = actions.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": label } });
        setIcon(button, icon);
        component.registerDomEvent(button, "click", () => {
          if (icon === "pencil") {
            this.editConclusion(id, markdown);
          } else {
            void this.retryAnalysis(button, id);
          }
        });
      }
      const directory = analysisArtifactDirectory(this.plugin.settings.annotationsRoot, pdfHash, id);
      const versionLinks = block.createDiv("pdf-agent-version-links");
      versionLinks.hidden = !hasConclusion;
      this.referenceLink(versionLinks, id, directory, component);
      const history = versionLinks.createEl("button", { text: "版本历史", attr: { type: "button" } });
      component.registerDomEvent(history, "click", () => void this.showVersionHistory(id, history).catch(notifyWorkbenchFailure));
      const conclusion: AnnotationConclusion = {
        block, details, article, actions, component, markdown,
        query: previous?.query ?? null,
        openBeforeSearch: previous?.openBeforeSearch ?? false
      };
      this.conclusions.set(id, conclusion);
      note = conclusion;
      const renderMarkdown = () => {
        if (!details.open) {
          return;
        }
        details.removeEventListener("toggle", renderMarkdown);
        const source = joinVaultPath(directory, "analysis.md");
        void MarkdownRenderer.render(this.app, normalizeConclusionMath(markdown), article, source, conclusion.component)
          .catch(() => {
            article.replaceChildren();
            article.createDiv({ cls: "pdf-agent-conclusion-fallback", text: markdown });
          })
          .then(() => highlightSearchMatches(article, conclusion.query));
      };
      details.addEventListener("toggle", renderMarkdown);
      details.open = previous?.details.open ?? false;
    } else {
      row.append(note.block);
    }
    if (note.query?.source !== pattern?.source || (markdownChanged && pattern)) {
      if (!note.query) {
        note.openBeforeSearch = note.details.open;
      }
      note.query = pattern;
      note.details.open = pattern ? note.openBeforeSearch || matchesConclusion(markdown, pattern) : note.openBeforeSearch;
      highlightSearchMatches(note.article, pattern);
    }
  }

  private async showVersionHistory(id: string, trigger: HTMLButtonElement): Promise<void> {
    const versions = await this.controller?.analysisVersions(id);
    if (!versions?.length || !trigger.isConnected) return;
    const modal = new Modal(this.app).setTitle("版本历史");
    const component = this.addChild(new Component());
    const list = modal.contentEl.createEl("ul");
    versions.forEach((directory, index) => {
      const item = list.createEl("li", { cls: "pdf-agent-version-links" });
      const number = versions.length - index;
      const name = (number === 1 ? "首次解释" : "重读解释 " + (number - 1)) + (index === 0 ? "（当前）" : "");
      const path = joinVaultPath(directory, "analysis.md");
      const link = item.createEl("a", { text: name, attr: { href: path } });
      component.registerDomEvent(link, "click", (event) => {
        event.preventDefault();
        modal.close();
        void this.app.workspace.openLinkText(path, "", true).catch(notifyWorkbenchFailure);
      });
      this.referenceLink(item, id, directory, component, () => modal.close());
    });
    modal.onClose = () => this.removeChild(component);
    modal.open();
  }

  private referenceLink(container: HTMLElement, id: string, directory: string, component: Component, onOpen?: () => void): void {
    const file = joinVaultPath(directory, "references.md");
    const link = container.createEl("a", { text: "引用明细", attr: { href: file } });
    component.registerDomEvent(link, "mouseover", (event) => {
      void this.controller?.analysisReferences(id, directory).then((path) => {
        if (!link.isConnected || !link.matches(":hover")) return;
        this.app.workspace.trigger("hover-link", {
          event, source: this.getViewType(), hoverParent: this, targetEl: link, linktext: path, sourcePath: ""
        });
      }).catch(notifyWorkbenchFailure);
    });
    component.registerDomEvent(link, "click", (event) => {
      event.preventDefault();
      void this.controller?.analysisReferences(id, directory).then(async (path) => {
        onOpen?.();
        await this.app.workspace.openLinkText(path, "", true);
      }).catch(notifyWorkbenchFailure);
    });
  }

  private editConclusion(id: string, markdown: string): void {
    const controller = this.controller;
    if (!controller) return;

    const modal = new Modal(this.app).setTitle("Edit conclusion");
    const input = modal.contentEl.createEl("textarea", {
      cls: "pdf-agent-conclusion-editor",
      attr: { rows: 12, "aria-label": "Conclusion Markdown" }
    });
    input.value = markdown;
    const buttons = modal.contentEl.createDiv("modal-button-container");
    new ButtonComponent(buttons).setButtonText("Cancel").onClick(() => modal.close());
    const save = new ButtonComponent(buttons).setButtonText("Save").setCta().onClick(async () => {
      save.setDisabled(true);
      try {
        await controller.saveConclusion(id, markdown, input.value);
        modal.close();
      } catch (error) {
        notifyWorkbenchFailure(error);
        save.setDisabled(false);
      }
    });
    modal.open();
    input.focus();
  }

  private async retryAnalysis(button: HTMLButtonElement, id: string): Promise<void> {
    button.disabled = true;
    try {
      await this.controller?.reanalyze(id);
    } catch (error) {
      notifyWorkbenchFailure(error);
    } finally {
      button.disabled = false;
    }
  }

  private setAnalysisLoading(record: AnalysisQueueRecord, running: boolean): void {
    if (!this.controller) {
      return;
    }
    if (running) {
      this.runningAnalyses.set(record.annotationId, record);
    } else if (this.runningAnalyses.get(record.annotationId) === record) {
      this.runningAnalyses.delete(record.annotationId);
    }
    const note = this.conclusions.get(record.annotationId);
    if (note) {
      note.actions.disabled = this.runningAnalyses.has(record.annotationId);
    }
    this.updateAnalysisLoading();
  }

  private updateAnalysisLoading(): void {
    let visible = false;
    const now = Date.now();
    for (const [id, { status, elapsed, retry }] of this.loadingIndicators) {
      const lease = this.runningAnalyses.get(id)?.lease;
      status.hidden = !lease;
      if (retry) {
        retry.hidden = Boolean(lease);
      }
      if (lease) {
        visible = true;
        const time = `${Math.max(0, Math.floor((now - Date.parse(lease.acquiredAt)) / 1000))}s`;
        if (elapsed.textContent !== time) {
          elapsed.textContent = time;
        }
      }
    }
    if (visible) {
      this.loadingTimer ??= window.setInterval(() => this.updateAnalysisLoading(), 250);
    } else {
      window.clearInterval(this.loadingTimer);
      this.loadingTimer = undefined;
    }
  }

}

function positionOverlay(overlay: HTMLElement, rect: ViewportRect): void {
  overlay.style.setProperty("--left", `${rect.left}px`);
  overlay.style.setProperty("--top", `${rect.top}px`);
  overlay.style.setProperty("--width", `${rect.width}px`);
  overlay.style.setProperty("--height", `${rect.height}px`);
}

function findLegacyTextRects(selectedText: string, page: PdfPageDescriptor): ViewportRect[] {
  const needle = selectedText.replace(/\s/g, "");
  if (!needle) {
    return [];
  }
  let text = "";
  const runs: Array<{ node: Text; start: number; end: number }> = [];
  for (const span of Array.from(page.textLayer.querySelectorAll("[data-testid='pdf-agent-text-run']"))) {
    const node = span.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) {
      continue;
    }
    const start = text.length;
    text += (node.textContent ?? "").replace(/\s/g, "");
    if (text.length > start) {
      runs.push({ node: node as Text, start, end: text.length });
    }
  }

  const match = text.indexOf(needle);
  if (match < 0 || text.indexOf(needle, match + 1) >= 0) {
    return [];
  }
  const end = match + needle.length;
  const range = page.element.ownerDocument.createRange();
  const rects: ViewportRect[] = [];
  for (const run of runs) {
    if (run.end <= match || run.start >= end) {
      continue;
    }
    const offsets = Array.from(run.node.data.matchAll(/\S/g), (character) => character.index);
    range.setStart(run.node, offsets[Math.max(match - run.start, 0)]);
    range.setEnd(run.node, offsets[Math.min(end, run.end) - run.start - 1] + 1);
    rects.push(...measureTextRange(range, page.element));
  }
  return rects;
}

function statusText(status: PdfWorkbenchState["status"], error?: string): string {
  switch (status) {
    case "capturing":
      return "Capturing annotation";
    case "queued":
      return "Queued for analysis";
    case "analyzing":
      return "Analyzing annotation";
    case "complete":
      return "Analysis current";
    case "error":
      return error ?? "Workbench error";
    default:
      return "Ready";
  }
}

export function notifyWorkbenchFailure(error: unknown): void {
  new Notice(error instanceof Error ? error.message : String(error));
}
