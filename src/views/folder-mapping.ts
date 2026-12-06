import { ButtonComponent, FileSystemAdapter, FuzzySuggestModal, Notice, Platform, TFolder, type App } from "obsidian";
import type PdfContextualAnnotationPlugin from "../main";
import { isBrokenMapping, isMappingPath, mapFolder } from "../integration/document/folder-mapping";
import { chooseLocalFolder } from "../integration/document/local-folder-picker";
import { notifyWorkbenchFailure } from "./pdf-workbench-view";

export function registerFolderMappings(plugin: PdfContextualAnnotationPlugin): void {
  const { app } = plugin;
  const adapter = app.vault.adapter;
  if (!Platform.isDesktopApp || !(adapter instanceof FileSystemAdapter)) return;

  const base = adapter.getBasePath();
  const doc = app.workspace.containerEl.ownerDocument;
  let busy = false;
  let checking = false;
  let stopped = false;
  let broken: string[] = [];
  let repairNotice: Notice | undefined;
  let reloadNotice: Notice | undefined;

  function offerAction(message: string, label: string, action: () => void): Notice {
    const content = doc.createDocumentFragment();
    const row = content.createDiv();
    row.createEl("p", { text: message });
    new ButtonComponent(row).setButtonText(label).setCta().onClick(action);
    return new Notice(content, 0);
  }

  async function checkMappings(): Promise<void> {
    if (busy || checking || stopped) return;
    checking = true;
    try {
      const paths = plugin.settings.mappedFolders;
      const missing = await Promise.all(paths.map(async (path) => {
        const isBroken = await isBrokenMapping(base, path).catch(() => broken.includes(path));
        return isBroken ? path : null;
      }));
      if (busy || stopped || paths !== plugin.settings.mappedFolders) return;
      const next = missing.filter((path): path is string => path !== null);
      if (next.length === broken.length && next.every((path, i) => path === broken[i])) return;
      broken = next;
      repairNotice?.hide();
      if (broken.length) {
        const message = broken.length === 1
          ? `ReadCopilot: The local folder mapped to "${broken[0]}" is missing.`
          : `ReadCopilot: ${broken.length} mapped folders have missing targets.`;
        repairNotice = offerAction(message, "Relink…", openRepairPicker);
      }
    } finally {
      checking = false;
    }
  }

  function openRepairPicker(): void {
    if (broken.length === 1) {
      void changeMapping(broken[0], true).catch(notifyWorkbenchFailure);
    } else if (broken.length) {
      new BrokenMappingPicker(app, broken, (path) => {
        void changeMapping(path, true).catch(notifyWorkbenchFailure);
      }).open();
    }
  }

  async function changeMapping(path: string, repair: boolean): Promise<void> {
    if (busy || stopped) return;
    busy = true;
    try {
      const folder = await chooseLocalFolder(`Choose the local folder for "${path}"`);
      if (!folder || stopped) return;
      const known = new Set([...plugin.settings.mappedFolders, ...app.vault.getAllFolders().map((entry) => entry.path)]);
      let added = false;
      try {
        await mapFolder(base, path, folder, known, repair, async () => {
          if (stopped) throw new Error("ReadCopilot was unloaded during folder mapping.");
          if (!plugin.settings.mappedFolders.includes(path)) {
            added = true;
            plugin.settings = { ...plugin.settings, mappedFolders: [...plugin.settings.mappedFolders, path] };
            await plugin.persistSettings();
          }
        });
      } catch (error) {
        if (added) {
          plugin.settings = { ...plugin.settings, mappedFolders: plugin.settings.mappedFolders.filter((entry) => entry !== path) };
          await plugin.persistSettings().catch(notifyWorkbenchFailure);
        }
        throw error;
      }
      if (stopped) return;
      reloadNotice?.hide();
      reloadNotice = offerAction(`ReadCopilot: "${path}" now points to "${folder}". Reload the vault to index its files.`,
        "Reload vault", () => doc.defaultView?.location.reload());
    } finally {
      busy = false;
      void checkMappings().catch(notifyWorkbenchFailure);
    }
  }

  plugin.registerEvent(app.workspace.on("file-menu", (menu, file) => {
    if (!(file instanceof TFolder) || !isMappingPath(file.path)) return;
    const path = file.path;
    const repair = broken.includes(path);
    if (!repair && file.children.length) return;
    menu.addItem((item) => item
      .setTitle(repair ? "ReadCopilot: Relink folder" : "ReadCopilot: Mapping to folder")
      .setIcon("folder-symlink")
      .onClick(() => void changeMapping(path, repair).catch(notifyWorkbenchFailure)));
  }));
  plugin.addCommand({
    id: "repair-folder-mapping",
    name: "Repair folder mapping",
    checkCallback: (checking) => {
      if (!broken.length) return false;
      if (!checking) openRepairPicker();
      return true;
    }
  });
  plugin.registerInterval(window.setInterval(() => void checkMappings().catch(notifyWorkbenchFailure), 10_000));
  app.workspace.onLayoutReady(() => void checkMappings().catch(notifyWorkbenchFailure));
  plugin.register(() => {
    stopped = true;
    repairNotice?.hide();
    reloadNotice?.hide();
  });
}

class BrokenMappingPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private readonly paths: string[], private readonly choose: (path: string) => void) {
    super(app);
    this.setPlaceholder("Choose a folder mapping to repair");
  }

  getItems(): string[] { return this.paths; }
  getItemText(path: string): string { return path; }
  onChooseItem(path: string): void { this.choose(path); }
}
