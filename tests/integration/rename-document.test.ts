import type { App, TFile } from "obsidian";
import { expect, it, vi } from "vitest";
import { renameDocument } from "../../src/integration/document/rename-document";

const { requestUrl, renderWordPreview } = vi.hoisted(() => ({ requestUrl: vi.fn(), renderWordPreview: vi.fn() }));
vi.mock("obsidian", async (importOriginal) => ({ ...await importOriginal<typeof import("obsidian")>(), requestUrl }));
vi.mock("../../src/integration/document/word-preview", () => ({ renderWordPreview }));

it("uses PDF metadata without reading the first page or calling the provider", async () => {
  const { app, file, renameFile } = vault();
  const infer = vi.fn();
  const { loadPdf, getPage, destroy } = pdf({ Title: "Local: Reading", Author: "Ada Lovelace", CreationDate: "D:20240730143321Z" });
  const name = await renameDocument(app, file, infer, loadPdf);
  expect(name).toBe("Local Reading_2024_Ada Lovelace.pdf");
  expect(renameFile).toHaveBeenCalledWith(file, "papers/" + name);
  expect(getPage).not.toHaveBeenCalled();
  expect(infer).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
});

it("fills missing metadata from page one and moves past occupied filenames", async () => {
  const occupied = "papers/Metadata title_2023_Wang et al (2).pdf";
  const { app, file, renameFile } = vault(["papers/METADATA TITLE_2023_WANG ET AL.PDF", occupied]);
  const infer = vi.fn().mockResolvedValue({ title: "Different title", year: 2023, author: ["Wei/Wang", "John Doe"] });
  const { loadPdf, getPage } = pdf({ Title: "Metadata title", Author: "N/A" });
  expect(await renameDocument(app, file, infer, loadPdf)).toBe("Metadata title_2023_Wang et al (3).pdf");
  expect(getPage.mock.calls).toEqual([[1]]);
  expect(infer.mock.calls).toEqual([["First-page title\nWei Wang"]]);
  expect(renameFile).toHaveBeenCalledTimes(1);
});

it.each([
  "Jiaru Zou, Yunzhe Qi, Sirui Chen",
  "Jiaru Zou, Yunzhe Qi, and Sirui Chen",
  "Zou, Jiaru; Qi, Yunzhe; Chen, Sirui"
])("shortens the metadata author list %s to the first surname", async (author) => {
  const { app, file } = vault();
  const { loadPdf } = pdf({ Title: "Hybrid Reasoning Agents", Author: author, CreationDate: "D:20260701" });
  expect(await renameDocument(app, file, vi.fn(), loadPdf)).toBe("Hybrid Reasoning Agents_2026_Zou et al.pdf");
});

it("shortens existing filenames and preserves the abbreviated name on retry", async () => {
  const { app, file, renameFile } = vault([], "Hybrid Reasoning Agents_2026_Jiaru Zou, Yunzhe Qi, Sirui Chen");
  const unreadable = vi.fn().mockRejectedValue(new Error("Invalid PDF"));
  const expected = "Hybrid Reasoning Agents_2026_Zou et al.pdf";
  expect(await renameDocument(app, file, vi.fn(), unreadable)).toBe(expected);
  expect(await renameDocument(app, file, vi.fn(), unreadable)).toBe(expected);
  expect(renameFile).toHaveBeenCalledOnce();
});

it("renames locally on provider errors and remains stable if PDF metadata cannot be read later", async () => {
  const { app, file, renameFile } = vault();
  const infer = vi.fn().mockRejectedValue(new Error("Timed out"));
  const { loadPdf } = pdf({ Author: "Source Author" });
  expect(await renameDocument(app, file, infer, loadPdf)).toBe("download_UnknownYear_Source Author.pdf");
  const unreadable = vi.fn().mockRejectedValue(new Error("Invalid PDF"));
  expect(await renameDocument(app, file, infer, unreadable)).toBe("download_UnknownYear_Source Author.pdf");
  expect(renameFile).toHaveBeenCalledOnce();
});

it("keeps the original file and reports an actual filesystem failure", async () => {
  const { app, file, renameFile } = vault();
  renameFile.mockRejectedValueOnce(new Error("Read-only"));
  await expect(renameDocument(app, file, vi.fn(), pdf({}).loadPdf)).rejects.toThrow("Read-only");
  expect(file.path).toBe("papers/download.pdf");
});

it.each(["doc", "docx"])("reads a Word preview for .%s and ignores its export date", async (extension) => {
  const { app, file, readBinary } = vault([], "download", extension);
  renderWordPreview.mockResolvedValueOnce(new ArrayBuffer(0));
  const infer = vi.fn().mockResolvedValue({ year: 2020 });
  const { loadPdf } = pdf({ Title: "Word report", Author: "Ada Lovelace", CreationDate: "D:20261202" });

  expect(await renameDocument(app, file, infer, loadPdf)).toBe("Word report_2020_Ada Lovelace." + extension);
  expect(renderWordPreview).toHaveBeenLastCalledWith(app.vault, file, expect.any(AbortSignal));
  expect(readBinary).not.toHaveBeenCalled();
  expect(infer).toHaveBeenCalledOnce();
});

it("uses the opening text of a TXT file for AI completion", async () => {
  const { app, file, readBinary } = vault([], "download", "txt");
  readBinary.mockResolvedValue(bytes("A survey of planning\n" + "a".repeat(7000)));
  const infer = vi.fn().mockResolvedValue({ title: "Planning survey", year: 2024, author: ["Wei Wang", "Jane Doe"] });

  expect(await renameDocument(app, file, infer)).toBe("Planning survey_2024_Wang et al.txt");
  expect(infer.mock.calls[0][0]).toHaveLength(6000);
  expect(infer.mock.calls[0][0]).toMatch(/^A survey of planning\n/);
});

it("falls back to a local filename if Word preview is unavailable", async () => {
  const { app, file } = vault([], "draft", "doc");
  renderWordPreview.mockRejectedValueOnce(new Error("Word preview unavailable"));
  const infer = vi.fn();
  expect(await renameDocument(app, file, infer)).toBe("draft_UnknownYear_UnknownAuthor.doc");
  expect(infer).not.toHaveBeenCalled();
});

it("uses complete Markdown properties locally and sends only the body when a property is missing", async () => {
  const { app, file, cachedRead, getFileCache } = vault([], "download", "md");
  getFileCache.mockReturnValueOnce({ frontmatter: { title: "Reading log", authors: ["Ada Lovelace"], date: "2024-01-18" } });
  const infer = vi.fn().mockResolvedValue({ year: 2024, title: "Alternative title" });
  expect(await renameDocument(app, file, infer)).toBe("Reading log_2024_Ada Lovelace.md");
  expect(cachedRead).not.toHaveBeenCalled();
  expect(infer).not.toHaveBeenCalled();

  getFileCache.mockReturnValueOnce({ frontmatter: { author: "Ada Lovelace" }, headings: [{ level: 1, heading: "Opening heading" }] });
  cachedRead.mockResolvedValue("---\nauthor: Ada Lovelace\n---\n# Opening heading\n\nRead this.");
  expect(await renameDocument(app, file, infer)).toBe("Opening heading_2024_Ada Lovelace.md");
  expect(infer.mock.calls).toEqual([["# Opening heading\n\nRead this."]]);
});

it.each(["html", "htm", "readlink"])("uses HTML citation metadata when naming a .%s file", async (extension) => {
  const { app, file, cachedRead, readBinary, setDocument } = vault([], "download", extension);
  const html = "<!doctype html><title>HTML article</title>";
  setDocument(htmlDocument({
    citation_title: ["HTML article"],
    citation_author: ["Jiaru Zou", "Yunzhe Qi"],
    citation_publication_date: ["2025/01/18"]
  }));
  const infer = vi.fn();
  if (extension === "readlink") {
    cachedRead.mockResolvedValue("https://example.com/article\n");
    requestUrl.mockResolvedValueOnce({ status: 200, arrayBuffer: bytes(html), headers: {} });
  } else {
    readBinary.mockResolvedValue(bytes(html));
  }
  expect(await renameDocument(app, file, infer)).toBe("HTML article_2025_Zou et al." + extension);
  expect(infer).not.toHaveBeenCalled();
  if (extension === "readlink") {
    expect(requestUrl).toHaveBeenLastCalledWith({ url: "https://example.com/article", method: "GET", throw: false });
    expect(readBinary).not.toHaveBeenCalled();
  }
});

it("keeps the readlink extension for PDF targets and falls back to a local name when the URL fails", async () => {
  const { app, file, cachedRead } = vault([], "source", "readlink");
  const url = "https://example.com/paper.pdf";
  cachedRead.mockResolvedValue(url);
  requestUrl.mockResolvedValueOnce({ status: 200, arrayBuffer: bytes("%PDF-1.7"), headers: {} });
  const { loadPdf } = pdf({ Title: "Remote PDF", Author: "Ada Lovelace", CreationDate: "D:20250118" });
  expect(await renameDocument(app, file, vi.fn(), loadPdf)).toBe("Remote PDF_2025_Ada Lovelace.readlink");
  requestUrl.mockRejectedValueOnce(new Error("Offline"));
  expect(await renameDocument(app, file, vi.fn(), loadPdf)).toBe("Remote PDF_2025_Ada Lovelace.readlink");
});

function bytes(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer;
}

function htmlDocument(tags: Readonly<Record<string, readonly string[]>>): Document {
  const content = {
    textContent: "Opening text",
    querySelector: () => null,
    querySelectorAll: (selector: string) => {
      const key = /meta\[name="([^"]+)"/.exec(selector)?.[1];
      return (key ? tags[key] ?? [] : []).map((value) => ({ getAttribute: () => value }));
    }
  };
  return {
    createElement: () => ({ content }),
    createRange: () => ({ selectNodeContents: () => undefined, createContextualFragment: () => content })
  } as unknown as Document;
}

function pdf(info: Record<string, unknown>) {
  const destroy = vi.fn(async () => {});
  const getPage = vi.fn(async () => ({
    getTextContent: async () => ({ items: [{ str: "First-page title", hasEOL: true }, { str: "Wei Wang" }] }),
    getViewport: vi.fn(),
    render: vi.fn()
  }));
  const loadPdf = async () => ({
    getDocument: () => ({ promise: Promise.resolve({ numPages: 2, getPage, getMetadata: async () => ({ info, metadata: null }) }), destroy })
  });
  return { loadPdf, getPage, destroy };
}

function vault(occupied: readonly string[] = [], basename = "download", extension = "pdf") {
  const name = basename + "." + extension;
  const file = { path: "papers/" + name, name, basename, extension };
  const renameFile = vi.fn(async (_file: TFile, path: string) => {
    file.path = path;
    file.name = path.split("/").at(-1)!;
    file.basename = file.name.slice(0, -(extension.length + 1));
  });
  const readBinary = vi.fn(async () => new ArrayBuffer(0));
  const cachedRead = vi.fn();
  const getFileCache = vi.fn();
  const containerEl = { ownerDocument: {} as Document };
  const app = {
    vault: {
      readBinary, cachedRead,
      adapter: { exists: async (path: string) => occupied.includes(path) }
    },
    workspace: { containerEl },
    metadataCache: { getFileCache },
    fileManager: { renameFile }
  } as unknown as App;
  return {
    app, renameFile, readBinary, cachedRead, getFileCache,
    setDocument: (document: Document) => { containerEl.ownerDocument = document; },
    file: Object.assign(file, { parent: { children: [{ path: occupied[0] ?? "" }, file] } }) as unknown as TFile
  };
}
