import { FuzzySuggestModal, Notice, Plugin, TFile, type App, type FuzzyMatch, type TAbstractFile } from "obsidian";
import { ObsidianSecretStore, loadSettings, saveSettings, type PdfContextualAnnotationSettings, type SecretStore } from "./settings/plugin-settings";
import { PdfContextualAnnotationSettingTab } from "./settings/settings-tab";
import { PDF_WORKBENCH_VIEW_TYPE } from "./integration/pdf/pdf-surface-adapter";
import { renameDocument } from "./integration/document/rename-document";
import { isReadingDocument, READING_EXTENSIONS } from "./integration/document/formats";
import { createOrFindUrlShortcut, openUrlDocumentModal } from "./integration/document/url-document-shortcut";
import { ObsidianVaultFileSystem } from "./storage/obsidian-vault-file-system";
import { RecoveryStore } from "./storage/recovery-store";
import { ReadingTrail } from "./storage/reading-trail";
import { ReadingActivity } from "./storage/reading-activity";
import { registerReadingDashboard } from "./views/reading-dashboard";
import { ProviderClient } from "./analysis/provider/provider-client";
import { createProviderConfig } from "./analysis/provider/provider-config";
import type { VaultFileSystem } from "./storage/write-plan";
import { FileReadingBadges } from "./views/file-reading-badges";
import { addFileRiskMenu, FileProtection, showFileRisk, type FileRisk } from "./views/file-protection";
import { registerKnowledgeGraph } from "./views/knowledge-graph";
import { registerKnowledgeMaps } from "./views/knowledge-map-modal";
import { knowledgeNodePreview } from "./views/knowledge-node-preview";
import { notifyWorkbenchFailure, PdfWorkbenchView } from "./views/pdf-workbench-view";

export interface PluginStartupDependencies {
  readonly now?: () => string;
  readonly createRecoveryStore?: (fs: VaultFileSystem, annotationsRoot: string) => { recover(now: string): Promise<unknown> };
}

export default class PdfContextualAnnotationPlugin extends Plugin {
  declare settings: PdfContextualAnnotationSettings;
  secrets!: SecretStore;
  vaultFileSystem!: VaultFileSystem;
  readingTrail!: ReadingTrail;
  readingActivity!: ReadingActivity;
  fileReadingBadges!: FileReadingBadges;
  private fileProtection!: FileProtection;
  private readonly startupDependencies: PluginStartupDependencies;
  private pendingSettingsSave = Promise.resolve();
  private pendingDocumentRename = Promise.resolve();

  constructor(app: ConstructorParameters<typeof Plugin>[0], manifest: ConstructorParameters<typeof Plugin>[1], startupDependencies: PluginStartupDependencies = {}) {
    super(app, manifest);
    this.startupDependencies = startupDependencies;
  }

  async onload(): Promise<void> {
    this.settings = await loadSettings(this);
    this.secrets = new ObsidianSecretStore(this.app);
    this.vaultFileSystem = new ObsidianVaultFileSystem(this.app.vault);
    const pluginDir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    this.readingTrail = new ReadingTrail(this.vaultFileSystem, `${pluginDir}/reading-trail.json`,
      () => this.settings.readingTrailLimit, notifyWorkbenchFailure);
    await this.readingTrail.trim();
    this.readingActivity = new ReadingActivity(this.app, notifyWorkbenchFailure);
    await this.recoverStartupState();
    this.addSettingTab(new PdfContextualAnnotationSettingTab(this.app, this));
    this.fileProtection = new FileProtection(this.app.metadataCache);
    this.fileReadingBadges = new FileReadingBadges(this.app, this.vaultFileSystem, () => this.settings.annotationsRoot, notifyWorkbenchFailure,
      (path) => this.fileProtection.risk(path));
    this.register(() => this.fileReadingBadges.stop());
    this.app.workspace.onLayoutReady(() => {
      this.refreshFileProtection();
      this.fileReadingBadges.watch();
      this.readingActivity.start();
      this.registerEvent(this.app.metadataCache.on("resolved", () => this.refreshFileProtection()));
    });
    this.registerEvent(this.app.workspace.on("layout-change", () => this.fileReadingBadges.watch()));
    const documentChanged = (file: TAbstractFile) => {
      if (file instanceof TFile) this.fileReadingBadges.documentChanged(file);
    };
    this.registerEvent(this.app.vault.on("modify", documentChanged));
    this.registerEvent(this.app.vault.on("rename", documentChanged));
    this.registerView(PDF_WORKBENCH_VIEW_TYPE, (leaf) => new PdfWorkbenchView(leaf, this));
    for (const extension of READING_EXTENSIONS) {
      try {
        this.registerExtensions([extension], PDF_WORKBENCH_VIEW_TYPE);
      } catch {
        // The picker and file menu still work when another view owns this extension.
      }
    }
    this.registerHoverLinkSource(PDF_WORKBENCH_VIEW_TYPE, { display: this.manifest.name, defaultMod: false });
    const ribbon = this.addRibbonIcon("file-search", "ReadCopilot: Open document", () => {
      this.pickDocument();
    });
    ribbon.addClass("pdf-agent-vault-picker");
    ribbon.setAttribute("role", "button");
    ribbon.tabIndex = 0;
    this.registerDomEvent(ribbon, "keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        ribbon.click();
      }
    });
    this.addCommand({
      id: "open-pdf-research-workbench",
      name: "Open document",
      callback: () => {
        const file = this.app.workspace.getActiveFile();
        if (file && isReadingDocument(file.extension)) {
          void this.activateWorkbench(file).catch(notifyWorkbenchFailure);
        } else {
          this.pickDocument();
        }
      }
    });
    this.addCommand({
      id: "open-url-document",
      name: "Open URL document",
      callback: () => openUrlDocumentModal(this.app, (url) => this.openUrlDocument(url))
    });
    registerKnowledgeMaps(this, pluginDir);
    registerKnowledgeGraph(this);
    registerReadingDashboard(this, pluginDir);
    this.registerEditorExtension(knowledgeNodePreview);
    this.registerEvent(this.app.workspace.on("file-open", (file) => {
      if (file?.extension !== "md") return;
      const risk = this.fileProtection.risk(file.path);
      if (risk) showFileRisk(risk);
    }));
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      const risk = this.fileProtection.risk(file.path);
      if (risk) addFileRiskMenu(menu, [risk]);
      if (file instanceof TFile && isReadingDocument(file.extension)) {
        menu.addItem((item) => {
          item
            .setTitle("Open in ReadCopilot")
            .setIcon("file-search")
            .onClick(() => void this.activateWorkbench(file).catch(notifyWorkbenchFailure));
        });
        menu.addItem((item) => item
          .setTitle("Renamed with ReadCopilot")
          .setIcon("pencil")
          .onClick(() => this.queueDocumentRename(file)));
      }
    }));
    this.registerEvent(this.app.workspace.on("files-menu", (menu, files) => {
      const risks = files.map(({ path }) => this.fileProtection.risk(path)).filter((risk): risk is FileRisk => risk !== undefined);
      addFileRiskMenu(menu, risks);
    }));
    this.registerDomEvent(this.app.workspace.containerEl, "click", (event) => this.openPdfFromFileExplorer(event), { capture: true });
    if (!this.settings.openPdfFromFileExplorer) {
      const reminder = new Notice("ReadCopilot: To open PDFs with a single click, enable ‘Open PDFs on single click’ in Settings → PDF Read Copilot.", 7000);
      this.register(() => reminder.hide());
    }
  }

  private queueDocumentRename(file: TFile): void {
    this.pendingDocumentRename = this.pendingDocumentRename.then(async () => {
      const progress = new Notice("ReadCopilot: Preparing document name…", 0);
      try {
        const name = await renameDocument(this.app, file, async (openingText) => {
          const config = createProviderConfig(this.settings);
          const apiKey = config.harness ? null : await this.secrets.getProviderApiKey(config.providerId);
          const policy = { ...config.policy, maxRetries: 0, timeoutMs: Math.min(config.policy.timeoutMs, 15_000) };
          const provider = new ProviderClient({ config: { ...config, policy }, apiKey });
          return provider.inferDocumentDetails(openingText, new AbortController().signal);
        });
        new Notice("ReadCopilot: " + name);
      } finally {
        progress.hide();
      }
    }).catch(notifyWorkbenchFailure);
  }

  private pickDocument(): void {
    new VaultDocumentPicker(this.app, (document) => {
      const opening = typeof document === "string" ? this.openUrlDocument(document) : this.activateWorkbench(document);
      void opening.catch(notifyWorkbenchFailure);
    }).open();
  }

  private async openUrlDocument(url: string): Promise<void> {
    await this.activateWorkbench(await createOrFindUrlShortcut(this.app, url));
  }

  private openPdfFromFileExplorer(event: MouseEvent): void {
    if (!this.settings.openPdfFromFileExplorer || event.defaultPrevented || event.button !== 0 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.targetNode;
    if (!target?.instanceOf(HTMLElement) || target.isContentEditable || target.closest("input, textarea, button")) return;
    // shortcut: uses the file explorer markup until Obsidian exposes a pre-open hook.
    const path = target.closest<HTMLElement>(".nav-files-container .nav-file-title[data-path]")?.dataset.path;
    if (!path) return;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file.extension.toLowerCase() !== "pdf") return;
    event.preventDefault();
    event.stopPropagation();
    void this.activateWorkbench(file).catch(notifyWorkbenchFailure);
  }

  private async recoverStartupState(): Promise<void> {
    const recovery = (this.startupDependencies.createRecoveryStore ?? ((fs, annotationsRoot) => new RecoveryStore(fs, annotationsRoot)))(
      this.vaultFileSystem,
      this.settings.annotationsRoot
    );
    await recovery.recover((this.startupDependencies.now ?? (() => new Date().toISOString()))());
  }

  persistSettings(): Promise<void> {
    const settings = this.settings;
    this.refreshFileProtection();
    const save = this.pendingSettingsSave.then(() => saveSettings(this, settings));
    this.pendingSettingsSave = save.catch(() => {});
    return save;
  }

  async setReadingTrailLimit(limit: number): Promise<void> {
    this.settings = { ...this.settings, readingTrailLimit: limit };
    await this.persistSettings();
    await this.readingTrail.trim(limit);
  }

  private refreshFileProtection(): void {
    this.fileProtection.refresh(this.settings.annotationsRoot, this.settings.profileNotePath);
    this.fileReadingBadges.refresh();
  }

  async activateWorkbench(file?: TFile): Promise<PdfWorkbenchView> {
    const leaf = this.app.workspace.getLeaf(true);
    await leaf.setViewState({ type: PDF_WORKBENCH_VIEW_TYPE, active: true, state: file ? { file: file.path } : undefined });
    await this.app.workspace.revealLeaf(leaf);
    const view = leaf.view;
    if (!(view instanceof PdfWorkbenchView)) {
      throw new Error("PDF Read Copilot failed to open");
    }
    return view;
  }
}

class VaultDocumentPicker extends FuzzySuggestModal<TFile | string> {
  constructor(app: App, private readonly openDocument: (document: TFile | string) => void) {
    super(app);
    this.setPlaceholder("Search vault documents or paste a URL");
    this.emptyStateText = "No matching documents";
  }

  getSuggestions(query: string): FuzzyMatch<TFile | string>[] {
    const url = query.trim();
    if (/^https?:\/\//i.test(url)) return [{ item: url, match: { score: 0, matches: [] } }];
    return super.getSuggestions(query);
  }

  getItems(): TFile[] {
    return this.app.vault.getFiles().filter((file) => isReadingDocument(file.extension));
  }

  getItemText(document: TFile | string): string {
    return typeof document === "string" ? `Open URL ${document}` : document.path;
  }

  onChooseItem(document: TFile | string): void {
    this.openDocument(document);
  }
}
