import type { AnnotationMetadata } from "../domain/annotation";
import { assertContextManifest, type ContextDecision, type ContextManifest } from "../domain/context-manifest";
import { PositionIndex, type PositionIndexEntry } from "../storage/position-index";
import { analysisArtifactDirectory, annotationDirectory, joinVaultPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";
import { weightPreviousAnalysis } from "./gamma";
import { reconcileAnalysisBundle } from "./analysis-writer";
import type { AnalysisProviderPayload, AnalysisContextAnnotation } from "./provider/analysis-provider";

export interface ContextSelectionInput {
  readonly annotationId: string;
  readonly pdfHash: string;
  readonly profileNotePath: string;
  readonly gamma: number;
  readonly maxSamePdfAnnotations?: number;
}

export interface ContextSelection {
  readonly payload: AnalysisProviderPayload;
  readonly manifest: ContextManifest;
}

export class ContextSelector {
  private readonly index: PositionIndex;

  constructor(private readonly fs: VaultFileSystem, private readonly annotationsRoot: string) {
    this.index = new PositionIndex(fs, annotationsRoot);
  }

  async select(input: ContextSelectionInput): Promise<ContextSelection> {
    const snapshot = await this.index.load();
    const currentEntry = this.index.findAnnotation(snapshot, input.annotationId);
    if (!currentEntry) {
      throw new Error(`annotation not found in position index: ${input.annotationId}`);
    }
    if (currentEntry.pdfHash !== input.pdfHash) {
      throw new Error("queue record pdf hash does not match annotation index");
    }

    const current = await this.annotationContext(currentEntry, 1, "current annotation raw payload");
    const samePdfEntries = this.index.findPdfAnnotations(snapshot, input.pdfHash)
      .filter((entry) => entry.annotationId !== input.annotationId)
      .map((entry) => ({
        entry,
        relevance: relevanceFor(currentEntry, entry),
        reason: reasonFor(currentEntry, entry)
      }))
      .sort((a, b) => b.relevance - a.relevance || a.entry.annotationId.localeCompare(b.entry.annotationId));

    const max = input.maxSamePdfAnnotations ?? samePdfEntries.length;
    const selectedSamePdf = samePdfEntries.slice(0, max);
    const overflowRejected = samePdfEntries.slice(max);
    const selectedAnnotations = await Promise.all(selectedSamePdf.map((item) => this.annotationContext(item.entry, item.relevance, item.reason)));
    const profileNote = await this.readProfileNote(input.profileNotePath);
    const previousAnalysis = await this.readPreviousAnalysis(input.annotationId, input.pdfHash, input.gamma);

    const selected: ContextDecision[] = [
      { annotationId: current.annotationId, reason: current.reason, relevance: current.relevance },
      ...selectedAnnotations.map((item) => ({ annotationId: item.annotationId, reason: item.reason, relevance: item.relevance })),
      { annotationId: `profile:${input.profileNotePath}`, reason: profileNote.markdown ? "explicit profile note included" : "explicit profile note path inspected but note is missing", relevance: profileNote.markdown ? 1 : 0 },
      ...(previousAnalysis ? [{ annotationId: `previous-analysis:${input.annotationId}`, reason: `previous analysis included with gamma ${previousAnalysis.gamma.toFixed(2)}`, relevance: previousAnalysis.gamma }] : [])
    ];
    const rejected: ContextDecision[] = [
      ...overflowRejected.map((item) => ({ annotationId: item.entry.annotationId, reason: "same-PDF annotation outside context budget", relevance: item.relevance })),
      ...Object.values(snapshot.byAnnotationId)
        .filter((entry) => entry.pdfHash !== input.pdfHash)
        .map((entry) => ({ annotationId: entry.annotationId, reason: "rejected because annotation belongs to a different PDF", relevance: 0 }))
    ];
    const manifest = { selected, rejected };
    assertContextManifest(manifest);

    return {
      manifest,
      payload: {
        currentAnnotation: current,
        samePdfAnnotations: selectedAnnotations,
        profileNote,
        previousAnalysis,
        contextManifest: manifest
      }
    };
  }

  private async annotationContext(entry: PositionIndexEntry, relevance: number, reason: string): Promise<AnalysisContextAnnotation> {
    const directory = annotationDirectory(this.annotationsRoot, entry.pdfHash, entry.annotationId);
    const { textMark, ...metadata } = JSON.parse(await this.fs.readText(joinVaultPath(directory, "metadata.json"))) as AnnotationMetadata;
    if (metadata.source.pdfHash !== entry.pdfHash) {
      throw new Error("annotation metadata pdf hash does not match position index");
    }
    return {
      annotationId: entry.annotationId,
      rawMarkdown: await this.fs.readText(joinVaultPath(directory, "annotation.md")),
      metadata,
      relevance,
      reason
    };
  }

  private async readProfileNote(path: string): Promise<{ readonly path: string; readonly markdown: string }> {
    if (!(await this.fs.exists(path))) {
      return { path, markdown: "" };
    }
    return { path, markdown: await this.fs.readText(path) };
  }

  private async readPreviousAnalysis(annotationId: string, pdfHash: string, gamma: number) {
    const directory = analysisArtifactDirectory(this.annotationsRoot, pdfHash, annotationId);
    await reconcileAnalysisBundle(this.fs, directory);
    const path = joinVaultPath(directory, "analysis.md");
    if (!(await this.fs.exists(path))) {
      return undefined;
    }
    return weightPreviousAnalysis(annotationId, await this.fs.readText(path), gamma);
  }
}

function relevanceFor(current: PositionIndexEntry, candidate: PositionIndexEntry): number {
  if (current.page === candidate.page) {
    return 1;
  }
  const pageDistance = Math.abs(current.page - candidate.page);
  return Math.max(0.1, 1 / (pageDistance + 1));
}

function reasonFor(current: PositionIndexEntry, candidate: PositionIndexEntry): string {
  if (candidate.page === current.page) {
    return "same PDF and same page";
  }
  if (candidate.page > current.page) {
    return "same PDF later annotation available for re-analysis";
  }
  return "same PDF earlier annotation";
}
