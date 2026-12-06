import { FuzzySuggestModal, TFile, type App, type PluginManifest, type ViewState } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import PdfContextualAnnotationPlugin from "../../src/main";
import { AnalysisArtifactWriter } from "../../src/analysis/analysis-writer";
import { createPdfHash } from "../../src/domain/annotation";
import type { AnnotationMetadata } from "../../src/domain/annotation";
import { PDF_WORKBENCH_VIEW_TYPE } from "../../src/integration/pdf/pdf-surface-adapter";
import { AnalysisQueue } from "../../src/queue/analysis-queue";
import { QueuePersistence } from "../../src/queue/queue-persistence";
import { ContextSelector } from "../../src/analysis/context-selector";
import { AnnotationStore } from "../../src/storage/annotation-store";
import { PositionIndex } from "../../src/storage/position-index";
import { analysisArtifactDirectory, annotationDirectory, joinVaultPath, queueRecordPath } from "../../src/storage/vault-paths";
import { ObsidianVaultFileSystem } from "../../src/storage/obsidian-vault-file-system";
import { PdfWorkbenchView } from "../../src/views/pdf-workbench-view";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

it("opens a document once and switches back to its existing workbench", async () => {
  const view = Object.create(PdfWorkbenchView.prototype) as PdfWorkbenchView;
  let state: ViewState = { type: "empty" };
  const leaf = {
    view,
    getViewState: () => state,
    setViewState: vi.fn(async (next: ViewState) => {
      await Promise.resolve();
      state = next;
    })
  };
  const workspace = {
    getLeavesOfType: (type: string) => state.type === type ? [leaf] : [],
    getLeaf: vi.fn(() => leaf),
    revealLeaf: vi.fn(async () => {}),
    setActiveLeaf: vi.fn()
  };
  const plugin = new PdfContextualAnnotationPlugin({ workspace } as unknown as App, {} as PluginManifest);
  const file = Object.assign(new TFile(), { path: "Papers/Study.pdf", extension: "pdf" });

  await expect(Promise.all([plugin.activateWorkbench(file), plugin.activateWorkbench(file)])).resolves.toEqual([view, view]);
  await expect(plugin.activateWorkbench(file)).resolves.toBe(view);

  expect(workspace.getLeaf).toHaveBeenCalledOnce();
  expect(leaf.setViewState).toHaveBeenCalledOnce();
  expect(leaf.setViewState).toHaveBeenCalledWith({ type: PDF_WORKBENCH_VIEW_TYPE, active: true, state: { file: file.path } });
  expect(workspace.revealLeaf).toHaveBeenLastCalledWith(leaf);
  expect(workspace.setActiveLeaf).toHaveBeenLastCalledWith(leaf, { focus: true });
});

describe("plugin startup recovery", () => {
  it("runs recovery before registering views, commands, file-menu events, or provider processing", async () => {
    const fs = new InMemoryVaultFileSystem();
    const events: string[] = [];
    const app = new FakeObsidianApp(fs, events);
    const pdfHash = await createPdfHash("startup recovery pdf");
    const survivor = await persistedRawAnnotationForPdf(fs, pdfHash, "survivor");
    const missing = await persistedRawAnnotationForPdf(fs, pdfHash, "missing");
    await fs.remove(annotationDirectory("PDF Notes", missing.source.pdfHash, missing.annotationId));
    const queue = new AnalysisQueue(fs, "PDF Notes");
    await queue.enqueue(survivor, "2026-08-11T14:00:00.000Z");
    await queue.acquire(survivor.annotationId, "startup-test", "2026-08-11T14:01:00.000Z", "2026-08-11T14:02:00.000Z");
    await new QueuePersistence(fs, "PDF Notes").save({
      annotationId: missing.annotationId,
      pdfHash: missing.source.pdfHash,
      annotationCreatedAt: missing.annotationCreatedAt,
      status: "QUEUED",
      analysisRunId: "run-missing",
      analysisRunCreatedAt: "2026-08-11T14:00:00.000Z",
      createdAt: "2026-08-11T14:00:00.000Z",
      updatedAt: "2026-08-11T14:00:00.000Z"
    });
    await new PositionIndex(fs, "PDF Notes").upsert({
      ...survivor,
      annotationId: "ann-stale-startup-ghost",
      source: {
        ...survivor.source,
        selectedText: "stale startup ghost"
      },
      artifact: {
        rawMarkdown: "PDF Notes/startup/annotations/ann-stale-startup-ghost/annotation.md",
        metadata: "PDF Notes/startup/annotations/ann-stale-startup-ghost/metadata.json",
        capture: "PDF Notes/startup/annotations/ann-stale-startup-ghost/capture.png"
      }
    });
    const plugin = new TestablePlugin(app, { id: "pdf-contextual-annotation-agent", name: "PDF Contextual Annotation Agent", version: "0.1.0" }, events);

    await plugin.onload();

    expect(events).toEqual([
      "setting-tab", "workspace-on:layout-change", "register-event", "register-event", "register-event", "register-event",
      "register-view", "register-view", "add-command", "add-command",
      "add-command", "add-command", "add-command", "add-command", "add-command",
      "add-command", "workspace-on:file-open", "register-event", "workspace-on:file-open", "register-event",
      "add-command", "workspace-on:file-menu", "register-event", "workspace-on:files-menu", "register-event"
    ]);
    const recoveredQueue = await new AnalysisQueue(fs, "PDF Notes").load(survivor.annotationId);
    expect(recoveredQueue?.status).toBe("QUEUED");
    expect(await new AnalysisQueue(fs, "PDF Notes").load(missing.annotationId)).toBeNull();
    const index = new PositionIndex(fs, "PDF Notes");
    const snapshot = await index.load();
    expect(index.findAnnotation(snapshot, survivor.annotationId)?.pdfHash).toBe(pdfHash);
    expect(index.findAnnotation(snapshot, missing.annotationId)).toBeUndefined();
    expect(index.findAnnotation(snapshot, "ann-stale-startup-ghost")).toBeUndefined();
    expect(index.findPdfAnnotations(snapshot, pdfHash).map((entry) => entry.annotationId)).toEqual([survivor.annotationId]);
    expect(events[0]).toBe("setting-tab");
    expect(app.queueProcessAttempts).toBe(0);

    await expect(new ContextSelector(fs, "PDF Notes").select({
      annotationId: survivor.annotationId,
      pdfHash,
      profileNotePath: "profile.md"
    })).resolves.toMatchObject({
      payload: {
        currentAnnotation: {
          annotationId: survivor.annotationId
        }
      }
    });
  });

  it("aborts startup explicitly when recovery fails", async () => {
    const fs = new InMemoryVaultFileSystem();
    const events: string[] = [];
    const app = new FakeObsidianApp(fs, events);
    const plugin = new TestablePlugin(app, { id: "pdf-contextual-annotation-agent", name: "PDF Contextual Annotation Agent", version: "0.1.0" }, events, {
      createRecoveryStore: () => ({
        recover: async () => {
          throw new Error("startup recovery failed");
        }
      })
    });

    await expect(plugin.onload()).rejects.toThrow("startup recovery failed");
    expect(events).toEqual([]);
  });

  it("opens supported vault documents and URLs from the ribbon picker", async () => {
    const app = new FakeObsidianApp(new InMemoryVaultFileSystem(), []);
    const files = [
      ["Papers/Study.pdf", "pdf"],
      ["Archive/Study.PDF", "PDF"],
      ["Papers/Study.md", "md"],
      ["Papers/Study.txt", "txt"],
      ["Papers/Study.htm", "htm"],
      ["Papers/Study.html", "html"],
      ["Papers/Study.doc", "doc"],
      ["Papers/Study.docx", "docx"],
      ["arxiv.org-2503.06867.readlink", "readlink"],
      ["Papers/Study.csv", "csv"]
    ].map(([path, extension]) => Object.assign(new TFile(), { path, extension }));
    app.vault.getFiles = () => files;
    const url = "https://arxiv.org/pdf/2503.06867";
    const shortcut = files.at(-2)!;
    const cachedRead = vi.fn(async () => `${url}\n`);
    Object.assign(app.vault, { cachedRead });
    const plugin = new TestablePlugin(app, { id: "pdf-contextual-annotation-agent", name: "PDF Contextual Annotation Agent", version: "0.1.0" }, []);
    const ribbon = vi.spyOn(plugin, "addRibbonIcon");
    const activate = vi.spyOn(plugin, "activateWorkbench").mockRejectedValue(new Error("Workbench unavailable"));
    const open = vi.spyOn(FuzzySuggestModal.prototype, "open");
    try {
      await plugin.onload();
      expect(ribbon).toHaveBeenCalledWith("file-search", "ReadCopilot: Open document", expect.any(Function));
      ribbon.mock.calls[0][2]({} as MouseEvent);
      expect(open).toHaveBeenCalledOnce();
      const picker = open.mock.contexts[0] as FuzzySuggestModal<TFile | string>;
      expect(picker.getItems()).toEqual(files.slice(0, -1));
      expect(picker.getItemText(files[1])).toBe("Archive/Study.PDF");
      picker.onChooseItem(files[1], {} as KeyboardEvent);
      expect(activate).toHaveBeenCalledWith(files[1]);
      const [suggestion] = picker.getSuggestions(`  ${url}  `);
      expect(picker.getItemText(suggestion.item)).toBe(`Open URL ${url}`);
      picker.onChooseItem(suggestion.item, {} as KeyboardEvent);
      await vi.waitFor(() => expect(activate).toHaveBeenCalledWith(shortcut));
      expect(cachedRead).toHaveBeenCalledWith(shortcut);
    } finally {
      open.mockRestore();
    }
  });

  it("retries analysis with an existing backup folder through the Obsidian adapter", async () => {
    const fs = new InMemoryVaultFileSystem();
    const vaultFs = new ObsidianVaultFileSystem({ adapter: new FakeVaultAdapter(fs) } as never);
    const pdfHash = await createPdfHash("analysis backup recovery pdf");
    const metadata = await persistedRawAnnotationForPdf(fs, pdfHash, "retry");
    const directory = analysisArtifactDirectory("PDF Notes", pdfHash, metadata.annotationId);
    const backup = `${directory}.bak`;
    await fs.mkdir(directory);
    await fs.mkdir(backup);
    const earlierArchive = joinVaultPath(backup, "history", "earlier");
    await fs.mkdir(joinVaultPath(backup, "history"));
    await fs.mkdir(earlierArchive);
    await fs.writeText(joinVaultPath(earlierArchive, "analysis.md"), "already archived analysis");
    await fs.writeText(joinVaultPath(directory, "analysis.md"), "previous analysis");
    await fs.writeText(joinVaultPath(backup, "analysis.md"), "older analysis");

    const queue = new AnalysisQueue(vaultFs, "PDF Notes");
    await queue.enqueue(metadata, "2026-08-11T14:00:00.000Z");
    const run = await queue.acquire(metadata.annotationId, "retry-test", "2026-08-11T14:01:00.000Z", "2026-08-11T14:02:00.000Z");
    const artifacts = await new AnalysisArtifactWriter(vaultFs, "PDF Notes").writeCurrent({
      annotationId: metadata.annotationId,
      analysisRunId: run.analysisRunId!,
      analysisCreatedAt: "2026-08-11T14:01:30.000Z",
      markdown: "retried analysis",
      imagePng: new Uint8Array([137, 80, 78, 71])
    });

    expect(await fs.readText(artifacts.markdown)).toBe("retried analysis");
    expect(await fs.exists(backup)).toBe(false);
    const history = await fs.list(joinVaultPath(directory, "history"));
    expect(await Promise.all(history.map((path) => fs.readText(joinVaultPath(path, "analysis.md"))))).toEqual([
      "already archived analysis", "older analysis", "previous analysis"
    ]);
    expect((await queue.load(metadata.annotationId))?.status).toBe("COMPLETED");
  });
});

class TestablePlugin extends PdfContextualAnnotationPlugin {
  constructor(app: FakeObsidianApp, manifest: { readonly id: string; readonly name: string; readonly version: string }, private readonly events: string[], startupDependencies = {}) {
    super(app as never, manifest as never, {
      now: () => "2026-08-11T14:03:00.000Z",
      ...startupDependencies
    });
  }

  addSettingTab(settingTab: unknown): void {
    this.events.push("setting-tab");
    super.addSettingTab(settingTab as never);
  }

  registerView(type: string, viewCreator: unknown): void {
    this.events.push("register-view");
    super.registerView(type, viewCreator as never);
  }

  addCommand<T>(command: T): T {
    this.events.push("add-command");
    return super.addCommand(command as never) as T;
  }

  registerEvent(eventRef: unknown): void {
    this.events.push("register-event");
    super.registerEvent(eventRef as never);
  }
}

class FakeObsidianApp {
  loadLocalStorage() { return null; }
  saveLocalStorage() {}
  readonly secretStorage = {
    getSecret: () => "",
    setSecret: () => undefined
  };
  readonly vault: { adapter: FakeVaultAdapter; on: (name: string) => { name: string }; getFiles?: () => TFile[] };
  readonly workspace: unknown;
  queueProcessAttempts = 0;

  constructor(fs: InMemoryVaultFileSystem, private readonly events: string[]) {
    this.vault = { adapter: new FakeVaultAdapter(fs), on: (name) => ({ name }) };
    this.workspace = {
      onLayoutReady: () => {},
      on: (name: string) => {
        this.events.push(`workspace-on:${name}`);
        return { name };
      },
      getLeaf: () => {
        this.queueProcessAttempts += 1;
        return { setViewState: async () => undefined, view: null };
      },
      revealLeaf: async () => undefined
    };
  }

}

class FakeVaultAdapter {
  constructor(private readonly fs: InMemoryVaultFileSystem) {}
  exists(path: string): Promise<boolean> { return this.fs.exists(path); }
  mkdir(path: string): Promise<void> { return this.fs.mkdir(path); }
  list(path: string): Promise<{ readonly files: readonly string[]; readonly folders: readonly string[] }> {
    return this.fs.list(path).then((children) => {
      const snapshot = this.fs.snapshot();
      return {
        files: children.filter((child) => snapshot.has(child)),
        folders: children.filter((child) => !snapshot.has(child))
      };
    });
  }
  write(path: string, content: string): Promise<void> { return this.fs.writeText(path, content); }
  writeBinary(path: string, content: ArrayBuffer): Promise<void> { return this.fs.writeBinary(path, new Uint8Array(content)); }
  read(path: string): Promise<string> { return this.fs.readText(path); }
  rename(from: string, to: string): Promise<void> { return this.fs.rename(from, to); }
  async stat(path: string): Promise<{ type: "file" | "folder" } | null> {
    if (!(await this.fs.exists(path))) return null;
    return { type: this.fs.snapshot().has(path) ? "file" : "folder" };
  }
  async remove(path: string): Promise<void> {
    if ((await this.stat(path))?.type === "folder") {
      throw new Error(`EPERM: operation not permitted, unlink '${path}'`);
    }
    await this.fs.remove(path);
  }
  async rmdir(path: string, recursive: boolean): Promise<void> {
    if (!recursive && (await this.fs.list(path)).length > 0) {
      throw new Error(`ENOTEMPTY: directory not empty, rmdir '${path}'`);
    }
    await this.fs.remove(path);
  }
}

async function persistedRawAnnotationForPdf(fs: InMemoryVaultFileSystem, pdfHash: string, suffix: string): Promise<AnnotationMetadata> {
  const selectedText = `startup recovery ${suffix}`;
  return new AnnotationStore(fs, "PDF Notes").commitRawAnnotation({
    annotationCreatedAt: `2026-08-11T14:00:00.000Z`,
    annotationMarkdown: `# Annotation\n\n${selectedText}\n`,
    capturePng: new Uint8Array([137, 80, 78, 71, suffix.length]),
    source: {
      pdfPath: `${suffix}.pdf`,
      pdfHash,
      page: 1,
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }],
      selectedText,
      type: "text"
    }
  });
}
