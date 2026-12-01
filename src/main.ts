import { FuzzySuggestModal, Notice, Plugin, TFile, type App } from "obsidian";
import { ObsidianSecretStore, loadSettings, saveSettings, type PdfContextualAnnotationSettings, type SecretStore } from "./settings/plugin-settings";
import { PdfContextualAnnotationSettingTab } from "./settings/settings-tab";
import { PDF_WORKBENCH_VIEW_TYPE } from "./integration/pdf/pdf-surface-adapter";
import { isReadingDocument, READING_EXTENSIONS } from "./integration/document/formats";
import { ObsidianVaultFileSystem } from "./storage/obsidian-vault-file-system";
import { RecoveryStore } from "./storage/recovery-store";
import type { VaultFileSystem } from "./storage/write-plan";
import { notifyWorkbenchFailure, PdfWorkbenchView } from "./views/pdf-workbench-view";

export interface PluginStartupDependencies {
  readonly now?: () => string;
  readonly createRecoveryStore?: (fs: VaultFileSystem, annotationsRoot: string) => { recover(now: string): Promise<unknown> };
}

export default class PdfContextualAnnotationPlugin extends Plugin {
  declare settings: PdfContextualAnnotationSettings;
  secrets!: SecretStore;
  vaultFileSystem!: VaultFileSystem;
  private readonly startupDependencies: PluginStartupDependencies;
  private pendingSettingsSave = Promise.resolve();

  constructor(app: ConstructorParameters<typeof Plugin>[0], manifest: ConstructorParameters<typeof Plugin>[1], startupDependencies: PluginStartupDependencies = {}) {
    super(app, manifest);
    this.startupDependencies = startupDependencies;
  }

  async onload(): Promise<void> {
    this.settings = await loadSettings(this);
    this.secrets = new ObsidianSecretStore(this.app);
    this.vaultFileSystem = new ObsidianVaultFileSystem(this.app.vault);
    await this.recoverStartupState();
    this.addSettingTab(new PdfContextualAnnotationSettingTab(this.app, this));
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
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (file instanceof TFile && isReadingDocument(file.extension)) {
        menu.addItem((item) => {
          item
            .setTitle("Open in ReadCopilot")
            .setIcon("file-search")
            .onClick(() => void this.activateWorkbench(file).catch(notifyWorkbenchFailure));
        });
      }
    }));
    this.registerDomEvent(this.app.workspace.containerEl, "click", (event) => this.openPdfFromFileExplorer(event), { capture: true });
    if (!this.settings.openPdfFromFileExplorer) {
      const reminder = new Notice("ReadCopilot: To open PDFs with a single click, enable ‘Open PDFs on single click’ in Settings → PDF Read Copilot.", 7000);
      this.register(() => reminder.hide());
    }
  }

  private pickDocument(): void {
    new VaultDocumentPicker(this.app, (file) => void this.activateWorkbench(file).catch(notifyWorkbenchFailure)).open();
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
    const save = this.pendingSettingsSave.then(() => saveSettings(this, settings));
    this.pendingSettingsSave = save.catch(() => {});
    return save;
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

class VaultDocumentPicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly openDocument: (file: TFile) => void) {
    super(app);
    this.setPlaceholder("Search vault documents by name or path");
    this.emptyStateText = "No matching documents";
  }

  getItems(): TFile[] {
    return this.app.vault.getFiles().filter((file) => isReadingDocument(file.extension));
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  onChooseItem(file: TFile): void {
    this.openDocument(file);
  }
}
