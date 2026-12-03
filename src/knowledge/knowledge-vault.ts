import { MarkdownView, TFile, TFolder, type App, type Editor } from "obsidian";
import { createPdfHash, sha256Hex, type AnnotationMetadata } from "../domain/annotation";
import { decodeDocument, readingDocumentKey } from "../integration/document/formats";
import { locateDocumentQuote } from "../integration/document/text-anchor";
import { loadObsidianPdfJs } from "../integration/pdf/owned-pdf-view";
import { AnalysisQueue } from "../queue/analysis-queue";
import { PositionIndex, type PositionIndexEntry } from "../storage/position-index";
import { annotationDirectory, joinVaultPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";
import { knowledgeMapsFolder, knowledgeNodeTitle, nodeProperty, nodeVersionId, type MaterialKind } from "./knowledge-node";
import type { Evidence, MaterialSnapshot } from "./material-snapshots";

export interface Candidate {
  readonly key: string;
  readonly kind: MaterialKind;
  readonly path: string;
  readonly label: string;
  readonly searchText: string;
  readonly explicit?: boolean;
  readonly entry?: PositionIndexEntry;
  readonly file?: TFile;
}

export class KnowledgeVault {
  private readonly queue: AnalysisQueue;

  constructor(private readonly app: App, private readonly fs: VaultFileSystem, private readonly root: string) {
    this.queue = new AnalysisQueue(fs, root);
  }

  nodeFiles(): TFile[] {
    return this.app.vault.getMarkdownFiles().filter((file) => this.nodeKey(file) || file.parent?.path === knowledgeMapsFolder);
  }

  async catalog(selectedNotes: readonly TFile[], target: TFile | undefined, signal: AbortSignal): Promise<Candidate[]> {
    const files = [...new Set([...this.nodeFiles(), ...selectedNotes])].filter((file) => file !== target);
    const index = await new PositionIndex(this.fs, this.root).load();
    const entries = Object.values(index.byAnnotationId);
    const candidates: Candidate[] = [];
    for (let start = 0; start < entries.length; start += 16) {
      signal.throwIfAborted();
      const batch = await Promise.all(entries.slice(start, start + 16).map((entry) => this.indexAnnotation(entry)));
      candidates.push(...batch.flat());
    }
    for (const file of files) {
      signal.throwIfAborted();
      const markdown = await this.readNote(file);
      const version = nodeVersionId(markdown);
      const explicit = selectedNotes.includes(file);
      if (!version && !explicit) continue;
      candidates.push({
        key: version ? this.nodeKey(file, markdown) ?? "node:" + file.path : "note:" + file.path,
        kind: version ? "node" : "note", path: file.path, label: file.basename, searchText: markdown, explicit, file
      });
    }
    return candidates;
  }

  linkedPaths(paths: readonly string[]): Set<string> {
    const seeds = new Set(paths);
    const related = new Set<string>();
    const graph = this.app.metadataCache.resolvedLinks;
    for (const path of seeds) {
      for (const destination of Object.keys(graph[path] ?? {})) related.add(destination);
    }
    for (const [source, links] of Object.entries(graph)) {
      if (paths.some((path) => Object.hasOwn(links, path))) related.add(source);
    }
    return related;
  }

  async load(candidate: Candidate): Promise<Evidence | undefined> {
    const { key, kind, path, label, entry, file } = candidate;
    const snapshot = { key, kind, path, label };
    const images = new Map<string, ArrayBuffer>();
    const image = async (name: string, bytes: ArrayBuffer) => {
      const digest = await sha256Hex(bytes);
      images.set(digest, bytes);
      return { name, digest };
    };
    if (entry) {
      return this.queue.withAnnotationMutation(entry.annotationId, async () => {
        const directory = annotationDirectory(this.root, entry.pdfHash, entry.annotationId);
        const metadata = await this.readIfPresent(joinVaultPath(directory, "metadata.json"));
        if (!metadata) return undefined;
        const { source } = JSON.parse(metadata) as AnnotationMetadata;
        const analysis = await this.currentAnalysis(directory);
        const sourceDirectory = kind === "conclusion" ? analysis : directory;
        const markdown = await this.readIfPresent(joinVaultPath(sourceDirectory, kind === "conclusion" ? "analysis.md" : "annotation.md"));
        if (markdown === undefined) return undefined;
        const attachments = [];
        const capture = await this.fs.readBinary(joinVaultPath(directory, "capture.png"));
        if (capture.byteLength) attachments.push(await image("capture.png", capture));
        const analysisImage = joinVaultPath(analysis, "analysis.png");
        if (kind === "conclusion" && await this.fs.exists(analysisImage)) {
          attachments.push(await image("analysis.png", await this.fs.readBinary(analysisImage)));
        }
        return {
          snapshot: {
            ...snapshot, markdown, metadata, document: source.pdfPath, page: source.page,
            location: source.textAnchor ? "Offset " + source.textAnchor.start : "Page " + source.page,
            references: kind === "conclusion" ? await this.readIfPresent(joinVaultPath(analysis, "references.md")) : undefined,
            manifest: kind === "conclusion" ? await this.readIfPresent(joinVaultPath(analysis, "context-manifest.json")) : undefined,
            images: attachments
          },
          images
        };
      });
    }
    if (!file || this.app.vault.getAbstractFileByPath(file.path) !== file) return undefined;
    const markdown = await this.readNote(file);
    const embeds = this.app.metadataCache.getFileCache(file)?.embeds ?? [];
    const attachments = new Map<string, { name: string; digest: string }>();
    for (const { link } of embeds) {
      const target = this.app.metadataCache.getFirstLinkpathDest(link, file.path);
      if (target && /^(png|jpe?g|gif|webp)$/i.test(target.extension) && !attachments.has(target.path)) {
        attachments.set(target.path, await image(target.basename + "." + target.extension, await this.app.vault.readBinary(target)));
      }
    }
    return { snapshot: { ...snapshot, path: file.path, markdown, version: nodeVersionId(markdown), images: [...attachments.values()] }, images };
  }

  async originalContext(snapshot: MaterialSnapshot): Promise<string | undefined> {
    if (!snapshot.metadata || !snapshot.document) return undefined;
    const { source } = JSON.parse(snapshot.metadata) as AnnotationMetadata;
    const file = this.app.vault.getAbstractFileByPath(snapshot.document);
    if (!(file instanceof TFile) || !/^(pdf|md|txt)$/i.test(file.extension)) return undefined;
    const bytes = await this.app.vault.readBinary(file);
    const extension = file.extension.toLowerCase();
    if (readingDocumentKey(extension, await createPdfHash(bytes), false) !== source.pdfHash) return undefined;
    let text: string;
    if (extension === "pdf") {
      const library = await loadObsidianPdfJs();
      const task = library.getDocument({ data: new Uint8Array(bytes) });
      try {
        const page = await (await task.promise).getPage(source.page);
        text = (await page.getTextContent()).items.map(({ str }) => str ?? "").join(" ");
      } finally {
        await task.destroy?.();
      }
    } else {
      text = decodeDocument(bytes, false);
    }
    const anchor = source.textAnchor ? locateDocumentQuote(text, source.textAnchor) :
      text.indexOf(source.selectedText?.replace(/\s+/g, " ").trim() ?? "");
    if (extension !== "pdf" && anchor < 0) return undefined;
    return text.slice(Math.max(0, anchor - 1100), Math.max(0, anchor - 1100) + 3600).trim() || undefined;
  }

  async readNote(file: TFile): Promise<string> {
    return this.findEditors(file)[0]?.getValue() ?? this.app.vault.read(file);
  }

  async reviewNote(file: TFile) {
    const disk = await this.app.vault.read(file);
    return { markdown: this.findEditors(file)[0]?.getValue() ?? disk, disk };
  }

  newPath(name: string): string {
    const title = knowledgeNodeTitle(name);
    let path = knowledgeMapsFolder + "/" + title + ".md";
    for (let count = 2; this.app.vault.getAbstractFileByPath(path); count++) {
      path = knowledgeMapsFolder + "/" + title + " (" + count + ").md";
    }
    return path;
  }

  async publish(path: string, markdown: string, update?: { file: TFile; expected: string; reviewedDisk?: string }): Promise<TFile> {
    if (!update) {
      if (!this.app.vault.getAbstractFileByPath(knowledgeMapsFolder)) {
        try {
          await this.app.vault.createFolder(knowledgeMapsFolder);
        } catch (error) {
          if (!(this.app.vault.getAbstractFileByPath(knowledgeMapsFolder) instanceof TFolder)) throw error;
        }
      }
      return this.app.vault.create(path, markdown);
    }
    const { file, expected } = update;
    const guard = (current: string) => {
      if (current !== expected || file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file) {
        throw new Error("This knowledge node changed during review. Run Update knowledge map again to review the latest content.");
      }
      return markdown;
    };
    if (update.reviewedDisk !== undefined) {
      const disk = await this.app.vault.read(file);
      if (disk !== update.reviewedDisk) guard(disk);
    }
    const editors = this.findEditors(file);
    if (editors.length) {
      for (const editor of editors) guard(editor.getValue());
      for (const editor of editors) {
        if (editor.getValue() === expected) editor.setValue(markdown);
      }
    } else {
      await this.app.vault.process(file, guard);
    }
    return file;
  }

  private findEditors(file: TFile): Editor[] {
    const editors = new Set<Editor>();
    this.app.workspace.iterateAllLeaves(({ view }) => {
      if (view instanceof MarkdownView && view.file === file && view.getMode() === "source") editors.add(view.editor);
    });
    return [...editors];
  }

  private nodeKey(file: TFile, markdown?: string): string | undefined {
    const id: unknown = (markdown && /^readcopilot-knowledge-node: ([a-f0-9-]{36})\r?$/m.exec(markdown)?.[1]) ||
      this.app.metadataCache.getFileCache(file)?.frontmatter?.[nodeProperty];
    return typeof id === "string" && /^[a-f0-9-]{36}$/.test(id) ? "node:" + id : undefined;
  }

  private async indexAnnotation(entry: PositionIndexEntry): Promise<Candidate[]> {
    if (!/^ann-[a-f0-9]{24}$/.test(entry.annotationId) || !/^[\w-]+$/.test(entry.pdfHash)) return [];
    return this.queue.withAnnotationMutation(entry.annotationId, async () => {
      const directory = annotationDirectory(this.root, entry.pdfHash, entry.annotationId);
      const raw = joinVaultPath(directory, "annotation.md");
      const markdown = await this.readIfPresent(raw);
      if (markdown === undefined) return [];
      const analysis = await this.currentAnalysis(directory);
      const conclusion = await this.readIfPresent(joinVaultPath(analysis, "analysis.md"));
      const document = entry.pdfPath.split("/").at(-1) ?? entry.pdfPath;
      const location = /\.pdf$/i.test(document) ? " · p. " + entry.page : "";
      const annotation: Candidate = {
        key: "annotation:" + entry.annotationId, kind: "annotation", path: raw, entry,
        label: document + location + " · 原始标注", searchText: (entry.selectedText ?? "") + "\n" + markdown
      };
      return conclusion?.trim() ? [annotation, {
        key: "conclusion:" + entry.annotationId, kind: "conclusion", path: joinVaultPath(directory, "analysis", "analysis.md"),
        label: document + location + " · 历史解读", searchText: conclusion, entry
      }] : [annotation];
    });
  }

  private async currentAnalysis(directory: string): Promise<string> {
    const current = joinVaultPath(directory, "analysis");
    return (await this.fs.exists(current)) || !(await this.fs.exists(current + ".bak")) ? current : current + ".bak";
  }

  private async readIfPresent(path: string): Promise<string | undefined> {
    if (!(await this.fs.exists(path))) return undefined;
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? this.readNote(file) : this.fs.readText(path);
  }
}
