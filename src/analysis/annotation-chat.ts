import type { ContextManifest } from "../domain/context-manifest";
import { AnalysisQueue } from "../queue/analysis-queue";
import type { PdfContextualAnnotationSettings, SecretStore } from "../settings/plugin-settings";
import { analysisArtifactDirectory, joinVaultPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";
import { reconcileAnalysisBundle } from "./analysis-writer";
import { readConclusionWithAppendix } from "./conclusion-appendix";
import { ContextSelector } from "./context-selector";
import { ProviderClient } from "./provider/provider-client";
import { acceptsCapture, createProviderConfig } from "./provider/provider-config";
import type { AnnotationChatTurn, PdfChatSearchHit } from "./provider/analysis-provider";
import { annotationTrailSource, type ReadingTrail, type TrailSource } from "../storage/reading-trail";

export interface AnnotationChatInput {
  readonly annotationId: string;
  readonly pdfHash: string;
  readonly pageText: string;
  readonly question: string;
  readonly reference?: string;
  readonly history: readonly AnnotationChatTurn[];
  readonly searchPdf?: (terms: readonly string[]) => readonly PdfChatSearchHit[];
  readonly trail?: { readonly store: ReadingTrail; readonly source: TrailSource; readonly use: boolean };
}

export async function askAboutAnnotation(
  fs: VaultFileSystem, settings: PdfContextualAnnotationSettings, secrets: SecretStore,
  input: AnnotationChatInput, signal: AbortSignal, onDelta?: (delta: string) => void
): Promise<string> {
  const { annotationId, pdfHash, pageText, history } = input;
  const question = input.question.trim();
  if (!question) throw new Error("Enter a question.");
  signal.throwIfAborted();
  const { trail } = input;
  const trailStart = await trail?.store.question(trail.source, question);
  const { annotationsRoot } = settings;
  const { payload } = await new ContextSelector(fs, annotationsRoot).select({
    annotationId, pdfHash, question, contextBudget: settings.contextBudget,
    readingTrail: trail?.use ? trailStart?.prior : undefined
  });
  const { currentAnnotation, samePdfAnnotations } = payload;
  const { metadata } = currentAnnotation;
  const config = createProviderConfig(settings);
  const useImage = acceptsCapture(config);
  const region = metadata.source.type === "region";
  const { conclusion, captureEvidence, capture } = await new AnalysisQueue(fs, annotationsRoot).withAnnotationMutation(annotationId, async () => {
    const directory = analysisArtifactDirectory(annotationsRoot, pdfHash, annotationId);
    await reconcileAnalysisBundle(fs, directory);
    const manifestPath = joinVaultPath(directory, "context-manifest.json");
    let captureEvidence: string | undefined;
    if (region && !useImage && await fs.exists(manifestPath)) {
      const manifest: ContextManifest = JSON.parse(await fs.readText(manifestPath));
      captureEvidence = manifest.selected.find((item) => item.annotationId === annotationId && item.stage === "current")?.excerpt;
    }
    return {
      conclusion: await readConclusionWithAppendix(fs, directory) ?? "",
      captureEvidence,
      capture: region && useImage ? await fs.readBinary(metadata.artifact.capture) : undefined
    };
  });
  signal.throwIfAborted();
  const apiKey = config.harness ? null : await secrets.getProviderApiKey(config.providerId);
  signal.throwIfAborted();
  let searchHits: readonly PdfChatSearchHit[] = [];
  const search = input.searchPdf;
  const answer = await new ProviderClient({ config, apiKey }).chat(
    { currentAnnotation, samePdfAnnotations, conclusion, pageText, captureEvidence, question, reference: input.reference, history, readingTrail: payload.readingTrail },
    signal, capture?.byteLength ? capture : undefined,
    { onDelta, searchPdf: search ? (terms) => { searchHits = search(terms); return searchHits; } : undefined }
  );
  signal.throwIfAborted();
  if (trail && trailStart) {
    const sources = [
      trail.source,
      ...samePdfAnnotations.map(({ metadata }) => annotationTrailSource(metadata.source)),
      ...searchHits.map(({ page }) => ({ document: trail.source.document, ...(trail.source.page ? { page } : {}) })),
      ...(payload.readingTrail ?? []).map(({ source }) => source)
    ];
    await trail.store.answer(trailStart.id, answer, [...new Map(sources.map((source) => [JSON.stringify(source), source])).values()]);
  }
  return answer;
}
