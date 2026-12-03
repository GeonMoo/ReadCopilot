import type { PdfContextualAnnotationSettings, SecretStore } from "../settings/plugin-settings";
import { AnalysisQueue } from "../queue/analysis-queue";
import type { AnalysisQueueRecord } from "../queue/queue-record";
import type { VaultFileSystem } from "../storage/write-plan";
import { annotationDirectory, joinVaultPath } from "../storage/vault-paths";
import { AnalysisArtifactWriter } from "./analysis-writer";
import { ContextSelector, type ContextSelection } from "./context-selector";
import { SEARCH_LIMIT, type AnalysisProvider } from "./provider/analysis-provider";
import { acceptsCapture, createProviderConfig } from "./provider/provider-config";
import { ProviderClient } from "./provider/provider-client";
import { redactString } from "./provider/redaction";
import type { ReadingTrail, TrailStart } from "../storage/reading-trail";

export interface AnalysisOrchestratorOptions {
  readonly fs: VaultFileSystem;
  readonly settings: PdfContextualAnnotationSettings;
  readonly secrets: SecretStore;
  readonly ownerId: string;
  readonly leaseMs?: number;
  readonly provider?: AnalysisProvider;
  readonly now?: () => string;
  readonly onAnalysisChange?: (record: AnalysisQueueRecord, running: boolean) => void;
  readonly readingTrail?: ReadingTrail;
  readonly trailStart?: TrailStart;
}

export interface AnalysisRunOutcome {
  readonly annotationId: string;
  readonly analysisRunId: string;
  readonly status: "completed" | "skipped" | "failed";
  readonly artifacts?: {
    readonly markdown: string;
    readonly image: string;
    readonly contextManifest?: string;
    readonly references?: string;
  };
  readonly error?: string;
}

export class AgentOrchestrator {
  private readonly queue: AnalysisQueue;
  private readonly selector: ContextSelector;
  private readonly writer: AnalysisArtifactWriter;
  private readonly leaseMs: number;
  private readonly now: () => string;

  constructor(private readonly options: AnalysisOrchestratorOptions) {
    this.queue = new AnalysisQueue(options.fs, options.settings.annotationsRoot);
    this.selector = new ContextSelector(options.fs, options.settings.annotationsRoot);
    this.writer = new AnalysisArtifactWriter(options.fs, options.settings.annotationsRoot);
    const { timeoutMs, maxRetries, backoffMs } = options.settings.provider;
    const requestBudget = timeoutMs * (1 + maxRetries) + backoffMs * maxRetries * (maxRetries + 1) / 2;
    this.leaseMs = options.leaseMs ?? (SEARCH_LIMIT + 2) * requestBudget + 60000;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async processQueued(signal: AbortSignal = new AbortController().signal, annotationId?: string): Promise<readonly AnalysisRunOutcome[]> {
    const records = annotationId ? [await this.queue.load(annotationId)] : await this.queue.list();
    const queued = records.filter((record): record is AnalysisQueueRecord =>
      record?.status === "QUEUED" && Boolean(record.analysisRunId)
    );
    const concurrency = createProviderConfig(this.options.settings).policy.concurrency;
    return mapLimit(queued, concurrency, (record) => this.processRecord(record, signal));
  }

  private async processRecord(record: AnalysisQueueRecord, signal: AbortSignal): Promise<AnalysisRunOutcome> {
    if (!record.analysisRunId) {
      return { annotationId: record.annotationId, analysisRunId: "", status: "skipped" };
    }
    let acquired: AnalysisQueueRecord | null = null;
    let apiKey: string | null = null;
    let selection: ContextSelection | null = null;
    try {
      const acquiredAt = this.now();
      const leaseExpiresAt = new Date(Date.parse(acquiredAt) + this.leaseMs).toISOString();
      acquired = await this.queue.acquire(record.annotationId, this.options.ownerId, acquiredAt, leaseExpiresAt);
      this.options.onAnalysisChange?.(acquired, true);
      const config = createProviderConfig(this.options.settings);
      if (!config.harness) apiKey = await this.options.secrets.getProviderApiKey(config.providerId);
      const provider = this.options.provider ?? new ProviderClient({
        config,
        apiKey
      });
      const { readingTrail, trailStart, settings } = this.options;
      selection = await this.selector.select({
        annotationId: acquired.annotationId,
        pdfHash: acquired.pdfHash,
        profileNotePath: this.options.settings.profileNotePath,
        contextBudget: this.options.settings.contextBudget,
        readingTrail: acquired.readingTrailId && settings.useReadingTrail
          ? (trailStart?.id === acquired.readingTrailId ? trailStart.prior.slice(-settings.readingTrailLimit) : await readingTrail?.snapshot())
          : undefined,
        trailEventId: acquired.readingTrailId
      });
      const { fs } = this.options;
      let capturePng: ArrayBuffer | undefined;
      if (selection.payload.currentAnnotation.metadata.source.type === "region" && acceptsCapture(config)) {
        const directory = annotationDirectory(settings.annotationsRoot, acquired.pdfHash, acquired.annotationId);
        capturePng = await fs.readBinary(joinVaultPath(directory, "capture.png"));
        if (capturePng.byteLength === 0) {
          throw new Error("The region capture is empty");
        }
      }
      if (!capturePng) await selection.prepareContext?.("");
      const result = await provider.analyze({
        analysisRunId: acquired.analysisRunId!,
        model: config.model,
        payload: selection.payload,
        capturePng,
        prepareContext: selection.prepareContext,
        searchContext: selection.searchContext
      }, signal);
      signal.throwIfAborted();
      const analysisCreatedAt = this.now();
      const annotationLinks = [selection.payload.currentAnnotation, ...selection.payload.samePdfAnnotations]
        .map(({ annotationId, metadata }) => `- [[${metadata.artifact.rawMarkdown}|p. ${metadata.source.page} · ${annotationId}]]`);
      const artifacts = await this.writer.writeCurrent({
        annotationId: acquired.annotationId,
        analysisRunId: acquired.analysisRunId!,
        analysisCreatedAt,
        markdown: `${result.markdown.trimEnd()}\n\n## Source annotations\n\n${annotationLinks.join("\n")}\n`,
        imagePng: result.imagePng,
        contextManifest: selection.manifest
      });
      if (acquired.readingTrailId) {
        await this.options.readingTrail?.explain(acquired.readingTrailId, acquired.analysisRunId!, result.markdown);
      }
      return {
        annotationId: acquired.annotationId,
        analysisRunId: acquired.analysisRunId!,
        status: "completed",
        artifacts
      };
    } catch (error) {
      const message = sanitizeError(error, apiKey, selection);
      if (acquired?.analysisRunId) {
        await this.queue.requeueCurrent(acquired.annotationId, acquired.analysisRunId, this.now(), message);
      }
      return {
        annotationId: record.annotationId,
        analysisRunId: record.analysisRunId,
        status: "failed",
        error: message
      };
    } finally {
      if (acquired) {
        this.options.onAnalysisChange?.(acquired, false);
      }
    }
  }
}

function sanitizeError(error: unknown, apiKey: string | null, selection: ContextSelection | null): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactString(message, [
    apiKey,
    selection?.payload.currentAnnotation.rawMarkdown,
    selection?.payload.profileNote.markdown,
    ...(selection?.payload.samePdfAnnotations.flatMap((annotation) => [annotation.rawMarkdown, annotation.historicalInterpretation?.excerpt]) ?? []),
    ...(selection?.payload.readingTrail?.flatMap(({ excerpt, question }) => [excerpt, question]) ?? [])
  ]);
}

async function mapLimit<T, R>(items: readonly T[], limit: number, operation: (item: T) => Promise<R>): Promise<readonly R[]> {
  const results: R[] = [];
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await operation(items[current]);
    }
  });
  await Promise.all(workers);
  return results;
}
