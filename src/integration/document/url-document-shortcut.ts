import { ButtonComponent, Modal, Notice, type App, type TFile } from "obsidian";
import { normalizeDocumentUrl, SHORTCUT_EXTENSION } from "./remote-document";

export async function createOrFindUrlShortcut(app: App, input: string): Promise<TFile> {
  const url = normalizeDocumentUrl(input);
  for (const file of app.vault.getFiles()) {
    if (file.extension.toLowerCase() !== SHORTCUT_EXTENSION) continue;
    try {
      if (normalizeDocumentUrl(await app.vault.cachedRead(file)) === url) return file;
    } catch {
      // Ignore unrelated or malformed shortcuts while looking for this URL.
    }
  }

  const stem = shortcutFilenameStem(url);
  let suffix = 1;
  let path = `${stem}.${SHORTCUT_EXTENSION}`;
  while (app.vault.getAbstractFileByPath(path)) {
    suffix += 1;
    path = `${stem}-${suffix}.${SHORTCUT_EXTENSION}`;
  }
  return app.vault.create(path, `${url}\n`);
}

export function openUrlDocumentModal(app: App, openDocument: (url: string) => Promise<void>): void {
  const modal = new Modal(app).setTitle("Open URL document");
  const form = modal.contentEl.createEl("form");
  const input = form.createEl("input", {
    attr: {
      type: "url",
      "aria-label": "Document URL",
      placeholder: "https://example.com/document.pdf"
    }
  });
  const buttons = form.createDiv("modal-button-container");
  const cancel = new ButtonComponent(buttons).setButtonText("Cancel").onClick(() => modal.close());
  cancel.buttonEl.type = "button";
  const submit = new ButtonComponent(buttons).setButtonText("Open").setCta();
  submit.buttonEl.type = "submit";
  form.onsubmit = (event) => {
    event.preventDefault();
    if (submit.buttonEl.disabled) return;
    submit.setDisabled(true);
    void openDocument(input.value).then(() => modal.close()).catch((error: unknown) => {
      new Notice(error instanceof Error ? error.message : String(error));
      submit.setDisabled(false);
      input.focus();
    });
  };
  modal.open();
  input.focus();
}

function shortcutFilenameStem(input: string): string {
  const url = new URL(input);
  const lastSegment = url.pathname.split("/").filter(Boolean).at(-1) ?? "document";
  const stem = `${url.hostname}-${lastSegment}`.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "");
  return stem.slice(0, 100) || "url-document";
}
