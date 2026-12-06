import { StateField } from "@codemirror/state";

export const Platform = { isDesktopApp: false, isWin: false };

export const editorLivePreviewField = StateField.define({ create: () => true, update: (value) => value });

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString("base64");
}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
}

export class Plugin {
  app: unknown;
  manifest: unknown;
  private data: unknown = undefined;

  constructor(app: unknown, manifest: unknown) {
    this.app = app;
    this.manifest = manifest;
  }

  addSettingTab(_settingTab: unknown): void {
    return;
  }

  registerView(_type: string, _viewCreator: unknown): void {
    return;
  }

  registerExtensions(_extensions: string[], _type: string): void {}

  registerEditorExtension(_extension: unknown): void {}
  registerMarkdownCodeBlockProcessor(_language: string, _processor: unknown): void {}

  registerHoverLinkSource(_id: string, _info: unknown): void {
    return;
  }

  addRibbonIcon(_icon: string, _title: string, _callback: () => void) {
    return { addClass() {}, setAttribute() {}, tabIndex: -1 };
  }

  registerDomEvent(): void {}

  register(): void {}

  addCommand<T>(command: T): T {
    return command;
  }

  registerEvent(_eventRef: unknown): void {
    return;
  }

  async loadData(): Promise<unknown> {
    return this.data;
  }

  async saveData(data: unknown): Promise<void> {
    this.data = data;
  }
}

export class FuzzySuggestModal<T> {
  constructor(readonly app: unknown) {}

  setPlaceholder(_placeholder: string): void {}
  open(): void {}
}

export class PluginSettingTab {
  app: unknown;
  plugin: unknown;

  constructor(app: unknown, plugin: unknown) {
    this.app = app;
    this.plugin = plugin;
  }
}

export class Setting {
  constructor(_containerEl: unknown) {}
  setName(): this { return this; }
  setDesc(): this { return this; }
  addText(): this { return this; }
  addSlider(): this { return this; }
  addToggle(): this { return this; }
  addButton(): this { return this; }
}

export class ItemView {
  leaf: unknown;

  constructor(leaf: unknown) {
    this.leaf = leaf;
  }
}

export class FileView extends ItemView {}

export class Notice {
  constructor(readonly message: string) {}
}

export class TFile {
  constructor(readonly path: string = "", readonly extension: string = "") {}
}

export async function loadPdfJs(): Promise<never> {
  throw new Error("Obsidian loadPdfJs is unavailable in Vitest; inject loadPdfLibrary in tests.");
}
