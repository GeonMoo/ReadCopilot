import { ButtonComponent, Component, DropdownComponent, FileSystemAdapter, FileView, MarkdownRenderer, Menu, Modal, Notice, Platform, SearchComponent, setIcon, setTooltip, TFile, type HoverParent, type HoverPopover, type WorkspaceLeaf } from "obsidian";
import { AgentOrchestrator } from "../analysis/agent-orchestrator";
import { askAboutAnnotation } from "../analysis/annotation-chat";
import { searchPdfText } from "../analysis/pdf-chat-search";
import { ProviderClient } from "../analysis/provider/provider-client";
import { createProviderConfig } from "../analysis/provider/provider-config";
import { APPENDIX_FILE, splitConclusion } from "../analysis/conclusion-appendix";
import type PdfContextualAnnotationPlugin from "../main";
import { OwnedPdfSurfaceAdapter } from "../integration/pdf/owned-pdf-view";
import { pdfSyncRect, syncPdfAnnotations, type PdfSyncMark } from "../integration/pdf/pdf-annotation-sync";
import { PDF_WORKBENCH_VIEW_TYPE } from "../integration/pdf/pdf-surface-adapter";
import { isWordDocument, readingDocumentKey, READING_EXTENSIONS } from "../integration/document/formats";
import { loadRemoteDocument, SHORTCUT_EXTENSION } from "../integration/document/remote-document";
import { chooseLocalFolder } from "../integration/document/local-folder-picker";
import { documentQuoteRanges } from "../integration/document/text-anchor";
import { TextDocumentSurface } from "../integration/document/text-document-view";
import { renderWordPreview } from "../integration/document/word-preview";
import { PdfWorkbenchController, type PdfWorkbenchState } from "./pdf-workbench-controller";
import { denormalizeToViewportRect, distinctTextRects, type ViewportRect } from "../domain/coordinates";
import { readOriginalPdfHash, sha256Hex, DEFAULT_TEXT_MARK, type AnnotationSource, type TextMark } from "../domain/annotation";
import { annotationColor, annotationSearchPattern, highlightSearchMatches, matchesConclusion, matchingAnnotations } from "./annotation-search";
import { annotationSummary, conclusionExcerpt, normalizeConclusionMath } from "./conclusion-markdown";
import { mountAnnotationChat, type AnnotationChatOptions, type AnnotationConversation } from "./annotation-chat-panel";
import { measureTextRange, PdfWorkbenchInteractions, VisiblePageTracker } from "./pdf-workbench-interactions";
import type { PdfPageDescriptor, PdfSurfaceAdapter } from "../integration/pdf/pdf-surface-adapter";
import type { WorkbenchAnnotationViewModel } from "./pdf-workbench-controller";
import { analysisArtifactDirectory, annotationDirectory, joinVaultPath } from "../storage/vault-paths";
import { writePdfNotes } from "./pdf-notes-export";
import type { AnalysisQueueRecord } from "../queue/queue-record";
import { WORKBENCH_HOTKEYS, workbenchHotkeyFromEvent, type WorkbenchAction } from "../settings/workbench-hotkeys";
import { restoreReadingPosition, visibleReadingPosition } from "./reading-position";
import { ReadingHeatmap } from "./reading-heatmap";
import { ReadingDwell } from "../storage/reading-dwell";
import type { RecentDocument } from "../storage/recent-reading";
import { annotationMarkerLayout, sectionMarkerPosition } from "./annotation-marker-layout";
import { DocumentSectionStrip } from "./document-section-strip";

const MARK_COLORS = [
  ["Amber", DEFAULT_TEXT_MARK.color, "amber"],
  ["Coral", "#d64c58", "coral"],
  ["Green", "#258563", "green"],
  ["Blue", "#417bd2", "blue"],
  ["Violet", "#9257c5", "violet"]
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

export class PdfWorkbenchView extends FileView implements HoverParent {
  allowNoFile = true;
  hoverPopover: HoverPopover | null = null;
  private controller: PdfWorkbenchController | null = null;
  private surface: PdfSurfaceAdapter = new OwnedPdfSurfaceAdapter();
  private fileLoading: AbortController | null = null;
  private fileUnloading?: Promise<void>;
  private interactions: PdfWorkbenchInteractions | null = null;
  private visibility: VisiblePageTracker | null = null;
  private trailPositionTimer?: number;
  private heatmap?: ReadingHeatmap;
  private sectionStrip?: DocumentSectionStrip;
  private lastTrailPosition?: string;
  private pendingResume?: RecentDocument;
  private readonly legacyAnchors = new Map<string, readonly ViewportRect[]>();
  private readonly root = this.containerEl.ownerDocument.createElement("div");
  private readonly pdfSurface = this.root.createDiv();
  private readonly results = this.root.createDiv("pdf-agent-sidebar-results");
  private readonly chatPanel = this.root.createEl("section", {
    cls: "pdf-agent-chat-panel", attr: { hidden: "", "aria-label": "Annotation chat" }
  });
  private showSidebar!: () => void;
  private activeChat?: ReturnType<typeof mountAnnotationChat> & { annotationId: string };
  private readonly status = this.results.createDiv();
  private readonly notes = this.results.createEl("aside");
  private readonly expandedNoteSources = new Set<string>();
  private noteSourceResize?: ResizeObserver;
  private readonly conclusions = new Map<string, AnnotationConclusion>();
  private readonly runningAnalyses = new Map<string, AnalysisQueueRecord>();
  private readonly loadingIndicators = new Map<string, { status: HTMLElement; elapsed: HTMLElement; retry?: HTMLElement }>();
  private loadingTimer: number | undefined;
  private searchQuery = "";
  private filterSelect!: HTMLSelectElement;
  private filterColors!: HTMLOptGroupElement;
  private regenerateAllButton!: HTMLButtonElement;
  private syncPdfButton?: HTMLButtonElement;
  private readonly reader = this.containerEl.ownerDocument.createElement("main");
  private readonly pageIndicator = this.root.createDiv({ cls: "pdf-agent-page-indicator", attr: { hidden: "" } });
  private readonly annotationTrack = this.root.createDiv({
    cls: "pdf-agent-annotation-track",
    attr: { role: "group", "aria-label": "Annotation positions", hidden: "" }
  });
  private readonly readingSummary = this.root.createDiv({ cls: "pdf-agent-reading-summary", attr: { hidden: "" } });
  private readonly readingSummaryHeader = this.readingSummary.createDiv("pdf-agent-reading-summary-header");
  private readonly readingTitle = this.readingSummaryHeader.createSpan({ cls: "pdf-agent-reading-title" });
  private readonly readingPercentage = this.readingSummaryHeader.createSpan({ cls: "pdf-agent-reading-percentage", attr: { "aria-hidden": "true" } });
  private readonly readingScale = this.readingSummary.createDiv("pdf-agent-reading-scale");
  private readonly heatTrack = this.readingScale.createDiv("pdf-agent-heat-track");
  private readonly readingProgress = this.heatTrack.createEl("input", {
    attr: { type: "range", min: "0", max: "100", value: "0", "aria-label": "Reading progress" }
  });
  private readonly annotationGlance = this.readingScale.createDiv({
    cls: "pdf-agent-annotation-glance",
    attr: { role: "group", "aria-label": "Annotation overview" }
  });
  private readonly annotationMarkers = new Map<HTMLElement, { page: PdfPageDescriptor; markers: HTMLButtonElement[] }>();
  private readonly zoomLabel = this.containerEl.ownerDocument.createElement("output");
  private zoomPercent = 100;
  private pageWidth = 0;
  private pageCount = 0;
  private readerResize: ResizeObserver | null = null;
  private textMark = DEFAULT_TEXT_MARK;
  private actionMenu: Menu | null = null;
  private annotationModal: Modal | null = null;
  private readonly annotationChats = new Map<string, AnnotationConversation>();
  private readonly hotkeyButtons = new Map<WorkbenchAction, HTMLButtonElement>();

  constructor(leaf: WorkspaceLeaf, private readonly plugin: PdfContextualAnnotationPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return PDF_WORKBENCH_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file?.basename ?? this.plugin.manifest.name;
  }

  canAcceptExtension(extension: string): boolean {
    return READING_EXTENSIONS.includes(extension.toLowerCase());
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
    const toolbar = readingPanel.createDiv({ cls: "pdf-agent-toolbar", attr: { role: "group", "aria-label": "Reading tools" } });
    const annotationTools = toolbar.createDiv({ cls: "pdf-agent-tool-group", attr: { role: "group", "aria-label": "Annotation tools" } });
    const regionMode = this.toolButton(annotationTools, "region", "scan", () => {
      const enabled = this.reader.dataset.pdfAgentRegionMode !== "true";
      this.interactions?.setRegionMode(enabled);
      if (enabled) {
        this.reader.focus({ preventScroll: true });
      }
    });
    regionMode.dataset.testid = "pdf-agent-region-mode";
    regionMode.disabled = true;
    const updateTextMarkControls = this.addTextMarkTools(annotationTools);

    const zoomTools = toolbar.createDiv({ cls: "pdf-agent-tool-group", attr: { role: "group", "aria-label": "Zoom and navigation" } });
    this.toolButton(zoomTools, "zoomOut", "zoom-out", () => this.setZoom(this.zoomPercent - 25)).dataset.testid = "pdf-agent-zoom-out";
    this.zoomLabel.className = "pdf-agent-zoom-label";
    this.zoomLabel.dataset.testid = "pdf-agent-zoom-level";
    this.zoomLabel.setAttribute("aria-label", "Zoom relative to fit width");
    this.zoomLabel.value = "100%";
    zoomTools.appendChild(this.zoomLabel);
    this.toolButton(zoomTools, "zoomIn", "zoom-in", () => this.setZoom(this.zoomPercent + 25)).dataset.testid = "pdf-agent-zoom-in";
    const fitWidth = this.toolButton(zoomTools, "fitWidth", null, () => this.setZoom(100));
    fitWidth.dataset.testid = "pdf-agent-fit-width";
    const cursorMode = this.toolButton(zoomTools, "cursor", "mouse-pointer-2", () => {
      this.interactions?.setTextMode("cursor");
      this.reader.focus({ preventScroll: true });
    });
    cursorMode.dataset.testid = "pdf-agent-cursor-mode";
    const panMode = this.toolButton(zoomTools, "pan", "hand", () => {
      this.interactions?.setPanMode(this.reader.dataset.pdfAgentPanMode !== "true");
    });
    panMode.dataset.testid = "pdf-agent-pan-mode";

    this.reader.className = "pdf-agent-reader";
    this.reader.tabIndex = 0;
    this.reader.setAttribute("aria-label", "Document reader");
    this.reader.append(this.pdfSurface);
    readingPanel.append(this.reader, this.annotationTrack, this.pageIndicator);
    const side = this.root.createEl("section", {
      cls: "pdf-agent-side",
      attr: { id: `pdf-agent-side-${crypto.randomUUID()}`, "aria-label": "Reading sidebar" }
    });
    const { updateSplitter, showSidebar } = this.addSidebarControls(toolbar, side);
    this.showSidebar = showSidebar;
    const sidebarHeader = side.createDiv("pdf-agent-sidebar-header");
    sidebarHeader.append(this.readingSummary);
    this.sectionStrip = new DocumentSectionStrip(this.readingScale, this, this.annotationGlance, () => this.positionAnnotationMarkers());
    this.registerDomEvent(this.readingProgress, "input", () => {
      const page = this.pdfSurface.getBoundingClientRect();
      const viewport = this.reader.getBoundingClientRect();
      this.reader.scrollTop += page.top + page.height * this.readingProgress.valueAsNumber / 100
        - (viewport.top + viewport.height / 2);
      this.updateReadingProgress();
    });
    const searchRow = sidebarHeader.createDiv("pdf-agent-search-row");
    const renderResults = () => {
      if (this.controller) {
        this.renderAnnotationResults(this.controller.getState());
      }
    };
    const search = new SearchComponent(searchRow.createDiv("pdf-agent-search"));
    const searchLabel = "Search annotations and conclusions";
    search.setPlaceholder("Search").onChange((value) => {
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
    const sidebarActions = sidebarHeader.createDiv({
      cls: "pdf-agent-tool-group pdf-agent-sidebar-actions",
      attr: { role: "group", "aria-label": "Annotation and conclusion actions" }
    });
    if (Platform.isDesktopApp) {
      const syncLabel = "Sync annotations to the original PDF";
      const syncButton = sidebarActions.createEl("button", {
        cls: "pdf-agent-tool", attr: { type: "button", hidden: "", "aria-label": syncLabel }
      });
      this.syncPdfButton = syncButton;
      setIcon(syncButton, "file-up");
      setTooltip(syncButton, syncLabel, { placement: "bottom" });
      this.registerDomEvent(syncButton, "click", () => {
        syncButton.disabled = true;
        void this.syncAnnotations().catch(notifyWorkbenchFailure).finally(() => { syncButton.disabled = false; });
      });
      const label = "Export reading notes";
      const exportButton = sidebarActions.createEl("button", {
        cls: "pdf-agent-tool", attr: { type: "button", "aria-label": label, "aria-haspopup": "menu", "aria-expanded": "false" }
      });
      setIcon(exportButton, "download");
      setTooltip(exportButton, label, { placement: "bottom" });
      this.registerDomEvent(exportButton, "click", (event) => {
        this.showExportMenu(event, exportButton);
      });
    }
    const regenerateLabel = "Regenerate all conclusions for this document";
    this.regenerateAllButton = sidebarActions.createEl("button", {
      cls: "pdf-agent-tool", attr: { type: "button", disabled: "", "aria-label": regenerateLabel }
    });
    setIcon(this.regenerateAllButton, "rotate-cw");
    setTooltip(this.regenerateAllButton, regenerateLabel, { placement: "bottom" });
    this.registerDomEvent(this.regenerateAllButton, "click", () => {
      this.recordReadingPosition();
      void this.controller?.reanalyzeAll().catch(notifyWorkbenchFailure);
    });
    side.append(this.results, this.chatPanel);
    this.containerEl.empty();
    this.containerEl.appendChild(this.root);

    let regionPreview: HTMLElement | undefined;
    this.interactions = new PdfWorkbenchInteractions({
      root: this.reader,
      onModeChange: (mode) => {
        regionMode.setAttribute("aria-pressed", String(mode === "region"));
        cursorMode.setAttribute("aria-pressed", String(mode === "cursor"));
        panMode.setAttribute("aria-pressed", String(mode === "pan"));
        updateTextMarkControls();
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
        capture: async (selection, mark = this.textMark) => {
          const controller = this.controller;
          if (!controller) return;
          const preview: HTMLElement[] = [];
          const clearPreview = () => preview.forEach((overlay) => overlay.remove());
          try {
            const page = this.surface.getPageDescriptor(selection.page);
            const style = selection.type === "text" ? mark.style : "region";
            const rects = selection.type === "text" ? selection.rects : [selection.rect];
            for (const rect of rects) {
              preview.push(this.addOverlay(page, rect, style, mark.color));
            }
            await controller.capture(selection, mark, clearPreview);
          } catch (error) {
            controller.showCaptureError(error);
          } finally {
            clearPreview();
          }
        }
      }
    });
    this.interactions.resetMode();
    this.interactions.bind();
    this.readerResize = new ResizeObserver(() => {
      this.heatmap?.settle();
      updateSplitter();
      this.applyZoom();
      this.visibility?.update();
      if (this.surface.kind === "document" && this.controller) this.renderOverlays(this.controller.getState());
      else this.positionAnnotationMarkers();
      this.updateReadingProgress();
    });
    this.readerResize.observe(this.reader);
    this.visibility = new VisiblePageTracker({
      root: this.reader,
      onCurrentPageChange: (page) => {
        this.pageIndicator.hidden = page === undefined;
        if (page !== undefined) this.pageIndicator.setText(`Page ${page} / ${this.pageCount}`);
      },
      onVisiblePagesChange: (visiblePages) => {
        void this.surface.setVisiblePages?.(visiblePages).catch(notifyWorkbenchFailure);
      }
    });
    this.registerDomEvent(this.reader, "scroll", () => {
      this.heatmap?.settle();
      this.visibility?.update();
      this.updateReadingProgress();
    }, { passive: true });
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
      this.heatmap?.settle();
      if (this.isActiveReader()) this.recordReadingPosition(true);
      else this.lastTrailPosition = undefined;
    }));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (file.name !== "analysis.md" && file.name !== APPENDIX_FILE) return;
      const controller = this.controller;
      const state = controller?.getState();
      if (!controller || !state?.pdfHash) return;
      const { annotations, pdfHash } = state;
      const root = this.plugin.settings.annotationsRoot;
      if (annotations.some(({ annotationId }) =>
        file.path === joinVaultPath(analysisArtifactDirectory(root, pdfHash, annotationId), file.name)
      )) {
        void controller.refresh().catch(notifyWorkbenchFailure);
      }
    }));
    const doc = this.reader.ownerDocument;
    this.registerDomEvent(doc, "visibilitychange", () => this.heatmap?.settle());
    this.registerDomEvent(doc.defaultView!, "blur", () => this.heatmap?.stop());
    this.registerDomEvent(doc.defaultView!, "focus", () => this.heatmap?.settle());
    this.bindWheelZoom();
    this.registerDomEvent(this.pdfSurface, "click", (event) => {
      if (event.button !== 0) return;
      const overlay = annotationOverlay(event);
      const id = overlay?.dataset.annotationId;
      if (!id) return;
      const selection = this.pdfSurface.ownerDocument.getSelection();
      if (event.detail && selection && !selection.isCollapsed && this.pdfSurface.contains(selection.anchorNode)) return;
      const selector = `.pdf-agent-note-row[data-annotation-id="${CSS.escape(id)}"]`;
      let row = this.notes.querySelector<HTMLElement>(selector);
      if (!row && this.hasAnnotationFilter) {
        this.searchQuery = "";
        search.setValue("");
        this.filterSelect.value = "";
        renderResults();
        row = this.notes.querySelector<HTMLElement>(selector);
      }
      if (!row) return;
      this.actionMenu?.hide();
      this.closeAnnotationChat();
      showSidebar();
      const conclusion = this.conclusions.get(id);
      if (conclusion) conclusion.details.open = true;
      row.querySelector<HTMLButtonElement>(".pdf-agent-note-link")?.focus({ preventScroll: true });
      this.results.scrollBy({
        top: row.getBoundingClientRect().top - this.results.getBoundingClientRect().top,
        behavior: "instant"
      });
    });
    this.registerDomEvent(this.pdfSurface, "contextmenu", (event) => this.openAnnotationMenu(event));
    this.refreshHotkeyLabels();
    this.registerDomEvent(this.root.ownerDocument, "keydown", (event) => this.onWorkbenchHotkey(event), { capture: true });
    this.status.hidden = true;
  }

  async onLoadFile(file: TFile): Promise<void> {
    if (this.fileUnloading) await this.fileUnloading;
    this.resetDocument();
    const loading = new AbortController();
    this.fileLoading = loading;
    const progress = this.pdfSurface.createDiv({ cls: "pdf-agent-document-status", text: "Opening document…", attr: { role: "status" } });

    try {
      const fileExtension = file.extension.toLowerCase();
      const remote = fileExtension === SHORTCUT_EXTENSION ? await loadRemoteDocument(await this.app.vault.read(file)) : null;
      const extension = remote?.extension ?? fileExtension;
      const bytes = remote?.bytes ?? await this.app.vault.readBinary(file);
      const word = isWordDocument(extension);
      const preview = word ? await renderWordPreview(this.app.vault, file, loading.signal) : bytes;
      const localPdf = fileExtension === "pdf";
      const originalHash = localPdf ? await readOriginalPdfHash(new Uint8Array(bytes)) : undefined;
      const digest = originalHash ?? await sha256Hex(remote?.url ?? bytes);
      loading.signal.throwIfAborted();
      progress.remove();
      const hash = readingDocumentKey(extension, digest, Boolean(remote));
      const flow = extension !== "pdf" && !word;
      const hideSyncedAnnotations = !!originalHash && await this.plugin.vaultFileSystem.exists(joinVaultPath(this.plugin.settings.annotationsRoot, hash));
      loading.signal.throwIfAborted();
      const surface = flow ? new TextDocumentSurface(this.app, this, extension, remote?.url) : new OwnedPdfSurfaceAdapter({ hideSyncedAnnotations });
      this.surface = surface;
      this.pdfSurface.classList.toggle("pdf-agent-flow-surface", flow);
      const pages = await surface.mount(this.pdfSurface, { path: file.path, hash, bytes: preview });
      loading.signal.throwIfAborted();
      surface.updateSourcePath(file.path);
      this.pageCount = pages.length;
      if (flow) this.readerResize?.observe(pages[0].textLayer);
      const region = this.hotkeyButtons.get("region");
      if (region) region.disabled = flow;
      this.pageWidth = pages.reduce((width, page) => Math.max(width, Number.parseFloat(page.element.style.width) || 0), 0);
      this.applyZoom(false);
      if (!flow) this.visibility?.observe();
      this.readingTitle.setText(file.basename);
      this.readingTitle.title = file.basename;
      this.readingSummary.hidden = false;
      let sectionProvider: Promise<ProviderClient> | undefined;
      if (pages.length) void this.sectionStrip?.open({
        pageCount: pages.length,
        signal: loading.signal,
        bookmarks: surface instanceof OwnedPdfSurfaceAdapter ? (signal) => surface.getBookmarks(signal) : undefined,
        textAt: (page) => flow ? pages[page - 1].textLayer.textContent ?? "" : pdfPageText(pages[page - 1].element),
        navigate: (page) => surface.navigateTo(page, []),
        complete: async (system, text, signal) => {
          const provider = await (sectionProvider ??= (async () => {
            const config = createProviderConfig(this.plugin.settings);
            const apiKey = config.harness ? null : await this.plugin.secrets.getProviderApiKey(config.providerId);
            return new ProviderClient({ config, apiKey });
          })());
          return provider.completeKnowledgePrompt(system, text, signal);
        }
      });
      this.heatmap = new ReadingHeatmap(this.reader, this.pdfSurface, this.heatTrack, pages,
        new ReadingDwell(this.app, hash, (milliseconds) => {
          this.plugin.fileReadingBadges.dwellChanged(hash);
          if (extension === "pdf") this.plugin.readingActivity?.read(milliseconds);
        }),
        () => this.isActiveReader() && !this.reader.ownerDocument.hidden && this.reader.ownerDocument.hasFocus(),
        notifyWorkbenchFailure);
      this.pendingResume = this.plugin.recentReading.list().find(({ path }) => path === file.path);
      this.recordReadingPosition(true);
      this.updateReadingProgress();

      const controller = new PdfWorkbenchController({
        fs: this.plugin.vaultFileSystem,
        settings: this.plugin.settings,
        surface,
        readingTrail: this.plugin.readingTrail,
        onAnnotationsChanged: () => this.plugin.fileReadingBadges.annotationsChanged(),
        processQueued: (annotationId, trailStart) => new AgentOrchestrator({
          fs: this.plugin.vaultFileSystem,
          settings: this.plugin.settings,
          secrets: this.plugin.secrets,
          ownerId: "pdf-workbench",
          readingTrail: this.plugin.readingTrail,
          trailStart,
          onAnalysisChange: (record, running) => {
            if (this.controller === controller) this.setAnalysisLoading(record, running);
          }
        }).processQueued(undefined, annotationId).then((runs) => {
          for (const run of runs) {
            if (run.status === "completed") this.plugin.readingActivity?.aiCompleted();
          }
          return runs;
        }),
        onStateChange: (state) => {
          if (this.controller === controller) this.render(state);
        }
      });
      this.controller = controller;
      await controller.setCurrentPdf(hash);
      if (this.syncPdfButton && !loading.signal.aborted) this.syncPdfButton.hidden = !localPdf;
      if (extension === "pdf" && surface instanceof OwnedPdfSurfaceAdapter && !loading.signal.aborted) {
        void surface.getEmbeddedAnnotations(loading.signal)
          .then((annotations) => controller.importEmbeddedAnnotations(hash, annotations, loading.signal))
          .catch((error: unknown) => {
            if (!loading.signal.aborted) notifyWorkbenchFailure(error);
          });
      }
    } catch (error) {
      if (loading.signal.aborted) return;
      this.resetDocument();
      this.pdfSurface.createDiv({
        cls: "pdf-agent-document-status",
        text: error instanceof Error ? error.message : String(error),
        attr: { role: "alert" }
      });
    }
  }

  async onUnloadFile(): Promise<void> {
    this.fileUnloading ??= this.syncAnnotations(true).catch(notifyWorkbenchFailure).finally(() => {
      this.fileUnloading = undefined;
      this.resetDocument();
    });
    await this.fileUnloading;
  }

  async revealSavedLocation(source: AnnotationSource, annotationId: string): Promise<void> {
    const surface = this.surface;
    if (!surface?.getCurrentSource || surface.getCurrentSource()?.hash !== source.pdfHash) {
      throw new Error("The saved location belongs to a different version of this document.");
    }
    await surface.navigateTo(source.page, source.rects, annotationId);
  }

  async onRename(file: TFile): Promise<void> {
    await super.onRename(file);
    if (this.file !== file) return;
    if (this.surface instanceof OwnedPdfSurfaceAdapter || this.surface instanceof TextDocumentSurface) {
      this.surface.updateSourcePath(file.path);
    }
    this.readingTitle.setText(file.basename);
    this.readingTitle.title = file.basename;
  }

  private resetDocument(): void {
    this.heatmap?.stop();
    this.heatmap = undefined;
    this.heatTrack.style.removeProperty("--pdf-agent-heat");
    window.clearTimeout(this.trailPositionTimer);
    this.trailPositionTimer = undefined;
    this.lastTrailPosition = undefined;
    this.pendingResume = undefined;
    this.plugin.readingTrail.endVisit(this);
    this.fileLoading?.abort();
    this.fileLoading = null;
    this.sectionStrip?.clear();
    this.controller = null;
    if (this.syncPdfButton) this.syncPdfButton.hidden = true;
    this.actionMenu?.hide();
    this.annotationModal?.close();
    this.closeAnnotationChat();
    this.annotationChats.clear();
    this.interactions?.resetMode();
    this.visibility?.disconnect();
    this.pageIndicator.hidden = true;
    const textLayer = this.pdfSurface.querySelector<HTMLElement>(".pdf-agent-document-text");
    if (textLayer) this.readerResize?.unobserve(textLayer);
    this.readingSummary.hidden = true;
    this.status.hidden = true;
    const region = this.hotkeyButtons.get("region");
    if (region) region.disabled = true;
    this.pageWidth = 0;
    this.pageCount = 0;
    this.pdfSurface.style.removeProperty("zoom");
    this.clearAnnotationMarkers();
    this.legacyAnchors.clear();
    this.runningAnalyses.clear();
    this.updateRegenerateAllButton();
    this.loadingIndicators.clear();
    this.updateAnalysisLoading();
    for (const { component } of this.conclusions.values()) {
      this.removeChild(component);
    }
    this.conclusions.clear();
    this.expandedNoteSources.clear();
    this.noteSourceResize?.disconnect();
    this.noteSourceResize = undefined;
    this.notes.replaceChildren();
    this.surface.destroy();
    this.pdfSurface.replaceChildren();
  }

  async onClose(): Promise<void> {
    await this.onUnloadFile();
    this.hotkeyButtons.clear();
    this.interactions?.unbind();
    this.readerResize?.disconnect();
  }

  private showExportMenu(event: MouseEvent, button: HTMLButtonElement): void {
    this.actionMenu?.hide();
    const menu = Menu.forEvent(event).setUseNativeMenu(false);
    this.actionMenu = menu;
    button.setAttribute("aria-expanded", "true");
    menu.onHide(() => {
      this.actionMenu = null;
      button.setAttribute("aria-expanded", "false");
    });
    const runExport = (article: boolean) => {
      button.disabled = true;
      const signal = article ? this.fileLoading?.signal : undefined;
      void this.exportNotes(article, signal).catch((error: unknown) => {
        if (!signal?.aborted) notifyWorkbenchFailure(error);
      }).finally(() => { button.disabled = false; });
    };
    menu.addItem((item) => item.setTitle("Annotations and conclusions (Markdown)").setIcon("list").onClick(() => runExport(false)));
    menu.addItem((item) => item.setTitle("Analysis article (AI, Markdown)").setIcon("file-text").onClick(() => runExport(true)));
    const bounds = button.getBoundingClientRect();
    menu.showAtPosition({ x: bounds.left, y: bounds.bottom }, button.ownerDocument);
  }

  private async exportNotes(article: boolean, signal?: AbortSignal): Promise<void> {
    if (!Platform.isDesktopApp) return;
    const controller = this.controller;
    const state = controller?.getState();
    const source = this.surface.getCurrentSource?.();
    if (!source || !controller || state?.pdfHash !== source.hash || !state.annotations.length) {
      new Notice("Open a document with annotations to export annotations and conclusions.");
      return;
    }
    const folder = await chooseLocalFolder(article ? "Choose a folder for the analysis article" : "Choose a folder for annotations and conclusions");
    if (!folder || signal?.aborted) return;
    const { shell } = require("electron") as { shell: { showItemInFolder(path: string): void } };
    const { settings } = this.plugin;
    const { annotationsRoot } = settings;
    const filename = source.path.split("/").pop() ?? "PDF";
    const annotations = await Promise.all(state.annotations.map(async (annotation) => ({
      ...annotation,
      analysisMarkdown: await controller.conclusionWithAppendix(annotation.annotationId, source.hash)
    })));
    const generateArticle = article ? async (system: string, evidence: string) => {
      signal?.throwIfAborted();
      new Notice("Generating analysis article…");
      const config = createProviderConfig(settings);
      const apiKey = config.harness ? null : await this.plugin.secrets.getProviderApiKey(config.providerId);
      const markdown = await new ProviderClient({ config, apiKey }).completeKnowledgePrompt(
        system, evidence, signal ?? new AbortController().signal
      );
      signal?.throwIfAborted();
      return markdown;
    } : undefined;
    const path = await writePdfNotes(folder, filename, annotations,
      (id) => this.readAnnotationCapture(annotationsRoot, source.hash, id), generateArticle);
    new Notice(`${article ? "Analysis article" : "Annotations and conclusions"} exported to ${path}`, 7000);
    shell.showItemInFolder(path);
  }

  private async syncAnnotations(closing = false): Promise<void> {
    const { controller, surface } = this;
    const { adapter } = this.app.vault;
    const source = surface.getCurrentSource?.();
    if (!source?.path.toLowerCase().endsWith(".pdf") || !(adapter instanceof FileSystemAdapter) || !controller) return;
    await controller.withAnnotationEdits(source.hash, async () => {
      const state = await controller.refresh();
      if (this.controller !== controller || state.pdfHash !== source.hash) return;
      const marks = state.annotations.filter((annotation) => !annotation.embeddedAnnotationId).map((annotation): PdfSyncMark => ({
        id: annotation.annotationId,
        page: annotation.page,
        type: annotation.type === "region" ? "region" : (annotation.textMark ?? DEFAULT_TEXT_MARK).style,
        rects: annotation.rects.map((rect) => pdfSyncRect(rect, surface.getPageTransform(annotation.page))),
        color: annotationColor(annotation),
        text: annotationSummary(annotation.analysisMarkdown),
        legacyText: annotation.selectedText
      }));
      const fs = this.plugin.vaultFileSystem;
      const directory = joinVaultPath(this.plugin.settings.annotationsRoot, source.hash);
      const folders = await fs.exists(directory) ? await fs.list?.(directory) ?? [] : [];
      const deleted = folders.flatMap((path) => /(?:^|\/)\.deleted-(ann-[a-f0-9]{24})$/.exec(path)?.[1] ?? []);
      const path = surface.getCurrentSource?.()?.path;
      if (!path || !(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) return;
      const { updated, conflicts } = await syncPdfAnnotations(adapter.getFullPath(path), source.hash, marks, deleted);
      if (conflicts) {
        new Notice(`PDF sync saved ${updated} changes and kept ${conflicts} conflicting annotations as edited in the PDF.`);
        return;
      }
      if (updated || !closing) new Notice(updated ? `Synced ${updated} annotation changes to the original PDF.` : "The original PDF is up to date.");
    });
  }

  private readAnnotationCapture(root: string, pdfHash: string, id: string): Promise<ArrayBuffer> {
    return this.plugin.vaultFileSystem.readBinary(
      joinVaultPath(annotationDirectory(root, pdfHash, id), "capture.png")
    );
  }

  refreshHotkeyLabels(): void {
    for (const [action, button] of this.hotkeyButtons) {
      const key = this.plugin.settings.hotkeys[action];
      button.setAttribute("aria-label", `${WORKBENCH_HOTKEYS[action].label} (${key})`);
      button.setAttribute("aria-keyshortcuts", key.replace(/^Ctrl\+/, "Control+").replace(/\+$/, "Plus"));
    }
  }

  private onWorkbenchHotkey(event: KeyboardEvent): void {
    if (event.defaultPrevented || this.app.workspace.getActiveViewOfType(PdfWorkbenchView) !== this) {
      return;
    }
    const target = event.targetNode;
    if (target?.instanceOf(HTMLElement) &&
        (target.isContentEditable || target.closest("input, textarea, select, .modal-container, .menu"))) {
      return;
    }
    const key = workbenchHotkeyFromEvent(event);
    for (const [action, button] of this.hotkeyButtons) {
      if (!button.disabled && this.plugin.settings.hotkeys[action] === key) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          if ((action === "underline" || action === "highlight") && this.controller &&
              this.interactions?.captureCursorSelection({ ...this.textMark, style: action })) {
            return;
          }
          button.click();
        }
        return;
      }
    }
  }

  private toolButton(parent: HTMLElement, action: WorkbenchAction | "fitWidth", icon: string | null, click: () => void): HTMLButtonElement {
    const label = action === "fitWidth" ? "Fit width" : WORKBENCH_HOTKEYS[action].label;
    const button = parent.createEl("button", {
      cls: "pdf-agent-tool",
      text: icon ? undefined : label,
      attr: { type: "button", "aria-label": label }
    });
    if (icon) {
      setIcon(button, icon);
    }
    this.registerDomEvent(button, "click", click);
    if (action !== "fitWidth") {
      this.hotkeyButtons.set(action, button);
    }
    return button;
  }

  private addSidebarControls(toolbar: HTMLElement, side: HTMLElement): { updateSplitter(): void; showSidebar(): void } {
    const owner = side.ownerDocument;
    const widthProperty = "--pdf-agent-sidebar-width";
    const toggle = this.toolButton(toolbar, "sidebar", "panel-right", () => setCollapsed(!side.hidden));
    toggle.setAttribute("aria-controls", side.id);
    toggle.setAttribute("aria-expanded", "true");
    const splitter = this.root.createDiv({
      cls: "pdf-agent-sidebar-divider",
      attr: {
        role: "separator",
        tabindex: "0",
        "aria-label": "Annotations",
        "aria-controls": side.id,
        "aria-orientation": "vertical",
        "aria-valuemin": "0",
        "aria-valuemax": "60",
        "aria-valuenow": "0"
      }
    });
    let drag: { pointerId: number; startX: number; startWidth: number; previousWidth: string; direction: number } | undefined;
    const updateSplitter = () => {
      const percent = this.root.clientWidth ? Math.round(100 * side.offsetWidth / this.root.clientWidth) : 0;
      splitter.setAttribute("aria-valuenow", String(percent));
    };
    const setCollapsed = (collapsed: boolean) => {
      const focused = owner.activeElement;
      if (collapsed && (side.contains(focused) || (!drag && focused === splitter))) {
        toggle.focus({ preventScroll: true });
      }
      side.hidden = collapsed;
      splitter.hidden = collapsed && !drag;
      this.root.classList.toggle("pdf-agent-sidebar-collapsed", collapsed);
      toggle.setAttribute("aria-expanded", String(!collapsed));
    };
    const setWidth = (width: number) => {
      this.root.setCssProps({ [widthProperty]: `${Math.min(width, this.root.clientWidth * 0.6)}px` });
    };
    const direction = () => this.root.ownerDocument.defaultView?.getComputedStyle(this.root).direction === "rtl" ? -1 : 1;

    this.registerDomEvent(splitter, "pointerdown", (event) => {
      if (event.button !== 0 || drag) {
        return;
      }
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: side.offsetWidth,
        previousWidth: this.root.style.getPropertyValue(widthProperty),
        direction: direction()
      };
      splitter.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    this.registerDomEvent(owner, "pointermove", (event) => {
      if (!drag || event.pointerId !== drag.pointerId) {
        return;
      }
      const width = drag.startWidth + (drag.startX - event.clientX) * drag.direction;
      if (width > 24) {
        setWidth(width);
      }
      const collapsed = width <= 24;
      if (collapsed !== side.hidden) {
        setCollapsed(collapsed);
      }
    }, { capture: true });
    const finishDrag = (event: PointerEvent) => {
      if (drag?.pointerId !== event.pointerId) {
        return;
      }
      if (side.hidden) {
        this.root.setCssProps({ [widthProperty]: drag.previousWidth });
      }
      drag = undefined;
      if (side.hidden) {
        setCollapsed(true);
      }
    };
    this.registerDomEvent(owner, "pointerup", finishDrag, { capture: true });
    this.registerDomEvent(owner, "pointercancel", finishDrag, { capture: true });
    this.registerDomEvent(splitter, "keydown", (event) => {
      switch (event.key) {
        case "ArrowLeft":
        case "ArrowRight": {
          const step = (event.key === "ArrowLeft" ? 24 : -24) * direction();
          setWidth(side.offsetWidth + step);
          break;
        }
        case "Enter":
          setCollapsed(!side.hidden);
          break;
        case "Home":
          setCollapsed(true);
          break;
        case "End":
          setWidth(this.root.clientWidth);
          setCollapsed(false);
          break;
        default:
          return;
      }
      event.preventDefault();
    });
    return { updateSplitter, showSidebar: () => setCollapsed(false) };
  }

  private addTextMarkTools(parent: HTMLElement): () => void {
    const styleButtons = new Map<TextMark["style"], HTMLButtonElement>();
    const swatches = new Map<string, HTMLButtonElement>();
    const custom = parent.ownerDocument.createElement("input");
    custom.type = "color";
    custom.className = "pdf-agent-custom-color";
    custom.dataset.testid = "pdf-agent-text-color";
    custom.setAttribute("aria-label", "Custom annotation color");

    const updateControls = () => {
      const textMode = this.interactions?.mode === "select";
      styleButtons.forEach((button, style) => button.setAttribute("aria-pressed", String(textMode && style === this.textMark.style)));
      swatches.forEach((button, color) => button.setAttribute("aria-pressed", String(color === this.textMark.color)));
      custom.value = this.textMark.color;
    };
    const choose = (mark: TextMark) => {
      this.textMark = mark;
      this.plugin.settings = { ...this.plugin.settings, textMark: mark };
      updateControls();
      void this.plugin.persistSettings().catch(notifyWorkbenchFailure);
    };

    for (const [style, icon] of [["underline", "underline"], ["highlight", "highlighter"]] as const) {
      const button = this.toolButton(parent, style, icon, () => {
        this.interactions?.setTextMode("select");
        choose({ ...this.textMark, style });
      });
      button.dataset.testid = `pdf-agent-${style}`;
      styleButtons.set(style, button);
    }
    const palette = parent.createDiv({ cls: "pdf-agent-palette", attr: { role: "group", "aria-label": "Annotation colors" } });
    for (const [, color, action] of MARK_COLORS) {
      const button = this.toolButton(palette, action, null, () => choose({ ...this.textMark, color }));
      button.textContent = "";
      button.classList.add("pdf-agent-swatch");
      button.style.setProperty("--pdf-agent-mark-color", color);
      swatches.set(color, button);
    }
    palette.append(custom);
    this.registerDomEvent(custom, "change", () => choose({ ...this.textMark, color: custom.value }));
    return updateControls;
  }

  private bindWheelZoom(): void {
    const view = this.reader.ownerDocument.defaultView;
    if (!view) return;
    let frame: number | undefined;
    let delta = 0;
    let anchor: { x: number; y: number };
    this.registerDomEvent(this.reader, "wheel", (event) => {
      if (!event.ctrlKey || !event.deltaY || !this.controller) return;
      event.preventDefault();
      event.stopPropagation();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
        event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? this.reader.clientHeight : 1;
      delta += event.deltaY * unit;
      anchor = { x: event.clientX, y: event.clientY };
      if (frame !== undefined) return;
      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        this.setZoom(this.zoomPercent * Math.exp(-delta / 600), anchor);
        delta = 0;
      });
    }, { passive: false });
    this.register(() => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
    });
  }

  private setZoom(percent: number, anchor?: { x: number; y: number }): void {
    this.zoomPercent = Math.min(300, Math.max(50, percent));
    this.zoomLabel.value = `${Math.round(this.zoomPercent)}%`;
    this.applyZoom(true, anchor);
    this.heatmap?.settle();
    this.visibility?.update();
    this.updateReadingProgress();
  }

  private applyZoom(preserveCenter = true, anchor?: { x: number; y: number }): void {
    const view = this.reader.ownerDocument.defaultView;
    const flow = this.surface.kind === "document";
    if (!view || (!flow && !this.pageWidth) || !this.reader.clientWidth) {
      return;
    }
    const style = view.getComputedStyle(this.reader);
    const width = this.reader.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
    if (width <= 0) {
      return;
    }
    const zoom = (flow ? 1 : width / this.pageWidth) * this.zoomPercent / 100;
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
      const x = anchor?.x ?? reader.left + this.reader.clientWidth / 2;
      const y = anchor?.y ?? reader.top + this.reader.clientHeight / 2;
      const ratio = zoom / previousZoom;
      this.reader.scrollBy({
        left: after.left + (x - previous.left) * ratio - x,
        top: after.top + (y - previous.top) * ratio - y,
        behavior: "instant"
      });
    }
  }

  private render(state: PdfWorkbenchState): void {
    this.status.textContent = state.regeneratingAll ? "Regenerating all conclusions" : statusText(state.status, state.error);
    this.status.hidden = !state.regeneratingAll && state.status !== "capturing" && state.status !== "analyzing" && state.status !== "error";
    this.root.dataset.pdfAgentState = state.status;
    this.updateRegenerateAllButton();
    this.renderOverlays(state);
    this.renderAnnotationResults(state);
  }

  private renderAnnotationResults(state: PdfWorkbenchState): void {
    const filter = this.filterSelect.value;
    this.updateFilterColors(state.annotations, filter);
    const conclusionIds = new Set(state.annotations.filter(({ analysisMarkdown }) => analysisMarkdown !== undefined).map(({ annotationId }) => annotationId));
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
    this.annotationMarkers.clear();
    const markers = this.annotationTrack.ownerDocument.createDocumentFragment();
    const glance = this.annotationGlance.ownerDocument.createDocumentFragment();
    for (const annotation of state.annotations) {
      // A revised online PDF may no longer contain a previously annotated page.
      if (annotation.page > this.pageCount) continue;
      const descriptor = this.surface.getPageDescriptor(annotation.page);
      const style = annotation.type === "text" ? (annotation.textMark ?? DEFAULT_TEXT_MARK).style : "region";
      const color = annotationColor(annotation);
      const rects = this.overlayRects(annotation, descriptor);
      const overlays = (style === "region" ? rects : distinctTextRects(rects)).map((viewport) =>
        this.addOverlay(descriptor, viewport, style, color, annotation.annotationId));
      const anchor = overlays[0];
      if (!anchor) continue;

      const source = `${descriptor.label}: ${annotation.selectedText?.replace(/\s+/g, " ").slice(0, 100) ?? "Region capture"}`;
      const summary = annotationSummary(annotation.analysisMarkdown);
      if (annotation.analysisMarkdown) {
        const excerpt = conclusionExcerpt(annotation.analysisMarkdown);
        const tooltip = summary && !excerpt.startsWith(summary) ? [summary, excerpt].filter(Boolean).join("\n\n") : excerpt;
        if (tooltip) {
          for (const overlay of overlays) setTooltip(overlay, tooltip, { classes: ["pdf-agent-annotation-tooltip"] });
        }
      }
      const label = summary ? `${summary}\n\n${source}` : source;
      const buttons = [markers, glance].map((fragment) => {
        const placement = fragment === markers ? "left" : "top";
        const marker = fragment.createEl("button", {
          cls: "pdf-agent-annotation-marker",
          attr: { type: "button", "aria-label": label, "data-tooltip-position": placement }
        });
        if (summary) setTooltip(marker, label, { placement, classes: ["pdf-agent-annotation-tooltip"] });
        marker.dataset.annotationLabel = label;
        marker.style.setProperty("--pdf-agent-mark-color", color);
        marker.addEventListener("click", () => void this.controller?.navigateTo(annotation.annotationId).catch(notifyWorkbenchFailure));
        return marker;
      });
      this.annotationMarkers.set(anchor, { page: descriptor, markers: buttons });
    }
    this.annotationTrack.replaceChildren(markers);
    this.annotationGlance.replaceChildren(glance);
    this.annotationTrack.hidden = this.annotationMarkers.size === 0;
    this.positionAnnotationMarkers();
  }

  private positionAnnotationMarkers(): void {
    if (!this.annotationMarkers.size) return;
    const surface = this.pdfSurface.getBoundingClientRect();
    if (!surface.height) return;
    const range = this.sectionStrip?.visibleRange;
    const sidebar: { marker: HTMLButtonElement; percent: number }[] = [];
    const vertical = Array.from(this.annotationMarkers, ([anchor, { page, markers }]) => {
      const rect = anchor.getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      const [marginMarker, sidebarMarker] = markers;
      const pageRect = page.element.getBoundingClientRect();
      const percent = range && sectionMarkerPosition(page.page, (center - pageRect.top) / (pageRect.height || 1), range);
      sidebarMarker.hidden = percent === undefined;
      if (percent !== undefined) sidebar.push({ marker: sidebarMarker, percent });
      return { marker: marginMarker, percent: 100 * (center - surface.top) / surface.height };
    });
    const tracks = [
      [vertical, this.annotationTrack.getBoundingClientRect().height],
      [sidebar, this.annotationGlance.getBoundingClientRect().width]
    ] as const;
    for (const [positions, span] of tracks) {
      const layout = annotationMarkerLayout(positions.map(({ percent }) => percent), span);
      for (const [positionIndex, { marker, percent }] of positions.entries()) {
        const { offset, index, count } = layout[positionIndex];
        const label = marker.dataset.annotationLabel ?? "Annotation";
        marker.style.setProperty("--pdf-agent-marker-position", `${percent}%`);
        marker.style.setProperty("--pdf-agent-marker-offset", `${offset}px`);
        marker.setAttribute("aria-label", count > 1 ? `${label}. Annotation ${index} of ${count} near this position.` : label);
      }
    }
  }

  private clearAnnotationMarkers(): void {
    this.annotationTrack.hidden = true;
    this.annotationTrack.replaceChildren();
    this.annotationGlance.replaceChildren();
    this.annotationMarkers.clear();
  }

  private updateReadingProgress(): void {
    if (this.readingSummary.hidden || !this.reader.clientHeight) return;
    const maxScroll = this.reader.scrollHeight - this.reader.clientHeight;
    const percent = maxScroll > 0 ? Math.max(0, Math.min(100, Math.round(100 * this.reader.scrollTop / maxScroll))) : 100;
    const viewport = this.reader.getBoundingClientRect();
    const page = this.pdfSurface.getBoundingClientRect();
    const center = (Math.max(viewport.top, page.top) + Math.min(viewport.bottom, page.bottom)) / 2;
    const position = page.height ? Math.min(100, Math.max(0, 100 * (center - page.top) / page.height)) : 0;
    this.readingProgress.valueAsNumber = position;
    this.heatTrack.style.setProperty("--pdf-agent-position", `${position}%`);
    this.readingProgress.disabled = maxScroll <= 0;
    this.readingProgress.setAttribute("aria-valuetext", `${percent}%`);
    this.readingPercentage.setText(`${percent}%`);
    if (this.trailPositionTimer === undefined && this.isActiveReader()) {
      this.trailPositionTimer = window.setTimeout(() => {
        this.trailPositionTimer = undefined;
        this.recordReadingPosition();
      }, 150);
    }
  }

  private isActiveReader(): boolean {
    return !this.readingSummary.hidden && this.app.workspace.getActiveViewOfType(PdfWorkbenchView) === this;
  }

  private recordReadingPosition(activate = false): void {
    const source = this.surface.getCurrentSource?.();
    if (!source || !this.isActiveReader() || !this.reader.clientHeight || !this.reader.clientWidth) return;
    if (this.pendingResume) {
      restoreReadingPosition(this.reader, this.pdfSurface, this.pendingResume);
      this.pendingResume = undefined;
    }
    const position = visibleReadingPosition(this.reader, this.pdfSurface, this.surface.kind === "document");
    const path = this.file?.path ?? source.path;
    if (position) {
      const { page, textOffset, paragraph } = position;
      const target = this.surface.getPageDescriptor(page ?? 1).element.getBoundingClientRect();
      const viewport = this.reader.getBoundingClientRect();
      const fraction = target.height > 0 ? Math.round(1000 * Math.max(0, Math.min(1,
        (viewport.top + viewport.height / 2 - target.top) / target.height))) / 1000 : undefined;
      this.plugin.recentReading.record({ path, page, textOffset, paragraph, fraction });
    }
    const key = JSON.stringify(position);
    if (activate || position && key !== this.lastTrailPosition) {
      this.lastTrailPosition = key;
      this.plugin.readingTrail.read(this, path, position);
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
      overlay.setAttribute("aria-label", "Show annotation and conclusion");
    } else {
      overlay.setAttribute("aria-hidden", "true");
    }
    return overlay;
  }

  private openAnnotationMenu(event: MouseEvent): void {
    const overlay = annotationOverlay(event, true);
    if (!overlay) return;
    const state = this.controller?.getState();
    const annotation = state?.annotations.find((item) => item.annotationId === overlay.dataset.annotationId);
    if (!annotation) return;

    event.preventDefault();
    event.stopPropagation();
    this.actionMenu?.hide();
    const menu = Menu.forEvent(event).setUseNativeMenu(false);
    this.actionMenu = menu;
    menu.onHide(() => { this.actionMenu = null; });
    const clipboard = overlay.ownerDocument.defaultView?.navigator.clipboard;
    const { annotationId, selectedText } = annotation;
    const pdfHash = state?.pdfHash;
    menu.addItem((item) => {
      item.setTitle("Copy text").setIcon("copy");
      if (clipboard?.writeText && selectedText) {
        item.onClick(() => void clipboard.writeText(selectedText).catch(notifyWorkbenchFailure));
      } else {
        item.setDisabled(true);
      }
    });
    menu.addItem((item) => {
      item.setTitle("Copy image").setIcon("image");
      if (clipboard?.write && typeof ClipboardItem !== "undefined" && pdfHash && this.surface.kind !== "document") {
        item.onClick(() => void this.copyAnnotationImage(clipboard, pdfHash, annotationId).catch(notifyWorkbenchFailure));
      } else {
        item.setDisabled(true);
      }
    });
    menu.addSeparator();
    menu.addItem((item) => item.setTitle("Add to conclusion").setIcon("square-pen").onClick(() => {
      this.openAppendixEditor(annotation.annotationId);
    }));
    menu.addItem((item) => {
      item.setTitle("Edit conclusion").setIcon("pencil").setDisabled(!pdfHash || annotation.analysisMarkdown === undefined);
      if (pdfHash && annotation.analysisMarkdown !== undefined) {
        item.onClick(() => {
          const directory = analysisArtifactDirectory(this.plugin.settings.annotationsRoot, pdfHash, annotationId);
          void this.editConclusion(joinVaultPath(directory, "analysis.md")).catch(notifyWorkbenchFailure);
        });
      }
    });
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
    if (event.button === 2) {
      menu.showAtMouseEvent(event);
    } else {
      const bounds = overlay.getBoundingClientRect();
      menu.showAtPosition({ x: bounds.left, y: bounds.bottom }, overlay.ownerDocument);
    }
  }

  private async copyAnnotationImage(clipboard: Clipboard, pdfHash: string, id: string): Promise<void> {
    // Start the clipboard write during the click, before the vault read completes.
    const png = this.readAnnotationCapture(this.plugin.settings.annotationsRoot, pdfHash, id)
      .then((bytes) => new Blob([bytes], { type: "image/png" }));
    await clipboard.write([new ClipboardItem({ "image/png": png })]);
  }

  private openAppendixEditor(id: string): void {
    const controller = this.controller;
    const pdfHash = controller?.getState().pdfHash;
    if (!controller || !pdfHash) return;
    const directory = analysisArtifactDirectory(this.plugin.settings.annotationsRoot, pdfHash, id);
    const link = `${joinVaultPath(directory, APPENDIX_FILE)}#appendix`;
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
        const content = this.root.ownerDocument.createDocumentFragment();
        content.createEl("p", { text: "Added to conclusion appendix." });
        new ButtonComponent(content.createDiv()).setButtonText("Open appendix").onClick(() => {
          void this.app.workspace.openLinkText(link, "", "tab").catch(notifyWorkbenchFailure);
        });
        new Notice(content, 9000);
      }).catch((error: unknown) => {
        notifyWorkbenchFailure(error);
        add.setDisabled(false);
        input.focus();
      });
    });
    this.showAnnotationModal(modal);
    input.focus();
  }

  private openAnnotationChat(annotation: WorkbenchAnnotationViewModel, restart?: AnnotationChatOptions): void {
    const controller = this.controller;
    const pdfHash = controller?.getState().pdfHash;
    const source = this.surface.getCurrentSource?.();
    if (!controller || !pdfHash || !source) return;
    const { annotationId, page, selectedText, textAnchor } = annotation;
    this.showSidebar();
    if (!restart && this.activeChat?.annotationId === annotationId) {
      this.activeChat.focus();
      return;
    }
    this.annotationModal?.close();
    this.closeAnnotationChat();
    this.recordReadingPosition();
    const text = page <= this.pageCount ? pdfPageText(this.surface.getPageDescriptor(page).element) : "";
    const start = Math.max(0, (annotation.textAnchor?.start ?? 0) - 5000);
    const pageText = text.slice(start, start + 12000);
    const previous = restart ? undefined : this.annotationChats.get(annotationId);
    const conversation = previous ?? { id: crypto.randomUUID(), turns: [], savedTurns: 0 };
    this.annotationChats.set(annotationId, conversation);
    const directory = analysisArtifactDirectory(this.plugin.settings.annotationsRoot, pdfHash, annotationId);
    this.results.hidden = true;
    this.chatPanel.hidden = false;
    this.root.classList.add("pdf-agent-chat-open");
    const chat = mountAnnotationChat(this.app, this, this.chatPanel, () => {
      this.closeAnnotationChat();
      this.reader.focus({ preventScroll: true });
    }, (options) => this.openAnnotationChat(annotation, options), {
      page, pageText, selectedText, summary: annotationSummary(annotation.analysisMarkdown), sourcePath: joinVaultPath(directory, "analysis.md"),
      useReadingTrail: restart?.useReadingTrail ?? this.plugin.settings.useReadingTrail,
      searchFullDocumentByDefault: restart?.searchFullDocumentByDefault ?? this.plugin.settings.searchFullDocumentByDefault
    }, conversation,
      (question, searchWholePdf, useReadingTrail, signal, onDelta, onSearchResults, reference) => askAboutAnnotation(this.plugin.vaultFileSystem, this.plugin.settings, this.plugin.secrets,
        {
          annotationId, pdfHash, pageText, question, reference, history: conversation.turns,
          trail: { store: this.plugin.readingTrail, use: useReadingTrail, source: {
            document: this.file?.path ?? source.path, ...(textAnchor ? { textOffset: textAnchor.start } : { page })
          } },
          searchPdf: searchWholePdf ? (terms) => {
            const hits = searchPdfText(Array.from(this.pdfSurface.querySelectorAll<HTMLElement>("[data-pdf-agent-page]"),
              (element) => ({ page: Number(element.dataset.pdfAgentPage), text: pdfPageText(element) })), terms);
            onSearchResults(hits);
            return hits;
          } : undefined
        }, signal, onDelta).then((answer) => {
          this.plugin.readingActivity?.aiCompleted();
          return answer;
        }),
      (entry) => controller.appendToConclusion(annotationId, entry, conversation.id)
    );
    this.activeChat = { ...chat, annotationId };
    chat.focus();
  }

  private closeAnnotationChat(): void {
    if (!this.activeChat) return;
    this.activeChat.dispose();
    this.activeChat = undefined;
    this.root.classList.remove("pdf-agent-chat-open");
    this.chatPanel.hidden = true;
    this.results.hidden = false;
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
    if (annotation.textAnchor) {
      return Array.from(documentQuoteRanges(page.textLayer, annotation.textAnchor)).flatMap((range) => measureTextRange(range, page.element));
    }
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
    this.noteSourceResize?.disconnect();
    const updateToggles = new Map<Element, () => void>();
    const resize = this.noteSourceResize = new ResizeObserver((entries) => {
      for (const { target } of entries) updateToggles.get(target)?.();
    });
    this.notes.replaceChildren();
    this.loadingIndicators.clear();
    const pattern = annotationSearchPattern(this.searchQuery);
    if (this.hasAnnotationFilter && !annotations.length) {
      this.notes.createDiv({ cls: "pdf-agent-search-empty", text: "No matching annotations." });
    }
    let page: number | undefined;
    let group = this.notes;
    for (const annotation of [...annotations].sort((a, b) => a.page - b.page)) {
      if (page !== annotation.page) {
        page = annotation.page;
        group = this.notes.createDiv("pdf-agent-note-group");
        group.createEl("h3", { text: this.surface.kind === "document" ? "Document" : `Page ${page}`, cls: "pdf-agent-note-page" });
      }
      const row = group.createDiv("pdf-agent-note-row");
      row.dataset.annotationId = annotation.annotationId;
      const summary = annotationSummary(annotation.analysisMarkdown);
      if (summary) {
        row.classList.add("has-summary");
        highlightSearchMatches(row.createEl("p", { cls: "pdf-agent-note-summary", text: summary }), pattern);
      }
      const preview = row.createDiv("pdf-agent-note-preview");
      const button = preview.createEl("button", { cls: "pdf-agent-note-link", attr: { type: "button" } });
      button.dataset.testid = "pdf-agent-note-link";
      const text = button.createSpan({ cls: "pdf-agent-note-text", text: annotation.selectedText ?? "Region" });
      button.setAttribute("aria-label", `${this.surface.kind === "document" ? "Document" : `Page ${page}`}: ${text.textContent ?? "Region"}`);
      highlightSearchMatches(text, pattern);
      if (pdfHash && annotation.type === "region") {
        button.classList.add("pdf-agent-region-note-link");
        const path = joinVaultPath(annotationDirectory(this.plugin.settings.annotationsRoot, pdfHash, annotation.annotationId), "capture.png");
        const image = button.createEl("img", {
          cls: "pdf-agent-region-image",
          attr: { alt: "", loading: "lazy", decoding: "async" }
        });
        image.addEventListener("error", () => image.remove(), { once: true });
        image.src = this.app.vault.adapter.getResourcePath(path);
      }
      row.style.setProperty("--pdf-agent-mark-color", annotationColor(annotation));
      button.addEventListener("click", () => void this.controller?.navigateTo(annotation.annotationId).catch(notifyWorkbenchFailure));
      const toggle = row.createEl("button", { cls: "pdf-agent-note-toggle", attr: { type: "button", hidden: "" } });
      let expanded = this.expandedNoteSources.has(annotation.annotationId);
      let revealMatch = Boolean(pattern?.test(annotation.selectedText ?? ""));
      const showPreview = () => {
        preview.classList.toggle("is-expanded", expanded);
        toggle.setAttribute("aria-expanded", String(expanded));
        toggle.setText(expanded ? "Show less" : "Show more");
      };
      const updateToggle = () => {
        const clipped = button.offsetHeight > preview.clientHeight;
        if (clipped && revealMatch) {
          revealMatch = false;
          expanded = true;
          showPreview();
        }
        toggle.hidden = !expanded && !clipped;
      };
      showPreview();
      toggle.addEventListener("click", () => {
        revealMatch = false;
        expanded = !expanded;
        if (expanded) this.expandedNoteSources.add(annotation.annotationId);
        else this.expandedNoteSources.delete(annotation.annotationId);
        showPreview();
        updateToggle();
        if (toggle.hidden) button.focus();
      });
      updateToggles.set(button, updateToggle);
      resize.observe(button);
      const deleteButton = row.createEl("button", {
        cls: "pdf-agent-note-delete",
        attr: { type: "button", "aria-label": `Delete annotation: ${annotation.selectedText?.slice(0, 80) ?? `region on page ${annotation.page}`}` }
      });
      deleteButton.dataset.testid = "pdf-agent-note-delete";
      setIcon(deleteButton, "x");
      deleteButton.addEventListener("click", async () => {
        deleteButton.disabled = true;
        try {
          await this.controller?.deleteAnnotation(annotation.annotationId);
          this.legacyAnchors.delete(annotation.annotationId);
          if (this.activeChat?.annotationId === annotation.annotationId) this.closeAnnotationChat();
          this.annotationChats.delete(annotation.annotationId);
          this.expandedNoteSources.delete(annotation.annotationId);
        } catch (error) {
          deleteButton.disabled = false;
          notifyWorkbenchFailure(error);
        }
      });
      const markdown = annotation.analysisMarkdown;
      const hasConclusion = Boolean(markdown && splitConclusion(markdown).conclusion.trim());
      if (pdfHash && markdown !== undefined) {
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
      const component = this.addChild(new Component());
      const directory = analysisArtifactDirectory(this.plugin.settings.annotationsRoot, pdfHash, id);
      const path = joinVaultPath(directory, "analysis.md");
      component.registerDomEvent(article, "click", (event) => {
        const target = event.targetNode;
        const link = target?.instanceOf(Element) ? target.closest("a.internal-link") : null;
        if (link?.getAttribute("data-href") !== `./${APPENDIX_FILE}`) return;
        event.preventDefault();
        event.stopPropagation();
        void this.app.workspace.openLinkText(`./${APPENDIX_FILE}`, path, "tab").catch(notifyWorkbenchFailure);
      });
      for (const [label, icon] of [["Edit conclusion", "pencil"], ["Regenerate conclusion", "rotate-cw"]] as const) {
        if (icon === "rotate-cw" && !hasConclusion) continue;
        const button = actions.createEl("button", { cls: "clickable-icon", attr: { type: "button", "aria-label": label } });
        setIcon(button, icon);
        component.registerDomEvent(button, "click", () => {
          if (icon === "pencil") {
            void this.editConclusion(path).catch(notifyWorkbenchFailure);
          } else {
            void this.retryAnalysis(button, id, true);
          }
        });
      }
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
        void MarkdownRenderer.render(this.app, normalizeConclusionMath(markdown), article, path, conclusion.component)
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

  private async editConclusion(path: string): Promise<void> {
    const file = this.app.vault.getFileByPath(path);
    if (!file) throw new Error("Conclusion file is unavailable.");
    await this.app.workspace.getLeaf("tab").openFile(file, { active: true, state: { mode: "source" } });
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

  private async retryAnalysis(button: HTMLButtonElement, id: string, reread = false): Promise<void> {
    button.disabled = true;
    try {
      if (reread) {
        this.recordReadingPosition();
        await this.controller?.reanalyze(id);
      } else {
        await this.controller?.retryQueuedAnalysis(id);
      }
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
    this.updateRegenerateAllButton();
    this.updateAnalysisLoading();
  }

  private updateRegenerateAllButton(): void {
    const state = this.controller?.getState();
    this.regenerateAllButton.disabled = !state?.annotations.length || state.regeneratingAll
      || state.status === "analyzing" || state.status === "capturing" || this.runningAnalyses.size > 0;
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

function annotationOverlay(event: MouseEvent, allowInAnyMode = false): HTMLButtonElement | null {
  const target = event.targetNode;
  if (!target?.instanceOf(Element)) return null;
  const selector = "button.pdf-agent-overlay[data-annotation-id]";
  const direct = target.closest<HTMLButtonElement>(selector);
  if (direct) return direct;
  if (!allowInAnyMode && (!target.closest(".pdf-agent-text-layer") || target.closest('[data-pdf-agent-cursor-mode="true"]'))) return null;
  const page = target.closest("[data-pdf-agent-page]");
  const overlays = page?.querySelectorAll<HTMLButtonElement>(selector);
  return Array.from(overlays ?? []).reverse().find((overlay) => {
    const { left, top, right, bottom } = overlay.getBoundingClientRect();
    return event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom;
  }) ?? null;
}

function pdfPageText(page: HTMLElement): string {
  const documentText = page.querySelector<HTMLElement>(".pdf-agent-document-text");
  if (documentText) return documentText.innerText;
  return Array.from(page.querySelectorAll("[data-testid='pdf-agent-text-run']"), (run) => run.textContent ?? "").join(" ");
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
