import { describe, expect, it, vi } from "vitest";
import { AgentOrchestrator } from "../../src/analysis/agent-orchestrator";
import type { AnalysisProvider, AnalysisProviderRequest } from "../../src/analysis/provider/analysis-provider";
import { analysisArtifactDirectory, joinVaultPath } from "../../src/storage/vault-paths";
import { DEFAULT_SETTINGS, selectProvider, type SecretStore } from "../../src/settings/plugin-settings";
import { AnnotationStore } from "../../src/storage/annotation-store";
import { AnalysisQueue } from "../../src/queue/analysis-queue";
import { createPdfHash } from "../../src/domain/annotation";
import type { AnnotationMetadata } from "../../src/domain/annotation";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

describe("provider context orchestration", () => {
  it("sends only current and same-PDF context, includes later annotations on re-analysis, and persists an inspectable manifest", async () => {
    const fs = new InMemoryVaultFileSystem();
    const samePdfHash = await createPdfHash("same pdf bytes");
    const current = await persistedRawAnnotation(fs, samePdfHash, "current", 1, "2026-08-11T14:00:00.000Z");
    const later = await persistedRawAnnotation(fs, samePdfHash, "later", 3, "2026-08-11T14:10:00.000Z");
    const otherPdf = await persistedRawAnnotation(fs, await createPdfHash("other pdf bytes"), "other", 1, "2026-08-11T14:20:00.000Z");
    await fs.writeText("Agent Profile.md", "# Profile\n\nUse concise explanations.\n");

    const queue = new AnalysisQueue(fs, "PDF Notes");
    await queue.enqueue(current, "2026-08-11T15:00:00.000Z");
    const provider = new CapturingProvider("first analysis");
    const orchestrator = new AgentOrchestrator({
      fs,
      settings: DEFAULT_SETTINGS,
      secrets: new StaticSecretStore("sk-SECRET-123456789"),
      ownerId: "test-worker",
      provider,
      now: sequenceNow("2026-08-11T15:00:01.000Z", "2026-08-11T15:00:02.000Z")
    });

    const first = await orchestrator.processQueued();
    expect(first.map((outcome) => outcome.status)).toEqual(["completed"]);
    expect(provider.requests[0].payload.currentAnnotation.annotationId).toBe(current.annotationId);
    expect(provider.requests[0].capturePng).toBeUndefined();
    expect(provider.requests[0].payload.samePdfAnnotations.map((item) => item.annotationId)).toEqual([later.annotationId]);
    expect(provider.requests[0].payload.samePdfAnnotations.map((item) => item.metadata.source.pdfHash)).toEqual([samePdfHash]);
    expect(JSON.stringify(provider.requests[0].payload)).not.toContain(otherPdf.source.pdfHash);

    provider.markdown = "second analysis";
    await queue.enqueue(current, "2026-08-11T16:00:00.000Z");
    const second = await orchestrator.processQueued();
    expect(second.map((outcome) => outcome.status)).toEqual(["completed"]);

    const reanalysisPayload = provider.requests[1].payload;
    expect(reanalysisPayload.previousAnalysis?.gamma).toBe(DEFAULT_SETTINGS.defaultGamma);
    expect(reanalysisPayload.previousAnalysis?.weightedText).toContain("gamma=0.30");
    expect(reanalysisPayload.previousAnalysis?.weightedText).toContain("first analysis");
    expect(reanalysisPayload.samePdfAnnotations.map((item) => item.annotationId)).toEqual([later.annotationId]);
    expect(reanalysisPayload.contextManifest.rejected).toContainEqual({
      annotationId: otherPdf.annotationId,
      reason: "rejected because annotation belongs to a different PDF",
      relevance: 0
    });

    const analysisDir = analysisArtifactDirectory("PDF Notes", samePdfHash, current.annotationId);
    expect(await fs.readText(joinVaultPath(analysisDir, "analysis.md"))).toBe("second analysis");
    const manifest = JSON.parse(await fs.readText(joinVaultPath(analysisDir, "context-manifest.json")));
    expect(manifest.selected.map((item: { annotationId: string }) => item.annotationId)).toContain(later.annotationId);
    expect(manifest.rejected.map((item: { annotationId: string }) => item.annotationId)).toContain(otherPdf.annotationId);
    expect([...fs.snapshot().values()].filter((value): value is string => typeof value === "string").join("\n")).not.toContain("sk-SECRET-123456789");
  });

  it("loads only the current stored region PNG for DeepSeek Flash, including after requeue", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("region pdf bytes");
    const store = new AnnotationStore(fs, "PDF Notes");
    const capturePng = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
    const region = await store.commitRawAnnotation({
      annotationCreatedAt: "2026-08-11T14:00:00.000Z",
      annotationMarkdown: "# Region",
      capturePng,
      source: {
        pdfPath: "region.pdf",
        pdfHash,
        page: 1,
        rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }],
        imageFingerprint: "region-image",
        type: "region"
      }
    });
    await persistedRawAnnotation(fs, pdfHash, "context", 2, "2026-08-11T14:01:00.000Z");
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const provider = new CapturingProvider("figure explanation");
    const orchestrator = new AgentOrchestrator({
      fs, settings: selectProvider(DEFAULT_SETTINGS, "deepseek"), secrets: new StaticSecretStore(null),
      ownerId: "test-worker", provider
    });

    for (const hour of ["15", "16"]) {
      await queue.enqueue(region, `2026-08-11T${hour}:00:00.000Z`);
      expect(await orchestrator.processQueued()).toMatchObject([{ status: "completed" }]);
      const request = provider.requests.at(-1)!;
      expect(request.capturePng).toEqual(capturePng.buffer);
      expect(request.payload.samePdfAnnotations).toHaveLength(1);
      expect(request.payload.samePdfAnnotations[0]).not.toHaveProperty("capturePng");
    }
  });

  it("redacts provider error secrets and echoed prompt snippets, then requeues the current run", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("same pdf bytes");
    const current = await persistedRawAnnotation(fs, pdfHash, "current-secret", 1, "2026-08-11T14:00:00.000Z");
    await fs.writeText("Agent Profile.md", "# Profile\n\nprivate profile payload\n");
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const queued = await queue.enqueue(current, "2026-08-11T15:00:00.000Z");
    const rawPrompt = await fs.readText(current.artifact.rawMarkdown);
    const provider = new FailingProvider(`provider leaked sk-SECRET-123456789 and ${rawPrompt}`);

    const outcomes = await new AgentOrchestrator({
      fs,
      settings: DEFAULT_SETTINGS,
      secrets: new StaticSecretStore("sk-SECRET-123456789"),
      ownerId: "test-worker",
      provider,
      now: sequenceNow("2026-08-11T15:00:01.000Z", "2026-08-11T15:00:02.000Z")
    }).processQueued();

    expect(outcomes[0]).toMatchObject({ status: "failed", analysisRunId: queued.record.analysisRunId });
    expect(outcomes[0].error).toContain("[REDACTED]");
    expect(outcomes[0].error).not.toContain("sk-SECRET-123456789");
    expect(outcomes[0].error).not.toContain(rawPrompt);
    const record = await queue.load(current.annotationId);
    expect(record?.status).toBe("QUEUED");
    expect(record?.analysisRunId).toBe(queued.record.analysisRunId);
    expect(record?.lease).toBeUndefined();
    expect(record).toHaveProperty("analysisError", "provider leaked [REDACTED] and [REDACTED]");

    const unrelated = await persistedRawAnnotation(fs, pdfHash, "other waiting capture", 2, "2026-08-11T15:02:00.000Z");
    await queue.enqueue(unrelated, "2026-08-11T15:02:01.000Z");
    const retryProvider = new CapturingProvider("analysis after retry");
    const retried = await new AgentOrchestrator({
      fs,
      settings: DEFAULT_SETTINGS,
      secrets: new StaticSecretStore(null),
      ownerId: "test-worker",
      provider: retryProvider
    }).processQueued(undefined, current.annotationId);
    expect(retried).toMatchObject([{ annotationId: current.annotationId, status: "completed" }]);
    expect(await queue.load(unrelated.annotationId)).toMatchObject({ status: "QUEUED" });
    expect(await queue.load(current.annotationId)).not.toHaveProperty("analysisError");
  });

  it("aborts provider work and does not requeue over a newer run", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("same pdf bytes");
    const current = await persistedRawAnnotation(fs, pdfHash, "current-abort", 1, "2026-08-11T14:00:00.000Z");
    await fs.writeText("Agent Profile.md", "# Profile\n");
    const queue = new AnalysisQueue(fs, "PDF Notes");
    await queue.enqueue(current, "2026-08-11T15:00:00.000Z");
    const provider = new WaitingProvider();
    const controller = new AbortController();
    const onAnalysisChange = vi.fn();

    const processing = new AgentOrchestrator({
      fs,
      settings: DEFAULT_SETTINGS,
      secrets: new StaticSecretStore(null),
      ownerId: "test-worker",
      provider,
      onAnalysisChange,
      now: sequenceNow("2026-08-11T15:00:01.000Z", "2026-08-11T15:00:02.000Z")
    }).processQueued(controller.signal);

    await provider.waitForRequest();
    expect(onAnalysisChange.mock.calls).toEqual([
      [expect.objectContaining({ annotationId: current.annotationId, lease: expect.objectContaining({ acquiredAt: "2026-08-11T15:00:01.000Z" }) }), true]
    ]);
    const newer = await queue.enqueue(current, "2026-08-11T16:00:00.000Z");
    controller.abort(new DOMException("cancelled by test", "AbortError"));
    const outcomes = await processing;

    expect(outcomes[0].status).toBe("failed");
    expect(onAnalysisChange.mock.calls).toEqual([
      [onAnalysisChange.mock.calls[0][0], true],
      [onAnalysisChange.mock.calls[0][0], false]
    ]);
    const record = await queue.load(current.annotationId);
    expect(record?.status).toBe("QUEUED");
    expect(record?.analysisRunId).toBe(newer.record.analysisRunId);
    expect(record?.lease).toBeUndefined();
  });
});

class CapturingProvider implements AnalysisProvider {
  readonly requests: AnalysisProviderRequest[] = [];

  constructor(public markdown: string) {}

  analyze(request: AnalysisProviderRequest): Promise<{ readonly markdown: string; readonly imagePng: Uint8Array }> {
    this.requests.push(request);
    return Promise.resolve({ markdown: this.markdown, imagePng: new Uint8Array([137, 80, 78, 71]) });
  }
}

class FailingProvider implements AnalysisProvider {
  constructor(private readonly message: string) {}

  analyze(): Promise<{ readonly markdown: string; readonly imagePng: Uint8Array }> {
    return Promise.reject(new Error(this.message));
  }
}

class WaitingProvider implements AnalysisProvider {
  private requested!: () => void;
  private readonly requestedPromise = new Promise<void>((resolve) => {
    this.requested = resolve;
  });

  analyze(_request: AnalysisProviderRequest, signal: AbortSignal): Promise<{ readonly markdown: string; readonly imagePng: Uint8Array }> {
    this.requested();
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }

  waitForRequest(): Promise<void> {
    return this.requestedPromise;
  }
}

class StaticSecretStore implements SecretStore {
  constructor(private readonly apiKey: string | null) {}

  getProviderApiKey(): Promise<string | null> {
    return Promise.resolve(this.apiKey);
  }

  setProviderApiKey(): Promise<void> {
    return Promise.resolve();
  }

  deleteProviderApiKey(): Promise<void> {
    return Promise.resolve();
  }
}

async function persistedRawAnnotation(
  fs: InMemoryVaultFileSystem,
  pdfHash: string,
  suffix: string,
  page: number,
  annotationCreatedAt: string
): Promise<AnnotationMetadata> {
  const selectedText = `provider context ${suffix}`;
  const store = new AnnotationStore(fs, "PDF Notes");
  const record = await store.commitRawAnnotation({
    annotationCreatedAt,
    annotationMarkdown: `# Annotation\n\n${selectedText}\n`,
    capturePng: new Uint8Array([137, 80, 78, 71, suffix.length]),
    source: {
      pdfPath: `${pdfHash}.pdf`,
      pdfHash,
      page,
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }],
      selectedText,
      type: "text"
    }
  });
  return record;
}

function sequenceNow(...values: readonly string[]): () => string {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}
