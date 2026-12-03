import { describe, expect, it } from "vitest";
import type { App, TFile } from "obsidian";
import { createOrFindUrlShortcut } from "../../src/integration/document/url-document-shortcut";

describe("URL document shortcuts", () => {
  it("creates a small deterministic shortcut and reuses it for the same URL", async () => {
    const files: TFile[] = [];
    const contents = new Map<string, string>();
    const app = fakeApp(files, contents);

    const created = await createOrFindUrlShortcut(app, " https://arxiv.org/pdf/2503.06867 ");
    const reused = await createOrFindUrlShortcut(app, "https://arxiv.org/pdf/2503.06867");

    expect(created.path).toBe("arxiv.org-2503.06867.readlink");
    expect(contents.get(created.path)).toBe("https://arxiv.org/pdf/2503.06867\n");
    expect(reused).toBe(created);
    expect(files).toHaveLength(1);
  });

  it("suffixes a filename collision without overwriting the existing shortcut", async () => {
    const files: TFile[] = [];
    const contents = new Map<string, string>();
    const app = fakeApp(files, contents);
    await createOrFindUrlShortcut(app, "https://example.com/paper.pdf?version=1");

    const second = await createOrFindUrlShortcut(app, "https://example.com/paper.pdf?version=2");

    expect(second.path).toBe("example.com-paper.pdf-2.readlink");
    expect(contents.get("example.com-paper.pdf.readlink")).toBe("https://example.com/paper.pdf?version=1\n");
  });
});

function fakeApp(files: TFile[], contents: Map<string, string>): App {
  const vault = {
    getFiles: () => files,
    cachedRead: async (file: TFile) => contents.get(file.path) ?? "",
    getAbstractFileByPath: (path: string) => files.find((file) => file.path === path) ?? null,
    create: async (path: string, data: string) => {
      const file = { path, extension: path.split(".").at(-1) ?? "" } as TFile;
      files.push(file);
      contents.set(path, data);
      return file;
    }
  };
  return { vault } as unknown as App;
}
