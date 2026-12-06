import { MarkdownView, Notice, type Menu, type Plugin, type TFile } from "obsidian";
import { notifyWorkbenchFailure } from "./pdf-workbench-view";

const notePath = "Favourites.md";
const heading = "# Favourites\n\n";

export function registerFavourites(plugin: Plugin): (menu: Menu, document: TFile) => void {
  const { vault, workspace, metadataCache } = plugin.app;
  let pending = Promise.resolve();

  async function getOrCreateNote(): Promise<TFile> {
    return vault.getFileByPath(notePath) ?? await vault.create(notePath, heading);
  }

  function queue(action: () => Promise<void>): void {
    pending = pending.then(action).catch(notifyWorkbenchFailure);
  }

  function linksTo(link: string, document: TFile): boolean {
    let target = /^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(link)?.[1];
    if (target === undefined) {
      const match = /^\[(?:\\.|[^\]\\])*\]\((?:<([^>]+)>|(\S+))\)$/.exec(link);
      if (!match) return false;
      try {
        target = decodeURIComponent(match[1] ?? match[2]);
      } catch {
        return false;
      }
    }
    return metadataCache.getFirstLinkpathDest(target, notePath)?.path === document.path;
  }

  function update(content: string, document: TFile, add: boolean): string {
    const withoutDocument = content.replace(/^- (.+)[ \t]*(?:\r?\n|$)/gm,
      (line, link: string) => linksTo(link.trimEnd(), document) ? "" : line);
    if (!add) return withoutDocument;
    if (withoutDocument !== content) return content;
    let link = `[[${document.path}|${document.basename}]]`;
    if (/[#[\]|]/.test(document.path)) {
      const label = document.basename.replace(/[\\`*_~\[\]<>]/g, "\\$&");
      const path = encodeURI(`./${document.path}`).replace(/#/g, "%23").replace(/\?/g, "%3F");
      link = `[${label}](<${path}>)`;
    }
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    const separator = !content || content.endsWith("\n") ? "" : eol;
    return `${content}${separator}- ${link}${eol}`;
  }

  plugin.addCommand({
    id: "open-favourites",
    name: "Open favourites",
    callback: () => queue(async () => {
      const note = await getOrCreateNote();
      if (workspace.getActiveFile() !== note) await workspace.getLeaf("tab").openFile(note);
    })
  });

  return (menu, document) => {
    if (document.path === notePath) return;
    const note = vault.getFileByPath(notePath);
    const cache = note && metadataCache.getFileCache(note);
    const saved = cache?.links?.some(({ original, position }) => linksTo(original, document) &&
      cache.listItems?.some(({ position: item }) => item.start.line === position.start.line &&
        item.start.col === 0 && position.start.col === 2 && item.end.line === position.end.line &&
        item.end.offset === position.end.offset));
    menu.addItem((item) => item
      .setTitle(saved ? "Remove from favourites" : "Add to favourites")
      .setIcon(saved ? "star-off" : "star")
      .onClick(() => queue(async () => {
        const note = await getOrCreateNote();
        const edit = (content: string) => update(content, document, !saved);
        const view = workspace.getActiveViewOfType(MarkdownView);
        if (view?.file === note && view.getMode() === "source") {
          const content = view.editor.getValue();
          const next = edit(content);
          if (next !== content) view.editor.setValue(next);
        } else {
          await vault.process(note, edit);
        }
        new Notice(saved ? "Removed from favourites" : "Added to favourites");
      })));
  };
}
