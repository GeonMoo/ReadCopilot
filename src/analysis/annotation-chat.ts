import type { ContextManifest } from "../domain/context-manifest";
import { AnalysisQueue } from "../queue/analysis-queue";
import type { PdfContextualAnnotationSettings, SecretStore } from "../settings/plugin-settings";
import { analysisArtifactDirectory, joinVaultPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";
import { reconcileAnalysisBundle } from "./analysis-writer";
import { ContextSelector } from "./context-selector";
import { ProviderClient } from "./provider/provider-client";
import { createProviderConfig, supportsVision } from "./provider/provider-config";
import type { AnnotationChatTurn, PdfChatSearchHit } from "./provider/analysis-provider";

export interface AnnotationChatInput {
  readonly annotationId: string;
  readonly pdfHash: string;
  readonly pageText: string;
  readonly question: string;
  readonly history: readonly AnnotationChatTurn[];
  readonly searchPdf?: (terms: readonly string[]) => readonly PdfChatSearchHit[];
}

export async function askAboutAnnotation(
  fs: VaultFileSystem, settings: PdfContextualAnnotationSettings, secrets: SecretStore,
  input: AnnotationChatInput, signal: AbortSignal, onDelta?: (delta: string) => void
): Promise<string> {
  const { annotationId, pdfHash, pageText, history } = input;
  const question = input.question.trim();
  if (!question) throw new Error("Enter a question.");
  signal.throwIfAborted();
  const { annotationsRoot } = settings;
  const { payload } = await new ContextSelector(fs, annotationsRoot).select({
    annotationId, pdfHash, question, contextBudget: settings.contextBudget
  });
  const { currentAnnotation, samePdfAnnotations } = payload;
  const { metadata } = currentAnnotation;
  const config = createProviderConfig(settings);
  const region = metadata.source.type === "region";
  const { conclusion, captureEvidence, capture } = await new AnalysisQueue(fs, annotationsRoot).withAnnotationMutation(annotationId, async () => {
    const directory = analysisArtifactDirectory(annotationsRoot, pdfHash, annotationId);
    await reconcileAnalysisBundle(fs, directory);
    const markdown = joinVaultPath(directory, "analysis.md");
    const manifestPath = joinVaultPath(directory, "context-manifest.json");
    let captureEvidence: string | undefined;
    if (region && !supportsVision(config) && await fs.exists(manifestPath)) {
      const manifest: ContextManifest = JSON.parse(await fs.readText(manifestPath));
      captureEvidence = manifest.selected.find((item) => item.annotationId === annotationId && item.stage === "current")?.excerpt;
    }
    return {
      conclusion: await fs.exists(markdown) ? await fs.readText(markdown) : "",
      captureEvidence,
      capture: region && supportsVision(config) ? await fs.readBinary(metadata.artifact.capture) : undefined
    };
  });
  signal.throwIfAborted();
  const apiKey = await secrets.getProviderApiKey(config.providerId);
  return new ProviderClient({ config, apiKey }).chat(
    { currentAnnotation, samePdfAnnotations, conclusion, pageText, captureEvidence, question, history },
    signal, capture?.byteLength ? capture : undefined, { onDelta, searchPdf: input.searchPdf }
  );
}
