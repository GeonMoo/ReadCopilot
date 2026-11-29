import { Plugin, TFile } from "obsidian";
import { ObsidianSecretStore, loadSettings, saveSettings, type PdfContextualAnnotationSettings, type SecretStore } from "./settings/plugin-settings";
import { PdfContextualAnnotationSettingTab } from "./settings/settings-tab";
import { PDF_WORKBENCH_VIEW_TYPE } from "./integration/pdf/pdf-surface-adapter";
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
    this.registerHoverLinkSource(PDF_WORKBENCH_VIEW_TYPE, { display: this.manifest.name, defaultMod: false });
    this.addCommand({
      id: "open-pdf-research-workbench",
      name: "Open PDF research workbench",
      callback: () => {
        void this.activateWorkbench();
      }
    });
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (file instanceof TFile && file.extension.toLowerCase() === "pdf") {
        menu.addItem((item) => {
          item
            .setTitle("Open in PDF research workbench")
            .setIcon("file-search")
            .onClick(() => void this.activateWorkbench(file));
        });
      }
    }));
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
    await leaf.setViewState({ type: PDF_WORKBENCH_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
    const view = leaf.view;
    if (!(view instanceof PdfWorkbenchView)) {
      throw new Error("PDF research workbench failed to open");
    }
    if (file) {
      try {
        await view.openPdf(file);
      } catch (error) {
        notifyWorkbenchFailure(error);
        throw error;
      }
    }
    return view;
  }
}
