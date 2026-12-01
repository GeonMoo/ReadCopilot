import type { AnnotationMetadata, AnnotationRecord, AnnotationSource, TextMark } from "../domain/annotation";
import { createImageFingerprint, normalizeTextMark } from "../domain/annotation";
import { AnalysisQueue } from "../queue/analysis-queue";
import type { AnalysisRunOutcome } from "../analysis/agent-orchestrator";
import { reconcileAnalysisBundle } from "../analysis/analysis-writer";
import { appendConclusionEntry } from "../analysis/conclusion-appendix";
import { referencesMarkdown } from "../analysis/references-markdown";
import { assertContextManifest, type ContextManifest } from "../domain/context-manifest";
import type { AnalysisQueueRecord } from "../queue/queue-record";
import { AnnotationStore } from "../storage/annotation-store";
import { PositionIndex } from "../storage/position-index";
import { analysisArtifactDirectory, annotationDirectory, joinVaultPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";
import type { PdfCaptureSelection, PdfSurfaceAdapter } from "../integration/pdf/pdf-surface-adapter";
import type { PdfContextualAnnotationSettings } from "../settings/plugin-settings";

export type WorkbenchStatus = "idle" | "capturing" | "queued" | "analyzing" | "complete" | "error";

export interface WorkbenchAnnotationViewModel {
  readonly annotationId: string;
  readonly page: number;
  readonly rects: AnnotationMetadata["source"]["rects"];
  readonly type: AnnotationMetadata["source"]["type"];
  readonly selectedText?: string;
  readonly textAnchor?: AnnotationSource["textAnchor"];
  readonly textMark?: TextMark;
  readonly colorOverride?: string;
  readonly annotationCreatedAt: string;
  readonly status: AnalysisQueueRecord["status"];
  readonly analysisCreatedAt?: string;
  readonly analysisMarkdown?: string;
  readonly analysisError?: string;
  readonly freshnessDepth: number;
}

export interface PdfWorkbenchState {
  readonly status: WorkbenchStatus;
  readonly pdfHash: string | null;
  readonly activeAnnotationId: string | null;
  readonly annotations: readonly WorkbenchAnnotationViewModel[];
  readonly error?: string;
}

export interface PdfWorkbenchControllerOptions {
  readonly fs: VaultFileSystem;
  readonly settings: PdfContextualAnnotationSettings;
  readonly surface: PdfSurfaceAdapter;
  readonly processQueued?: (annotationId?: string) => Promise<readonly AnalysisRunOutcome[]>;
  readonly now?: () => string;
  readonly onStateChange?: (state: PdfWorkbenchState) => void;
}

export class PdfWorkbenchController {
  private readonly store: AnnotationStore;
  private readonly queue: AnalysisQueue;
  private readonly index: PositionIndex;
  private readonly now: () => string;
  private state: PdfWorkbenchState;

  constructor(private readonly options: PdfWorkbenchControllerOptions) {
    this.store = new AnnotationStore(options.fs, options.settings.annotationsRoot);
    this.queue = new AnalysisQueue(options.fs, options.settings.annotationsRoot);
    this.index = new PositionIndex(options.fs, options.settings.annotationsRoot);
    this.now = options.now ?? (() => new Date().toISOString());
    this.state = {
      status: "idle",
      pdfHash: null,
      activeAnnotationId: null,
      annotations: []
    };
  }

  getState(): PdfWorkbenchState {
    return this.state;
  }

  showCapturing(): void {
    this.update({ status: "capturing", error: undefined });
  }

  showCaptureError(error: unknown): void {
    this.update({ status: "error", error: error instanceof Error ? error.message : String(error) });
  }

  async setCurrentPdf(pdfHash: string): Promise<PdfWorkbenchState> {
    if (this.state.pdfHash !== pdfHash) {
      this.update({ pdfHash, annotations: [], activeAnnotationId: null, status: "idle", error: undefined });
    }
    return this.refresh();
  }

  async capture(selection: PdfCaptureSelection, textMark?: TextMark, onSaved?: () => void): Promise<AnnotationRecord> {
    this.showCapturing();
    const normalized = await this.options.surface.normalizeSelection(selection);
    const source: AnnotationSource = {
      pdfPath: normalized.pdfPath,
      pdfHash: normalized.pdfHash,
      page: normalized.page,
      rects: normalized.rects,
      selectedText: normalized.selectedText,
      ...(normalized.textAnchor ? { textAnchor: normalized.textAnchor } : {}),
      imageFingerprint: normalized.type === "region" ? await createImageFingerprint(normalized.imageFingerprintSeed ?? normalized.imagePng) : undefined,
      type: normalized.type
    };
    const createdAt = this.now();
    const mark = textMark ? normalizeTextMark(textMark) : undefined;
    const record = await this.store.commitRawAnnotation({
      source,
      textMark: normalized.type === "text" ? mark : undefined,
      colorOverride: normalized.type === "region" ? mark?.color : undefined,
      annotationCreatedAt: createdAt,
      annotationMarkdown: annotationMarkdown(source, createdAt),
      capturePng: normalized.imagePng
    });

    this.update({ pdfHash: source.pdfHash, activeAnnotationId: record.annotationId, status: "queued" });
    await this.queue.enqueue(record, this.now());
    await this.refresh();
    onSaved?.();
    if (this.options.processQueued) {
      this.update({ status: "analyzing" });
      await this.options.processQueued();
      await this.refresh();
    }
    return record;
  }

  async reanalyze(annotationId: string): Promise<void> {
    const metadata = await this.readMetadata(annotationId);
    this.update({ activeAnnotationId: annotationId, pdfHash: metadata.source.pdfHash, status: "queued", error: undefined });
    await this.queue.enqueue(metadata, this.now());
    this.update({ status: "analyzing" });
    if (this.options.processQueued) {
      await this.options.processQueued(annotationId);
    }
    await this.refresh(annotationId);
  }

  async saveConclusion(annotationId: string, originalMarkdown: string, markdown: string): Promise<void> {
    if (!markdown.trim()) {
      throw new Error("Conclusion cannot be empty.");
    }
    const { fs, settings } = this.options;
    await this.queue.withAnnotationMutation(annotationId, async () => {
      const metadata = await this.readMetadata(annotationId);
      const path = joinVaultPath(analysisArtifactDirectory(settings.annotationsRoot, metadata.source.pdfHash, annotationId), "analysis.md");
      await fs.processText(path, (current) => {
        if (current !== originalMarkdown) {
          throw new Error("Conclusion changed. Reopen the editor to edit the latest version.");
        }
        return markdown;
      });
    });
    await this.refresh();
  }

  async appendToConclusion(annotationId: string, entry: string): Promise<void> {
    if (!entry.trim()) throw new Error("Appendix entry cannot be empty.");
    const { fs, settings } = this.options;
    await this.queue.withAnnotationMutation(annotationId, async () => {
      const metadata = await this.readMetadata(annotationId);
      const directory = analysisArtifactDirectory(settings.annotationsRoot, metadata.source.pdfHash, annotationId);
      await reconcileAnalysisBundle(fs, directory);
      const path = joinVaultPath(directory, "analysis.md");
      if (await fs.exists(path)) {
        await fs.processText(path, (current) => appendConclusionEntry(current, entry));
      } else {
        if (!(await fs.exists(directory))) await fs.mkdir(directory);
        await fs.writeText(path, appendConclusionEntry("", entry));
      }
    });
    await this.refresh();
  }

  async navigateTo(annotationId: string): Promise<void> {
    const metadata = await this.readMetadata(annotationId);
    await this.options.surface.navigateTo(metadata.source.page, metadata.source.rects, annotationId);
    await this.refresh(annotationId);
  }

  async setAnnotationColor(annotationId: string, color: string): Promise<void> {
    await this.store.setAnnotationColor(annotationId, color);
    await this.refresh();
  }

  async deleteAnnotation(annotationId: string): Promise<void> {
    await this.store.deleteAnnotation(annotationId);
    await this.refresh();
  }

  async analysisVersions(annotationId: string): Promise<readonly string[]> {
    return this.queue.withAnnotationMutation(annotationId, async () => {
      const { fs, settings } = this.options;
      const metadata = await this.readMetadata(annotationId);
      const current = analysisArtifactDirectory(settings.annotationsRoot, metadata.source.pdfHash, annotationId);
      await reconcileAnalysisBundle(fs, current);
      const history = joinVaultPath(current, "history");
      const archived = fs.list && await fs.exists(history) ? [...await fs.list(history)] : [];
      archived.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      const versions: string[] = [];
      for (const directory of [current, ...archived]) {
        if (await fs.exists(joinVaultPath(directory, "analysis.md"))) versions.push(directory);
      }
      return versions;
    });
  }

  async analysisReferences(annotationId: string, directory: string): Promise<string> {
    return this.queue.withAnnotationMutation(annotationId, async () => {
      const { fs } = this.options;
      const path = joinVaultPath(directory, "references.md");
      if (await fs.exists(path)) return path;
      if (!(await fs.exists(joinVaultPath(directory, "analysis.md")))) {
        throw new Error("Conclusion version is unavailable.");
      }
      const manifestPath = joinVaultPath(directory, "context-manifest.json");
      const manifest: ContextManifest = await fs.exists(manifestPath)
        ? JSON.parse(await fs.readText(manifestPath)) as ContextManifest
        : { selected: [], rejected: [] };
      assertContextManifest(manifest);
      await fs.writeText(path, referencesMarkdown(manifest));
      return path;
    });
  }

  async refresh(activeAnnotationId = this.state.activeAnnotationId ?? undefined): Promise<PdfWorkbenchState> {
    const { pdfHash } = this.state;
    if (!pdfHash) {
      this.update({ annotations: [], status: this.state.status === "error" ? "error" : "idle" });
      return this.state;
    }
    const snapshot = await this.index.load();
    const entries = this.index.findPdfAnnotations(snapshot, pdfHash);
    const annotations = await Promise.all(entries.map((entry) => this.toAnnotationViewModel(entry.annotationId, entry.pdfHash)));
    if (this.state.pdfHash !== pdfHash) {
      return this.state;
    }
    const ordered = annotations.sort((a, b) => a.annotationCreatedAt.localeCompare(b.annotationCreatedAt) || a.annotationId.localeCompare(b.annotationId));
    const withFreshness = applyStrictFreshnessDepth(ordered);
    const active = withFreshness.find((annotation) => annotation.annotationId === activeAnnotationId)?.annotationId ?? withFreshness[0]?.annotationId ?? null;
    const terminalStatus = withFreshness.some((item) => item.status === "ANALYZING")
      ? "analyzing"
      : withFreshness.some((item) => item.status === "QUEUED")
        ? "queued"
        : "complete";
    this.update({ annotations: withFreshness, activeAnnotationId: active, status: withFreshness.length ? terminalStatus : "idle" });
    return this.state;
  }

  private async toAnnotationViewModel(annotationId: string, pdfHash: string): Promise<WorkbenchAnnotationViewModel> {
    const metadata = await this.readMetadata(annotationId, pdfHash);
    const queueRecord = await this.queue.load(annotationId);
    const analysisDir = analysisArtifactDirectory(this.options.settings.annotationsRoot, metadata.source.pdfHash, annotationId);
    const analysisMd = joinVaultPath(analysisDir, "analysis.md");
    return {
      annotationId,
      page: metadata.source.page,
      rects: metadata.source.rects,
      type: metadata.source.type,
      selectedText: metadata.source.selectedText,
      ...(metadata.source.textAnchor ? { textAnchor: metadata.source.textAnchor } : {}),
      textMark: metadata.textMark ? normalizeTextMark(metadata.textMark) : undefined,
      colorOverride: metadata.colorOverride ? normalizeTextMark({ color: metadata.colorOverride }).color : undefined,
      annotationCreatedAt: metadata.annotationCreatedAt,
      status: queueRecord?.status ?? "PERSISTED",
      analysisCreatedAt: queueRecord?.analysisCreatedAt,
      analysisError: queueRecord?.analysisError,
      analysisMarkdown: await this.options.fs.exists(analysisMd) ? await this.options.fs.readText(analysisMd) : undefined,
      freshnessDepth: 0
    };
  }

  private async readMetadata(annotationId: string, pdfHash?: string): Promise<AnnotationMetadata> {
    const hash = pdfHash ?? this.index.findAnnotation(await this.index.load(), annotationId)?.pdfHash;
    if (!hash) {
      throw new Error(`annotation not found: ${annotationId}`);
    }
    return JSON.parse(await this.options.fs.readText(joinVaultPath(annotationDirectory(this.options.settings.annotationsRoot, hash, annotationId), "metadata.json"))) as AnnotationMetadata;
  }

  private update(patch: Partial<PdfWorkbenchState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onStateChange?.(this.state);
  }
}

export function applyStrictFreshnessDepth(annotations: readonly WorkbenchAnnotationViewModel[]): readonly WorkbenchAnnotationViewModel[] {
  const analyzed = annotations
    .filter((annotation) => annotation.analysisCreatedAt)
    .sort((a, b) => a.analysisCreatedAt!.localeCompare(b.analysisCreatedAt!) || a.annotationId.localeCompare(b.annotationId));
  const depthById = new Map<string, number>();
  analyzed.forEach((annotation, index) => {
    depthById.set(annotation.annotationId, analyzed.length === 1 ? 1 : (index + 1) / analyzed.length);
  });
  return annotations.map((annotation) => ({
    ...annotation,
    freshnessDepth: depthById.get(annotation.annotationId) ?? 0
  }));
}

function annotationMarkdown(source: AnnotationSource, createdAt: string): string {
  const heading = source.type === "text" ? "Text annotation" : "Region annotation";
  const body = source.type === "text" ? source.selectedText : source.imageFingerprint;
  const kind = /\.pdf$/i.test(source.pdfPath) ? "PDF" : "Document";
  const location = source.textAnchor ? "" : `- Page: ${source.page}\n`;
  return `# ${heading}\n\n- ${kind}: [[${source.pdfPath}]]\n${location}- Created: ${createdAt}\n\n${body ?? ""}\n`;
}
