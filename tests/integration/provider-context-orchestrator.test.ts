import { describe, expect, it, vi } from "vitest";
import { AgentOrchestrator } from "../../src/analysis/agent-orchestrator";
import { askAboutAnnotation } from "../../src/analysis/annotation-chat";
import type { AnalysisProvider, AnalysisProviderRequest } from "../../src/analysis/provider/analysis-provider";
import * as harnessClient from "../../src/analysis/provider/harness-client";
import { createProviderConfig } from "../../src/analysis/provider/provider-config";
import { ProviderClient } from "../../src/analysis/provider/provider-client";
import { analysisArtifactDirectory, joinVaultPath } from "../../src/storage/vault-paths";
import { DEFAULT_SETTINGS, selectProvider, type SecretStore } from "../../src/settings/plugin-settings";
import { AnnotationStore } from "../../src/storage/annotation-store";
import { AnalysisQueue } from "../../src/queue/analysis-queue";
import { createPdfHash } from "../../src/domain/annotation";
import type { AnnotationMetadata } from "../../src/domain/annotation";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

describe("provider context orchestration", () => {
  it.each(["codex", "claude"] as const)("uses the %s harness for conclusions and chat without fetching an API key", async (kind) => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("harness fixture");
    const current = await persistedRawAnnotation(fs, pdfHash, "The experiment measured 78 ms.", 1, "2026-08-11T14:00:00.000Z");
    const { annotationId } = current;
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const settings = {
      ...DEFAULT_SETTINGS, analysisMode: "harness" as const,
      harness: { ...DEFAULT_SETTINGS.harness, kind, model: "cli-model" }
    };
    const secrets = new StaticSecretStore(null);
    const getApiKey = vi.spyOn(secrets, "getProviderApiKey");
    const complete = vi.spyOn(harnessClient, "callHarness")
      .mockResolvedValueOnce("The measured latency was 78 ms.")
      .mockResolvedValueOnce("SEARCH: input size")
      .mockResolvedValueOnce("The input was 2,000 tokens on page 2.");
    try {
      await queue.enqueue(current, "2026-08-11T15:00:00.000Z");
      const orchestrator = new AgentOrchestrator({ fs, settings, secrets, ownerId: "test" });
      const [outcome] = await orchestrator.processQueued();
      expect(outcome.status).toBe("completed");
      expect(await fs.readText(outcome.artifacts!.markdown)).toContain("The measured latency was 78 ms.");

      const searchPdf = vi.fn(() => [{ page: 2, excerpt: "The input size was 2,000 tokens." }]);
      const history = [{ question: "What was measured?", answer: "Latency." }];
      const answer = await askAboutAnnotation(fs, settings, secrets, {
        annotationId, pdfHash, question: "What was the input size?", history, pageText: "The experiment measured 78 ms.", searchPdf
      }, new AbortController().signal);
      expect(answer).toBe("The input was 2,000 tokens on page 2.");
      expect(searchPdf).toHaveBeenCalledWith(["input size"]);
      expect(complete.mock.calls.every(([config, prompt]) => config.kind === kind && prompt.model === "cli-model")).toBe(true);
      expect(JSON.parse(complete.mock.calls[2][1].text)).toMatchObject({
        conclusion: expect.stringContaining("The measured latency was 78 ms."),
        history, pdfSearchResults: [{ page: 2, excerpt: "The input size was 2,000 tokens." }]
      });
      expect(getApiKey).not.toHaveBeenCalled();
    } finally {
      complete.mockRestore();
    }
  });

  it("applies the evidence budget on reread, falling back to a smaller match below the target", async () => {
    const fs = new InMemoryVaultFileSystem();
    const hash = await createPdfHash("context budget pdf");
    const add = (text: string, page: number) => persistedRawAnnotation(fs, hash, text, page, "2026-08-11T14:00:00.000Z");
    const current = await add("Beam search routing", 1);
    const large = await add("Beam search routing " + "extra ".repeat(1200), 2);
    const weak = await add("Beam pruning", 3);
    const unrelated = await add("Optimizer choice", 4);
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const provider = new CapturingProvider("analysis");
    const settings = {
      ...DEFAULT_SETTINGS,
      contextBudget: { minimumTokens: 300, maximumTokens: 1000 }
    };
    const orchestrator = new AgentOrchestrator({ fs, settings, secrets: new StaticSecretStore(null), ownerId: "test", provider });
    const ids = () => provider.requests.at(-1)!.payload.samePdfAnnotations.map((annotation) => annotation.annotationId);

    await queue.enqueue(current, "2026-08-11T15:00:00.000Z");
    expect(await orchestrator.processQueued()).toMatchObject([{ status: "completed" }]);
    expect(ids()).toEqual([]);

    await queue.enqueue(current, "2026-08-11T16:00:00.000Z");
    expect(await orchestrator.processQueued()).toMatchObject([{ status: "completed" }]);
    const directory = analysisArtifactDirectory("PDF Notes", hash, current.annotationId);
    const manifest = JSON.parse(await fs.readText(joinVaultPath(directory, "context-manifest.json")));
    expect(manifest.rejected).toEqual(expect.arrayContaining([
      expect.objectContaining({ annotationId: large.annotationId, reason: "超出相关标注上下文预算" }),
      expect.objectContaining({ annotationId: unrelated.annotationId, relevance: 0 })
    ]));
    expect(ids()).toEqual([weak.annotationId]);
    expect(manifest.selected.map((item: { annotationId: string }) => item.annotationId)).toEqual([current.annotationId, weak.annotationId]);
  });

  it("sends only current evidence initially, ranks reread evidence by text, and bounds searches at the HTTP boundary", async () => {
    const fs = new InMemoryVaultFileSystem();
    const hash = await createPdfHash("same pdf bytes");
    const add = (text: string, page: number) => persistedRawAnnotation(fs, hash, text, page, "2026-08-11T14:00:00.000Z");
    const current = await add("HybridLink architecture", 1);
    const near = await add("unrelated training flows", 1);
    const far = await add("HybridLink architecture diagram", 12);
    const termOnly = await add("HybridLink explanation", 2);
    const distant = await add("HybridLink recurrence", 35);
    const overflow = await add("HybridLink notes", 45);
    const interpretation = await add("Raw statement about layer counts", 30);
    const extra = await add("Jacobian invariance", 25);
    const extra2 = await add("Jacobian bound", 26);
    const extra3 = await add("Jacobian derivation", 27);
    const unrelated = await add("schedules and optimizer settings", 200);
    const crossPdf = await persistedRawAnnotation(fs, await createPdfHash("other pdf bytes"), "RoutingSignature cross-PDF", 1, "2026-08-11T14:00:00.000Z");
    const analysisDir = (annotation: AnnotationMetadata) => analysisArtifactDirectory("PDF Notes", annotation.source.pdfHash, annotation.annotationId);
    await fs.mkdir(analysisDir(interpretation));
    await fs.writeText(joinVaultPath(analysisDir(interpretation), "analysis.md"), "RoutingSignature is an earlier interpretation of the layers.");
    await fs.writeText("Agent Profile.md", "# Profile\n\nUse concise explanations.\n");

    const queue = new AnalysisQueue(fs, "PDF Notes");
    await queue.enqueue(current, "2026-08-11T15:00:00.000Z");
    const settings = { ...DEFAULT_SETTINGS, provider: { ...DEFAULT_SETTINGS.provider, endpoint: "https://provider.invalid", maxRetries: 0 } };
    const answer = (markdown: string) => Response.json({ choices: [{ message: { content: markdown } }] });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(answer("Prior self conclusion mentions RoutingSignature"))
      .mockResolvedValueOnce(answer("SEARCH: RoutingSignature"))
      .mockResolvedValueOnce(answer("SEARCH: RoutingSignature Jacobian"))
      .mockResolvedValueOnce(answer("The available originals leave the derivation uncertain."));
    const apiKey = "sk-SECRET-123456789";
    const orchestrator = new AgentOrchestrator({
      fs, settings, secrets: new StaticSecretStore(apiKey), ownerId: "test-worker",
      provider: new ProviderClient({ config: createProviderConfig(settings), apiKey, fetchImpl })
    });
    const body = (call: number) => JSON.parse(String(fetchImpl.mock.calls[call][1]?.body));
    const payload = (call: number) => JSON.parse(body(call).messages.at(-1).content) as AnalysisProviderRequest["payload"];
    const ids = (call: number) => payload(call).samePdfAnnotations.map((item) => item.annotationId);

    expect(await orchestrator.processQueued()).toMatchObject([{ status: "completed" }]);
    expect(payload(0).currentAnnotation.annotationId).toBe(current.annotationId);
    expect(payload(0).profileNote.markdown).toContain("concise");
    expect(ids(0)).toEqual([]);
    expect(body(0).messages[0].content).not.toContain("SEARCH:");

    await queue.enqueue(current, "2026-08-11T16:00:00.000Z");
    expect(await orchestrator.processQueued()).toMatchObject([{ status: "completed" }]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(ids(1)).toEqual([far.annotationId, termOnly.annotationId, distant.annotationId]);
    expect(ids(2)).toEqual([...ids(1), interpretation.annotationId]);
    expect(ids(3)).toEqual([...ids(2), extra.annotationId, extra2.annotationId]);
    expect(payload(3).samePdfAnnotations[3]).toMatchObject({
      rawMarkdown: expect.stringContaining("Raw statement about layer counts"),
      historicalInterpretation: { label: "\u5386\u53f2\u89e3\u8bfb", excerpt: expect.stringContaining("RoutingSignature") }
    });
    expect(body(3).messages[0].content).toContain("Historical interpretations");
    expect(body(3).messages[0].content).not.toContain("SEARCH:");
    for (const [, request] of fetchImpl.mock.calls) {
      expect(String(request?.body)).not.toContain(crossPdf.annotationId);
      expect(String(request?.body)).not.toContain("Prior self conclusion");
    }

    const directory = analysisDir(current);
    const manifest = JSON.parse(await fs.readText(joinVaultPath(directory, "context-manifest.json")));
    expect(manifest.rejected).toEqual(expect.arrayContaining([
      expect.objectContaining({ annotationId: near.annotationId, relevance: 0 }),
      expect.objectContaining({ annotationId: unrelated.annotationId, relevance: 0 }),
      expect.objectContaining({ annotationId: overflow.annotationId, stage: "initial" }),
      expect.objectContaining({ annotationId: extra3.annotationId, stage: "supplemental" })
    ]));
    expect(JSON.stringify(manifest)).not.toContain(crossPdf.annotationId);
    const references = await fs.readText(joinVaultPath(directory, "references.md"));
    expect(references).toContain(far.artifact.rawMarkdown);
    expect(references).toContain("Raw statement about layer counts");
    expect(references).toContain("RoutingSignature is an earlier interpretation");
    const explanation = await fs.readText(joinVaultPath(directory, "analysis.md"));
    expect(explanation).toContain("derivation uncertain");
    expect(explanation).toContain(interpretation.artifact.rawMarkdown);
    const [archive] = await fs.list(joinVaultPath(directory, "history"));
    expect(await fs.readText(joinVaultPath(archive, "analysis.md"))).toContain("Prior self conclusion");
    expect(await fs.readText(joinVaultPath(archive, "references.md"))).not.toContain(far.annotationId);
    expect([...fs.snapshot().values()].filter((value): value is string => typeof value === "string").join("\n")).not.toContain(apiKey);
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
    const matching = await persistedRawAnnotation(fs, pdfHash, "HybridLink vision label", 12, "2026-08-11T14:01:00.000Z");
    await persistedRawAnnotation(fs, pdfHash, "unrelated training", 1, "2026-08-11T14:02:00.000Z");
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
      expect(request.payload.samePdfAnnotations.map((item) => item.annotationId)).toEqual(hour === "15" ? [] : [matching.annotationId]);
      expect(request.payload.samePdfAnnotations.every((item) => !("capturePng" in item))).toBe(true);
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

  async analyze(request: AnalysisProviderRequest): Promise<{ readonly markdown: string; readonly imagePng: Uint8Array }> {
    if (request.capturePng) await request.prepareContext?.("The current architecture shows a HybridLink.");
    this.requests.push(request);
    return { markdown: this.markdown, imagePng: new Uint8Array([137, 80, 78, 71]) };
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
  const selectedText = suffix;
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
