import { describe, expect, it, vi } from "vitest";
import { AgentOrchestrator } from "../../src/analysis/agent-orchestrator";
import { askAboutAnnotation } from "../../src/analysis/annotation-chat";
import { ContextSelector } from "../../src/analysis/context-selector";
import * as harness from "../../src/analysis/provider/harness-client";
import { createPdfHash } from "../../src/domain/annotation";
import { AnalysisQueue } from "../../src/queue/analysis-queue";
import { DEFAULT_SETTINGS } from "../../src/settings/plugin-settings";
import { AnnotationStore } from "../../src/storage/annotation-store";
import { ReadingTrail } from "../../src/storage/reading-trail";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

const path = ".obsidian/plugins/copilot/reading-trail.json";
const secrets = { getProviderApiKey: async () => null, setProviderApiKey: async () => {}, deleteProviderApiKey: async () => {} };
const settings = { ...DEFAULT_SETTINGS, analysisMode: "harness" as const };

async function annotation(fs: InMemoryVaultFileSystem) {
  return new AnnotationStore(fs, settings.annotationsRoot).commitRawAnnotation({
    annotationMarkdown: "The cooperative scheduler dispatches background tasks.",
    annotationCreatedAt: "2026-11-01T10:00:00.000Z",
    capturePng: new Uint8Array(),
    source: {
      pdfHash: await createPdfHash("current document"), pdfPath: "B.pdf", page: 1, type: "text",
      selectedText: "The cooperative scheduler dispatches background tasks.",
      rects: [{ left: 0.1, top: 0.1, width: 0.1, height: 0.1 }]
    }
  });
}

describe("vault reading trail", () => {
  it("coalesces a visit without overwriting the annotation and permanently trims older interactions", async () => {
    const fs = new InMemoryVaultFileSystem();
    let limit = 20;
    const onError = vi.fn();
    const trail = new ReadingTrail(fs, path, () => limit, onError);
    const record = await annotation(fs);
    const a = {};
    const b = {};
    trail.read(a, "A.md", { paragraph: 2, excerpt: "First visible passage" });
    await trail.mark(record.annotationId, { ...record.source, pdfPath: "A.md", textAnchor: { start: 44, quote: "Saved quote" } });
    trail.read(a, "A.md", { paragraph: 8, excerpt: "Later visible passage" });
    trail.read(b, "B.pdf", { page: 3 });
    expect(await trail.snapshot()).toMatchObject([
      { kind: "visit", source: { document: "A.md", paragraph: 8 }, excerpt: "Later visible passage" },
      { kind: "annotation", source: { document: "A.md", textOffset: 44 } },
      { kind: "visit", source: { document: "B.pdf", page: 3 } }
    ]);
    limit = 1;
    await trail.trim();
    const question = await trail.question({ document: "B.pdf", page: 3 }, "What did I just read?");
    expect(question.prior).toMatchObject([{ kind: "visit", source: { document: "B.pdf" } }]);
    limit = 20;
    const reloaded = new ReadingTrail(fs, path, () => limit, onError);
    expect(await reloaded.snapshot()).toMatchObject([{ id: question.id, kind: "question" }]);
    expect(await new ReadingTrail(new InMemoryVaultFileSystem(), path, () => limit, onError).snapshot()).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("uses a prior document by explicit reference, obeys the chat toggle and retains unanswered questions", async () => {
    const fs = new InMemoryVaultFileSystem();
    const trail = new ReadingTrail(fs, path, () => 20, (error) => { throw error; });
    const record = await annotation(fs);
    trail.read({}, "A.pdf", { page: 7, excerpt: "Work stealing is used." });
    trail.read({}, "B.pdf", { page: 1, excerpt: "This is the current document." });
    const complete = vi.spyOn(harness, "callHarness")
      .mockResolvedValueOnce("A.pdf, page 7 describes work stealing.")
      .mockRejectedValueOnce(new Error("Offline"));
    const ask = (question: string, use: boolean, signal = new AbortController().signal) => askAboutAnnotation(fs, {
      ...settings, provider: { ...settings.provider, maxRetries: 0 }
    }, secrets, {
      annotationId: record.annotationId, pdfHash: record.source.pdfHash, pageText: record.source.selectedText!,
      question, history: [], trail: { store: trail, use, source: { document: "B.pdf", page: 1 } }
    }, signal);
    try {
      await expect(ask("Explain what I just read", true)).resolves.toContain("A.pdf");
      const prompt = complete.mock.calls[0][1];
      expect(JSON.parse(prompt.text).readingTrail).toEqual([
        { kind: "visit", source: { document: "A.pdf", page: 7 }, excerpt: "Work stealing is used." }
      ]);
      expect(prompt.system).toContain("cite its document path");
      await expect(ask("上一份文档讲了什么？", false)).rejects.toThrow("Offline");
      expect(JSON.parse(complete.mock.calls[1][1].text)).not.toHaveProperty("readingTrail");
      const cancelled = new AbortController();
      complete.mockImplementationOnce(async () => {
        cancelled.abort();
        return "Discard this answer";
      });
      await expect(ask("Cancel this question", true, cancelled.signal)).rejects.toMatchObject({ name: "AbortError" });
      const questions = (await trail.snapshot()).filter(({ kind }) => kind === "question");
      expect(questions).toMatchObject([
        { question: "Explain what I just read", excerpt: "A.pdf, page 7 describes work stealing.",
          sources: [{ document: "B.pdf", page: 1 }, { document: "A.pdf", page: 7 }] },
        { question: "上一份文档讲了什么？" },
        { question: "Cancel this question" }
      ]);
      expect(questions.slice(1).every((event) => !event.excerpt && !("sources" in event))).toBe(true);
    } finally {
      complete.mockRestore();
    }
  });

  it("budgets relevant passages and links a successful reread to its saved analysis run", async () => {
    const fs = new InMemoryVaultFileSystem();
    const trail = new ReadingTrail(fs, path, () => 20, (error) => { throw error; });
    const record = await annotation(fs);
    trail.read({}, "A.html", { paragraph: 5, excerpt: "A cooperative scheduler yields execution." });
    trail.read({}, "C.txt", { paragraph: 9, excerpt: "Rain forecasts for tomorrow." });
    const queue = new AnalysisQueue(fs, settings.annotationsRoot);
    const selector = new ContextSelector(fs, settings.annotationsRoot);
    const input = { annotationId: record.annotationId, pdfHash: record.source.pdfHash, readingTrail: await trail.snapshot() };
    const unrelated = await selector.select({ ...input, question: "How does photosynthesis work?" });
    expect(unrelated.payload.readingTrail).toEqual([]);
    const bounded = await selector.select({ ...input, question: "What about the cooperative scheduler?",
      contextBudget: { minimumTokens: 0, maximumTokens: 20 } });
    expect(bounded.payload.readingTrail).toEqual([]);

    const analyze = vi.fn().mockResolvedValue({ markdown: "A.html, paragraph 5 explains yielding.", imagePng: new Uint8Array() });
    const orchestrator = (useReadingTrail: boolean, trailStart?: Awaited<ReturnType<ReadingTrail["reread"]>>) =>
      new AgentOrchestrator({ fs, settings: { ...settings, useReadingTrail }, secrets, ownerId: "test",
        provider: { analyze }, readingTrail: trail, trailStart });
    await queue.enqueue(record, "2026-11-01T11:00:00.000Z");
    await orchestrator(true).processQueued();
    expect(analyze.mock.calls[0][0].payload.readingTrail).toBeUndefined();
    const request = await trail.reread(record.annotationId, record.source);
    await queue.enqueue(record, "2026-11-01T12:00:00.000Z", request.id);
    const [result] = await orchestrator(true, request).processQueued();
    expect(result.status).toBe("completed");
    expect(analyze.mock.calls[1][0].payload.readingTrail).toMatchObject([
      { source: { document: "A.html", paragraph: 5 } }
    ]);
    expect(await fs.readText(result.artifacts!.references!)).toContain("[[A.html|第 5 段 · A.html]]");
    expect((await trail.snapshot()).at(-1)).toMatchObject({ kind: "reread", analysisRunId: result.analysisRunId });
    const disabled = await trail.reread(record.annotationId, record.source);
    await queue.enqueue(record, "2026-11-01T13:00:00.000Z", disabled.id);
    await orchestrator(false, disabled).processQueued();
    expect(analyze.mock.calls[2][0].payload.readingTrail).toBeUndefined();
    expect((await trail.snapshot()).at(-1)).toMatchObject({ id: disabled.id, kind: "reread", analysisRunId: expect.any(String) });
  });
});
