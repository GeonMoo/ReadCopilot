import { TFile, type App, type Menu } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";
import { createPdfHash } from "../../src/domain/annotation";
import { ReadingDwell } from "../../src/storage/reading-dwell";
import { FileReadingBadges } from "../../src/views/file-reading-badges";
import { addFileRiskMenu, FileProtection } from "../../src/views/file-protection";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

afterEach(() => vi.unstubAllGlobals());

it("shows saved annotation counts and reading minutes in file rows and refreshes them as reading changes", async () => {
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  const fs = new InMemoryVaultFileSystem();
  const pdf = Object.assign(new TFile(), { path: "Archive/Study.PDF", extension: "PDF" });
  const shortcut = Object.assign(new TFile(), { path: "Study.readlink", extension: "readlink" });
  const unread = Object.assign(new TFile(), { path: "Unread.md", extension: "md" });
  const files = [pdf, shortcut, unread];
  const rows = files.map((file) => new TestRow(file.path));
  const [pdfRow, shortcutRow, unreadRow] = rows;
  const folderRow = new TestRow("Notes", true);
  const explorer = {
    contains: (row: TestRow) => rows.includes(row),
    querySelectorAll: (selector: string) => selector.includes("nav-folder-title") ? [...rows, folderRow] :
      selector.includes("data-path") ? rows : [...rows, folderRow].flatMap((row) => row.querySelectorAll())
  };
  const storage = new Map<string, unknown>();
  const readBinary = vi.fn(async (file: TFile) => new TextEncoder().encode(file.path).buffer);
  const app = {
    workspace: { getLeavesOfType: () => [{ view: { containerEl: explorer } }] },
    vault: {
      getAbstractFileByPath: (path: string) => files.find((file) => file.path === path),
      readBinary,
      cachedRead: async () => "https://example.com/paper#page=2\n"
    },
    loadLocalStorage: (key: string) => storage.get(key),
    saveLocalStorage: (key: string, value: unknown) => storage.set(key, value)
  } as unknown as App;
  const pdfHash = await createPdfHash(pdf.path);
  const shortcutDigest = await createPdfHash("https://example.com/paper");
  const urlPdf = `url-pdf-${shortcutDigest}`;
  const urlHtml = `url-html-${shortcutDigest}`;
  await fs.mkdir("Notes");
  const storeAnnotations = (ids: string[]) => fs.writeText("Notes/position-index.json", JSON.stringify({ byAnnotationId: {}, byPdfHash: { [pdfHash]: ids } }));
  await storeAnnotations(["a", "b"]);
  new ReadingDwell(app, urlPdf).add(1, 0, 30000);
  new ReadingDwell(app, urlHtml).add(1, 0, 15000);

  const onError = vi.fn();
  const badges = new FileReadingBadges(app, fs, () => "Notes", onError,
    (path) => path === folderRow.dataset.path ? "managed" : "linked");
  badges.watch();
  await vi.waitFor(() => expect(shortcutRow.badges?.numbers()).toEqual(["0", "<1"]));
  expect(pdfRow.badges?.numbers()).toEqual(["2", "0"]);
  expect(unreadRow.badges).toBeUndefined();
  expect(pdfRow.risk).toBeUndefined();
  expect(folderRow.risk?.dataset.risk).toBe("managed");
  expect(unreadRow.risk).toBeUndefined();
  expect(shortcutRow.badges?.items[1].label).toBe("Less than 1 minute read");
  expect(readBinary).not.toHaveBeenCalledWith(shortcut);

  const before = parseInt(shortcutRow.badges!.items[1].weight);
  new ReadingDwell(app, urlPdf, () => badges.dwellChanged(urlPdf)).add(1, 0, 20 * 60000);
  await vi.waitFor(() => expect(shortcutRow.badges?.numbers()).toEqual(["0", "20"]));
  expect(parseInt(shortcutRow.badges!.items[1].weight)).toBeGreaterThan(before);
  await storeAnnotations([]);
  badges.annotationsChanged();
  await vi.waitFor(() => expect(pdfRow.badges).toBeUndefined());
  expect(pdfRow.risk).toBeUndefined();
  expect(readBinary.mock.calls.filter(([file]) => file === pdf)).toHaveLength(1);
  expect(onError).not.toHaveBeenCalled();

  badges.stop();
  expect(shortcutRow.badges).toBeUndefined();
  expect(folderRow.risk).toBeUndefined();
});

it("persists read badges and sorts each folder while preserving Obsidian's order within each group", async () => {
  vi.stubGlobal("MutationObserver", class { observe() {} disconnect() {} });
  const files = ["Papers/A.pdf", "Papers/B.pdf", "Papers/C.pdf", "Elsewhere/A.pdf"].map((path) =>
    Object.assign(new TFile(), { path, extension: "pdf" }));
  const [a, b, c, elsewhere] = files;
  const rows = files.map(({ path }) => new TestRow(path));
  const folderRow = new TestRow("Papers", true);
  const sort = (folder: { path: string }) => files.filter((file) => file.path.startsWith(folder.path + "/")).map((file) => ({ file }));
  const view = {
    getSortedFolderItems: sort,
    requestSort: vi.fn(),
    containerEl: {
      querySelectorAll: (selector: string) => selector.includes("nav-folder-title") ? [...rows, folderRow] :
        selector.includes("data-path") ? rows : [...rows, folderRow].flatMap((row) => row.querySelectorAll())
    }
  };
  const storage = new Map<string, unknown>();
  const app = {
    workspace: { getLeavesOfType: () => [{ view }] },
    vault: { getAbstractFileByPath: () => undefined },
    loadLocalStorage: (key: string) => storage.get(key),
    saveLocalStorage: (key: string, value: unknown) => storage.set(key, value)
  } as unknown as App;
  const makeBadges = () => new FileReadingBadges(app, new InMemoryVaultFileSystem(), () => "Notes", vi.fn(), () => "linked");
  const inFolder = (path: string) => view.getSortedFolderItems({ path }).map(({ file }) => file);
  const badges = makeBadges();
  badges.watch();
  badges.setRead(c.path, true);
  badges.setRead(a.path, true);
  expect(inFolder("Papers")).toEqual([b, a, c]);
  expect(inFolder("Elsewhere")).toEqual([elsewhere]);
  await vi.waitFor(() => expect(rows.map((row) => row.read?.text)).toEqual(["read", undefined, "read", undefined]));
  expect(folderRow.read).toBeUndefined();
  expect(folderRow.risk).toBeUndefined();
  expect(view.requestSort).toHaveBeenCalled();
  badges.stop();
  expect(view.getSortedFolderItems).toBe(sort);
  expect(rows[0].read).toBeUndefined();

  const reloaded = makeBadges();
  reloaded.watch();
  expect(inFolder("Papers")).toEqual([b, a, c]);
  reloaded.setRead(a.path, false);
  expect(inFolder("Papers")).toEqual([a, b, c]);
  reloaded.moveReadPaths("Papers", "Archive");
  expect(reloaded.isRead(c.path)).toBe(false);
  expect(reloaded.isRead("Archive/C.pdf")).toBe(true);
  reloaded.moveReadPaths("Archive/C.pdf");
  expect(makeBadges().isRead("Archive/C.pdf")).toBe(false);
  reloaded.stop();
});

it("protects managed paths, knowledge nodes, and only their directly resolved sources and ancestors", () => {
  const annotation = "System/PDF Notes/hash/annotations/ann-id/annotation.md";
  const node = "Moved/Topic.md";
  const source = "Papers/Topic/Source.pdf";
  const ordinary = "Papers/User note.md";
  const resolvedLinks: Record<string, Record<string, number>> = {
    [annotation]: { [source]: 1 },
    [node]: { "Research/Evidence.md": 1, [annotation]: 1 },
    [ordinary]: { "Research/Ordinary.md": 1 },
    "System/PDF Notes old/annotation.md": { "Research/Unrelated.md": 1 }
  };
  const protection = new FileProtection({
    resolvedLinks,
    getCache: (path) => path === node ? { frontmatter: { "readcopilot-knowledge-node": "id" } } : null
  });
  protection.refresh("System\\PDF Notes/", "Settings/Profile.md");
  expect(protection.risk("System/PDF Notes")).toBe("managed");
  expect(protection.risk(annotation)).toBe("managed");
  expect(protection.risk("System")).toBe("linked");
  expect(protection.risk("Knowledge Maps")).toBe("knowledge");
  expect(protection.risk(node)).toBe("knowledge");
  expect(protection.risk("Moved")).toBe("linked");
  expect(protection.risk(source)).toBe("linked");
  expect(protection.risk("Papers/Topic")).toBe("linked");
  expect(protection.risk("Research/Evidence.md")).toBe("linked");
  expect(protection.risk("Settings/Profile.md")).toBe("linked");
  expect(protection.risk(ordinary)).toBeUndefined();
  expect(protection.risk("Research/Ordinary.md")).toBeUndefined();
  expect(protection.risk("Research/Unrelated.md")).toBeUndefined();

  delete resolvedLinks[annotation];
  protection.refresh("Other root", "Profile.md");
  expect(protection.risk(annotation)).toBe("linked");
  expect(protection.risk(source)).toBeUndefined();
  expect(protection.risk("Papers")).toBeUndefined();
  expect(protection.risk("Settings")).toBeUndefined();
});

it("shows a risk item for each distinct type in a mixed selection", () => {
  const titles: string[] = [];
  const item = { setTitle: (title: string) => { titles.push(title); return item; }, setIcon: () => item, onClick: () => item };
  const menu = { addItem: (configure: (entry: typeof item) => void) => configure(item) };
  addFileRiskMenu(menu as unknown as Menu, ["managed", "linked", "managed"]);
  expect(titles).toEqual(["ReadCopilot · Managed: review change risks", "ReadCopilot · Linked: review change risks"]);
});

class TestRow {
  readonly dataset: { path: string };
  badges?: TestBadges;
  risk?: { dataset: { risk: string }; remove: () => void };
  read?: { text: string; remove: () => void };

  constructor(path: string, private readonly folder = false) { this.dataset = { path }; }
  getClientRects() { return [1]; }
  matches(selector: string) { return selector === ".nav-file-title" && !this.folder; }
  querySelector(selector: string) {
    if (selector.includes("file-risk")) return this.risk;
    return selector.endsWith("file-read") ? this.read : this.badges;
  }
  querySelectorAll(selector?: string) {
    if (selector === ".pdf-agent-file-reading-badges") return [this.badges].filter(Boolean);
    return [this.badges, this.risk, this.read].filter(Boolean);
  }
  createSpan(spec: string | { cls: string; text: string; attr?: Record<string, string> }) {
    if (typeof spec === "string") return this.badges = new TestBadges(() => { this.badges = undefined; });
    if (spec.cls === "pdf-agent-file-read") return this.read = { text: spec.text, remove: () => { this.read = undefined; } };
    return this.risk = { dataset: { risk: spec.attr!["data-risk"] }, remove: () => { this.risk = undefined; } };
  }
}

class TestBadges {
  readonly dataset: { display?: string } = {};
  readonly items: { text: string; label: string; weight: string }[] = [];

  constructor(readonly remove: () => void) {}
  replaceChildren() { this.items.length = 0; }
  numbers() { return this.items.map(({ text }) => text); }
  createSpan({ text, attr }: { text: string; attr: { "aria-label": string } }) {
    const item = { text, label: attr["aria-label"], weight: "" };
    this.items.push(item);
    return { style: { setProperty: (_key: string, weight: string) => { item.weight = weight; } } };
  }
}
