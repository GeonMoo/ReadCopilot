import { describe, expect, it, vi } from "vitest";
import { createPdfHash, DEFAULT_TEXT_MARK, type AnnotationMetadata } from "../../src/domain/annotation";
import type { ViewportTransform } from "../../src/domain/coordinates";
import type { AnalysisRunOutcome } from "../../src/analysis/agent-orchestrator";
import { AnalysisArtifactWriter } from "../../src/analysis/analysis-writer";
import { askAboutAnnotation } from "../../src/analysis/annotation-chat";
import { AnalysisQueue } from "../../src/queue/analysis-queue";
import { AnnotationStore } from "../../src/storage/annotation-store";
import { PositionIndex } from "../../src/storage/position-index";
import { RecoveryStore } from "../../src/storage/recovery-store";
import { analysisArtifactDirectory, joinVaultPath } from "../../src/storage/vault-paths";
import { DEFAULT_SETTINGS } from "../../src/settings/plugin-settings";
import type { PdfCaptureSelection, PdfDocumentSource, PdfPageDescriptor, PdfSurfaceAdapter } from "../../src/integration/pdf/pdf-surface-adapter";
import type { EmbeddedPdfAnnotation } from "../../src/integration/pdf/embedded-pdf-annotations";
import { PdfWorkbenchController, applyStrictFreshnessDepth, type PdfWorkbenchState } from "../../src/views/pdf-workbench-controller";
import { currentPdfNotesOrder } from "../../src/views/notes-view";
import { matchingAnnotations } from "../../src/views/annotation-search";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

describe("PDF workbench controller", () => {
  it("finds marked text, conclusion headings, and supporting evidence across pages", () => {
    const base = viewModel("heading", "2026-08-11T11:00:00.000Z");
    const annotations = [
      { ...base, selectedText: "Original\n passage", analysisMarkdown: "## 结论\n\n**实验范围**覆盖 `HybridAgent`。\n\n## 证据与解读\n只在证据中出现" },
      { ...base, annotationId: "bold", page: 2, type: "region" as const, analysisMarkdown: "**结论**：第二页结果\n\n**证据**：bridge these two directions" },
      { ...base, annotationId: "plain", page: 2, analysisMarkdown: "Conclusion: additional finding" },
      { ...base, annotationId: "pending", selectedText: "Another passage" },
      { ...base, annotationId: "legacy", analysisMarkdown: "Legacy result **C++ (v2)**" },
    ];
    const matches = (query: string) => matchingAnnotations(annotations, query).map(({ annotationId }) => annotationId);
    expect(matches("结论")).toEqual(["heading", "bold"]);
    expect(matches("Conclusion")).toEqual(["plain"]);
    expect(matches(" original  PASSAGE ")).toEqual(["heading"]);
    expect(matches("实验范围覆盖 hybridagent")).toEqual(["heading"]);
    expect(matches("第二页结果")).toEqual(["bold"]);
    expect(matches("additional finding")).toEqual(["plain"]);
    expect(matches("Another")).toEqual(["pending"]);
    expect(matches("证据与解读")).toEqual(["heading"]);
    expect(matches("只在证据中出现")).toEqual(["heading"]);
    expect(matches("direction")).toEqual(["bold"]);
    expect(matches("c++   (v2)")).toEqual(["legacy"]);
    expect(matches(" ")).toEqual(["heading", "bold", "plain", "pending", "legacy"]);
  });

  it("combines search with annotation type or effective color, including legacy marks", () => {
    const legacy = viewModel("legacy", "2026-08-11T11:00:00.000Z");
    const annotations = [
      { ...legacy, selectedText: "Shared passage" },
      { ...legacy, annotationId: "highlight", selectedText: "Shared passage", textMark: { style: "highlight" as const, color: "#258563" }, colorOverride: "#123456" },
      { ...legacy, annotationId: "capture", type: "region" as const, page: 2, colorOverride: "#123456", analysisMarkdown: "Conclusion: image finding" },
      { ...legacy, annotationId: "uncolored", type: "region" as const }
    ];
    const matches = (filter: string, query = "") => matchingAnnotations(annotations, query, filter).map(({ annotationId }) => annotationId);
    expect(matches("underline")).toEqual(["legacy"]);
    expect(matches("highlight", "shared")).toEqual(["highlight"]);
    expect(matches("capture")).toEqual(["capture", "uncolored"]);
    expect(matches(DEFAULT_TEXT_MARK.color)).toEqual(["legacy", "uncolored"]);
    expect(matches("#123456")).toEqual(["highlight", "capture"]);
    expect(matches("#123456", "image finding")).toEqual(["capture"]);
    expect(matches("#258563")).toEqual([]);
    expect(matches("capture", "shared")).toEqual([]);
  });

  it("persists a normalized capture, queues analysis, and reports capture/queued/analyzing before provider work", async () => {
    const fs = new InMemoryVaultFileSystem();
    const surface = new FakePdfSurface(await createPdfHash("pdf bytes"));
    const statuses: PdfWorkbenchState["status"][] = [];
    const textMark = { style: "highlight", color: "#417bd2" } as const;
    const controller = new PdfWorkbenchController({
      fs,
      settings: DEFAULT_SETTINGS,
      surface,
      now: sequenceNow("2026-08-11T10:00:00.000Z", "2026-08-11T10:00:01.000Z", "2026-08-11T10:00:02.000Z"),
      onStateChange: (state) => statuses.push(state.status),
      processQueued: async () => {
        expect(statuses.at(-1)).toBe("analyzing");
        expect(controller.getState().annotations).toMatchObject([
          { selectedText: "important passage", textMark, status: "QUEUED" }
        ]);
        return completeQueued(fs, "analysis one", "2026-08-11T10:00:03.000Z");
      }
    });

    const record = await controller.capture({
      type: "text",
      page: 1,
      selectedText: "important passage",
      rects: [{ left: 61.2, top: 79.2, width: 122.4, height: 39.6 }]
    }, textMark);

    expect(statuses).toEqual(expect.arrayContaining(["capturing", "queued", "analyzing"]));
    expect(record.source.rects[0]).toEqual({ left: 0.1, top: 0.1, width: 0.2, height: 0.05 });
    expect(await fs.readText(record.artifact.rawMarkdown)).toContain("- PDF: [[paper.pdf]]\n");
    expect(JSON.parse(await fs.readText(record.artifact.metadata)).textMark).toEqual(textMark);
    expect((await new AnalysisQueue(fs, "PDF Notes").load(record.annotationId))?.status).toBe("COMPLETED");
    expect(controller.getState().annotations[0]).toMatchObject({
      annotationId: record.annotationId,
      textMark,
      status: "COMPLETED",
      analysisMarkdown: "analysis one",
      freshnessDepth: 1
    });
  });

  it("includes a capture already saving in the sync snapshot while analysis is still pending", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("pdf bytes");
    let finishAnalysis!: () => void;
    const analysis = new Promise<void>((resolve) => { finishAnalysis = resolve; });
    const controller = new PdfWorkbenchController({
      fs, settings: DEFAULT_SETTINGS, surface: new FakePdfSurface(pdfHash),
      processQueued: async () => { await analysis; return []; }
    });
    await controller.setCurrentPdf(pdfHash);

    const capture = controller.capture({ type: "text", page: 1, selectedText: "Last highlight",
      rects: [{ left: 61.2, top: 79.2, width: 122.4, height: 39.6 }] });
    try {
      const sync = controller.withAnnotationEdits(pdfHash, async () => (await controller.refresh()).annotations);
      expect(await sync).toMatchObject([{ selectedText: "Last highlight" }]);
    } finally {
      finishAnalysis();
      await capture;
    }
  });

  it("imports embedded marks once and resumes only unfinished conclusions after reopening", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("annotated PDF");
    const surface = new FakePdfSurface(pdfHash);
    const normalize = vi.spyOn(surface, "normalizeSelection");
    const mark = (id: string, style: "underline" | "highlight"): EmbeddedPdfAnnotation => ({
      id,
      mark: { style, color: "#ff0000" },
      selection: { type: "text", page: 1, selectedText: id, rects: [{ left: 10, top: 20, width: 30, height: 40 }] }
    });
    const marks = [mark("first", "underline"), mark("second", "highlight")];
    const requests: string[] = [];
    const processQueued = async (annotationId?: string) => {
      if (!annotationId) throw new Error("expected a single annotation");
      requests.push(annotationId);
      return requests.length === 1 ? [] : completeQueued(fs, "imported conclusion", "2026-08-11T11:00:00.000Z", annotationId);
    };
    const open = async () => {
      const controller = new PdfWorkbenchController({ fs, settings: DEFAULT_SETTINGS, surface, processQueued });
      await controller.setCurrentPdf(pdfHash);
      await controller.importEmbeddedAnnotations(pdfHash, marks, new AbortController().signal);
      return controller;
    };

    const first = await open();
    const [firstId, secondId] = requests;
    expect(first.getState().annotations).toEqual(expect.arrayContaining([
      expect.objectContaining({ annotationId: firstId, textMark: marks[0].mark, status: "QUEUED" }),
      expect.objectContaining({ annotationId: secondId, textMark: marks[1].mark, status: "COMPLETED" })
    ]));
    const reopened = await open();
    expect(requests).toEqual([firstId, secondId, firstId]);
    expect(reopened.getState().annotations.every(({status}) => status === "COMPLETED")).toBe(true);
    await reopened.deleteAnnotation(firstId);
    expect((await open()).getState().annotations.map(({annotationId}) => annotationId)).toEqual([secondId]);
    expect(normalize).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(3);
  });

  it("regenerates conclusions once per current document annotation and preserves the previous version", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("document to regenerate");
    const first = await persistedRawAnnotation(fs, pdfHash, "first", 1, "2026-08-11T09:00:00.000Z");
    const second = await persistedRawAnnotation(fs, pdfHash, "second", 2, "2026-08-11T09:01:00.000Z");
    const other = await persistedRawAnnotation(fs, await createPdfHash("other document"), "other", 1, "2026-08-11T09:02:00.000Z");
    const queue = new AnalysisQueue(fs, "PDF Notes");
    await queue.enqueue(first, "2026-08-11T09:04:00.000Z");
    await completeQueued(fs, "previous conclusion", "2026-08-11T09:05:00.000Z", first.annotationId);
    const processQueued = vi.fn((id?: string) => completeQueued(fs, "new conclusion", "2026-08-11T11:00:00.000Z", id));
    const controller = new PdfWorkbenchController({
      fs, settings: DEFAULT_SETTINGS, surface: new FakePdfSurface(pdfHash), processQueued,
      now: sequenceNow("2026-08-11T10:00:00.000Z", "2026-08-11T10:01:00.000Z")
    });
    await controller.setCurrentPdf(pdfHash);

    const regenerating = controller.reanalyzeAll();
    expect(controller.getState().regeneratingAll).toBe(true);
    await controller.reanalyzeAll();
    await regenerating;

    expect(processQueued.mock.calls.map(([id]) => id)).toEqual([first.annotationId, second.annotationId]);
    expect(await queue.load(other.annotationId)).toBeNull();
    expect(controller.getState().regeneratingAll).toBe(false);
    expect(controller.getState().annotations.map(({ analysisMarkdown }) => analysisMarkdown)).toEqual(["new conclusion", "new conclusion"]);
    const [, previous] = await controller.analysisVersions(first.annotationId);
    expect(await fs.readText(joinVaultPath(previous, "analysis.md"))).toBe("previous conclusion");
  });

  it("keeps current-PDF notes in annotation-created order while re-analysis targets the selected annotation and refreshes analysis time", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("same pdf");
    const surface = new FakePdfSurface(pdfHash);
    const requests: (string | undefined)[] = [];
    let completion = 0;
    const controller = new PdfWorkbenchController({
      fs,
      settings: DEFAULT_SETTINGS,
      surface,
      now: sequenceNow(
        "2026-08-11T09:00:00.000Z",
        "2026-08-11T09:00:01.000Z",
        "2026-08-11T09:10:00.000Z",
        "2026-08-11T09:10:01.000Z",
        "2026-08-11T09:20:00.000Z"
      ),
      processQueued: async (annotationId) => {
        requests.push(annotationId);
        completion += 1;
        return completeQueued(fs, `analysis ${completion}`, `2026-08-11T10:0${completion}:00.000Z`);
      }
    });

    const first = await controller.capture({ type: "text", page: 1, selectedText: "first", rects: [{ left: 10, top: 10, width: 20, height: 20 }] });
    const second = await controller.capture({ type: "region", page: 2, rect: { left: 20, top: 20, width: 30, height: 40 }, imagePng: new Uint8Array([1, 2, 3]) });
    expect(await fs.readText(second.artifact.rawMarkdown)).toContain("- PDF: [[paper.pdf]]\n");
    const before = currentPdfNotesOrder(controller.getState().annotations);

    await controller.reanalyze(first.annotationId);

    expect(requests).toEqual([undefined, undefined, first.annotationId]);
    expect(currentPdfNotesOrder(controller.getState().annotations)).toEqual(before);
    expect(before).toEqual([first.annotationId, second.annotationId]);
    expect(controller.getState().annotations.map((item) => item.annotationCreatedAt)).toEqual([
      first.annotationCreatedAt,
      second.annotationCreatedAt
    ]);
    expect(controller.getState().annotations.find((item) => item.annotationId === first.annotationId)?.analysisMarkdown).toBe("analysis 3");
    expect(matchingAnnotations(controller.getState().annotations, "analysis 1")).toEqual([]);
  });

  it("derives strict monotonic freshness depth only from analysisCreatedAt", () => {
    const annotations = applyStrictFreshnessDepth([
      viewModel("a", "2026-08-11T11:00:00.000Z"),
      viewModel("b", "2026-08-11T11:05:00.000Z"),
      viewModel("c", "2026-08-11T11:10:00.000Z")
    ]);

    expect(annotations.map((item) => item.freshnessDepth)).toEqual([1 / 3, 2 / 3, 1]);
    expect(annotations[0].annotationCreatedAt).toBe("2026-08-11T08:00:00.000Z");
  });

  it("reloads edits to the conclusion Markdown without changing its analysis run", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("editable conclusion");
    const annotation = await persistedRawAnnotation(fs, pdfHash, "editable", 1, "2026-08-11T08:00:00.000Z");
    const { annotationId } = annotation;
    const queue = new AnalysisQueue(fs, DEFAULT_SETTINGS.annotationsRoot);
    await queue.enqueue(annotation, "2026-08-11T09:00:00.000Z");
    await completeQueued(fs, "original", "2026-08-11T10:00:00.000Z");
    const originalRun = await queue.load(annotationId);
    const options = { fs, settings: DEFAULT_SETTINGS, surface: new FakePdfSurface(pdfHash) };
    const controller = new PdfWorkbenchController(options);
    await controller.setCurrentPdf(pdfHash);

    const edited = "## 结论\n\n**补充说明**\n";
    const [directory] = await controller.analysisVersions(annotationId);
    await fs.writeText(joinVaultPath(directory, "analysis.md"), edited);
    await controller.refresh();

    expect(controller.getState().annotations[0].analysisMarkdown).toBe(edited);
    const reopened = await new PdfWorkbenchController(options).setCurrentPdf(pdfHash);
    expect(reopened.annotations[0].analysisMarkdown).toBe(edited);
    expect(await queue.load(annotationId)).toEqual(originalRun);
  });

  it("appends to one appendix before, during, and after conclusion generation", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("appendix");
    const options = { fs, settings: DEFAULT_SETTINGS, surface: new FakePdfSurface(pdfHash) };
    const controller = new PdfWorkbenchController(options);
    const annotation = await persistedRawAnnotation(fs, pdfHash, "current", 1, "2026-08-11T08:00:00.000Z");
    const other = await persistedRawAnnotation(fs, pdfHash, "other", 2, "2026-08-11T08:10:00.000Z");
    const { annotationId } = annotation;
    const queue = new AnalysisQueue(fs, options.settings.annotationsRoot);
    const folder = analysisArtifactDirectory(options.settings.annotationsRoot, pdfHash, annotationId);
    const appendixLink = "## appendix\n\n[Open appendix](./appendix.md)\n";
    await controller.setCurrentPdf(pdfHash);
    await expect(controller.appendToConclusion(annotationId, "  ")).rejects.toThrow("cannot be empty");
    await Promise.all([
      controller.appendToConclusion(annotationId, "Reader idea"),
      controller.appendToConclusion(annotationId, "## A heading inside the idea\n\nA detail")
    ]);
    expect(controller.getState().annotations[0].analysisMarkdown).toBe(appendixLink);
    expect(await fs.readText(joinVaultPath(folder, "appendix.md"))).toMatch(/^## appendix\n\n> Reader idea/);

    await queue.enqueue(annotation, "2026-08-11T09:00:00.000Z");
    await completeQueued(fs, "Initial conclusion", "2026-08-11T09:31:00.000Z");
    await queue.enqueue(annotation, "2026-08-11T10:00:00.000Z");
    const turn = "**Question:** Why?\n\n**Answer**\n\nBecause of the result.";
    const history = turn + "\n\n---\n\n**Question:** What else?\n\n**Answer**\n\nThe baseline.";
    await controller.appendToConclusion(annotationId, turn, "chat-id");
    await controller.appendToConclusion(annotationId, "A later reader idea");
    await Promise.all([
      controller.appendToConclusion(annotationId, history, "chat-id"),
      completeQueued(fs, "Regenerated conclusion", "2026-08-11T10:01:00.000Z")
    ]);
    await controller.appendToConclusion(annotationId, history, "chat-id");
    const reopened = await new PdfWorkbenchController(options).setCurrentPdf(pdfHash);
    const appendix = "## appendix\n\n> Reader idea\n\n> ## A heading inside the idea\n>\n> A detail\n\n"
      + "<!-- pdf-agent-chat:chat-id -->\n> **Question:** Why?\n>\n> **Answer**\n>\n> Because of the result.\n"
      + ">\n> ---\n>\n> **Question:** What else?\n>\n> **Answer**\n>\n> The baseline.\n"
      + "<!-- /pdf-agent-chat:chat-id -->\n\n> A later reader idea\n";
    expect(reopened.annotations.find((item) => item.annotationId === annotationId)?.analysisMarkdown).toBe("Regenerated conclusion\n\n" + appendixLink);
    expect(await fs.readText(joinVaultPath(folder, "appendix.md"))).toBe(appendix);
    expect(matchingAnnotations(reopened.annotations, "A later reader idea").map(({ annotationId }) => annotationId)).toEqual([annotationId]);
    expect(await controller.conclusionWithAppendix(annotationId, pdfHash)).toBe("Regenerated conclusion\n\n" + appendix);
    expect(reopened.annotations.find((item) => item.annotationId === other.annotationId)?.analysisMarkdown).toBeUndefined();
    expect((await queue.load(annotationId))?.status).toBe("COMPLETED");

    const single = new PdfWorkbenchController({
      ...options,
      processQueued: (id) => completeQueued(fs, "New single conclusion", "2026-08-11T11:01:00.000Z", id),
      now: () => "2026-08-11T11:00:00.000Z"
    });
    await single.setCurrentPdf(pdfHash);
    await single.reanalyze(annotationId);
    const [current, previous] = await single.analysisVersions(annotationId);
    expect(await fs.readText(joinVaultPath(current, "analysis.md"))).toBe("New single conclusion\n\n" + appendixLink);
    expect(await fs.readText(joinVaultPath(previous, "analysis.md"))).toBe("Regenerated conclusion\n\n" + appendixLink);
    expect(await fs.readText(joinVaultPath(current, "appendix.md"))).toBe(appendix);
    expect(await fs.readText(joinVaultPath(previous, "appendix.md"))).toBe(appendix);
    await single.appendToConclusion(annotationId, "New note after regeneration");
    expect(await fs.readText(joinVaultPath(previous, "appendix.md"))).toBe(appendix);
  });

  it("keeps a legacy inline appendix recoverable if moving it to a new note is interrupted", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("legacy appendix");
    const controller = new PdfWorkbenchController({ fs, settings: DEFAULT_SETTINGS, surface: new FakePdfSurface(pdfHash) });
    const { annotationId } = await persistedRawAnnotation(fs, pdfHash, "legacy", 1, "2026-08-11T08:00:00.000Z");
    const directory = analysisArtifactDirectory(DEFAULT_SETTINGS.annotationsRoot, pdfHash, annotationId);
    const analysisPath = joinVaultPath(directory, "analysis.md");
    const appendixPath = joinVaultPath(directory, "appendix.md");
    const sources = "## Source annotations\n\n- [[source]]\n";
    const legacy = "## appendix\n\n> Reader's original idea\n";
    const original = "Legacy conclusion\n\n" + sources + "\n" + legacy;
    await fs.mkdir(directory);
    await fs.writeText(analysisPath, original);
    const process = vi.spyOn(fs, "processText").mockRejectedValueOnce(new Error("Interrupted write"));
    await expect(controller.appendToConclusion(annotationId, "A new idea")).rejects.toThrow("Interrupted write");
    process.mockRestore();
    expect(await fs.readText(analysisPath)).toBe(original);
    expect(await fs.readText(appendixPath)).toBe(legacy);
    await controller.appendToConclusion(annotationId, "A new idea");
    expect(await fs.readText(analysisPath)).toBe("Legacy conclusion\n\n## appendix\n\n[Open appendix](./appendix.md)\n\n" + sources + "\n");
    expect(await fs.readText(appendixPath)).toBe(legacy + "\n> A new idea\n");
  });

  it("moves an inline appendix when regenerating and retains the archived original", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("legacy appendix on regeneration");
    const annotation = await persistedRawAnnotation(fs, pdfHash, "legacy", 1, "2026-08-11T08:00:00.000Z");
    const queue = new AnalysisQueue(fs, DEFAULT_SETTINGS.annotationsRoot);
    await queue.enqueue(annotation, "2026-08-11T09:00:00.000Z");
    const legacy = "## appendix\n\n    an indented Markdown example\n\n> My follow-up\n";
    const original = "Old conclusion\n\n" + legacy;
    await completeQueued(fs, original, "2026-08-11T09:31:00.000Z", annotation.annotationId);
    const controller = new PdfWorkbenchController({
      fs, settings: DEFAULT_SETTINGS, surface: new FakePdfSurface(pdfHash),
      processQueued: (id) => completeQueued(fs, "New conclusion", "2026-08-11T11:01:00.000Z", id),
      now: () => "2026-08-11T11:00:00.000Z"
    });
    await controller.setCurrentPdf(pdfHash);
    await controller.reanalyze(annotation.annotationId);
    const [current, previous] = await controller.analysisVersions(annotation.annotationId);
    expect(await fs.readText(joinVaultPath(current, "analysis.md"))).toBe("New conclusion\n\n## appendix\n\n[Open appendix](./appendix.md)\n");
    expect(await fs.readText(joinVaultPath(current, "appendix.md"))).toBe(legacy);
    expect(await fs.readText(joinVaultPath(previous, "analysis.md"))).toBe(original);
  });

  it("answers follow-ups with PDF and conversation context without reading or sending the profile note", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("chat PDF");
    const settings = { ...DEFAULT_SETTINGS, provider: { ...DEFAULT_SETTINGS.provider, endpoint: "https://provider.invalid/chat" } };
    const controller = new PdfWorkbenchController({ fs, settings, surface: new FakePdfSurface(pdfHash) });
    const annotation = await persistedRawAnnotation(fs, pdfHash, "original passage", 1, "2026-08-11T08:00:00.000Z");
    const related = await persistedRawAnnotation(fs, pdfHash, "spectrometer calibration", 2, "2026-08-11T08:01:00.000Z");
    const { annotationId } = annotation;
    const queue = new AnalysisQueue(fs, settings.annotationsRoot);
    const secrets = { getProviderApiKey: async () => null, setProviderApiKey: async () => {}, deleteProviderApiKey: async () => {} };
    await fs.writeText(settings.profileNotePath, "Explain the method.");
    await queue.enqueue(annotation, "2026-08-11T09:00:00.000Z");
    await completeQueued(fs, "Latest conclusion", "2026-08-11T09:31:00.000Z");
    await controller.appendToConclusion(annotationId, "Reader's idea");
    const readText = vi.spyOn(fs, "readText");
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ markdown: "Follow-up answer" }));
    try {
      const history = [{ question: "What was measured?", answer: "Signal intensity." }];
      const pageText = "The signal was sampled between trials.";
      const question = "  How does spectrometer calibration affect it?  ";
      const signal = new AbortController().signal;
      await expect(askAboutAnnotation(fs, settings, secrets, { annotationId, pdfHash, pageText, question, history }, signal))
        .resolves.toBe("Follow-up answer");
      expect(request).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(request.mock.calls[0][1]?.body));
      const payload = JSON.parse(body.messages.at(-1).content);
      expect(payload).not.toHaveProperty("profileNote");
      expect(readText).not.toHaveBeenCalledWith(settings.profileNotePath);
      expect(payload).toMatchObject({
        currentAnnotation: { annotationId, rawMarkdown: expect.stringContaining("original passage") },
        samePdfAnnotations: [expect.objectContaining({ annotationId: related.annotationId })],
        conclusion: "Latest conclusion\n\n## appendix\n\n> Reader's idea\n",
        pageText, history, question: question.trim()
      });
      expect((await queue.load(annotationId))?.status).toBe("COMPLETED");
      expect((await new PdfWorkbenchController({ fs, settings, surface: new FakePdfSurface(pdfHash) }).setCurrentPdf(pdfHash)).annotations[0].analysisMarkdown)
        .not.toContain("Follow-up answer");
    } finally {
      readText.mockRestore();
      request.mockRestore();
    }
  });

  it("persists color edits while preserving capture geometry, legacy anchors, and completed analysis", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("recolor annotations");
    const surface = new FakePdfSurface(pdfHash);
    const legacy = await persistedRawAnnotation(fs, pdfHash, "legacy", 1, "2026-08-11T08:00:00.000Z");
    const settings = DEFAULT_SETTINGS;
    const controller = new PdfWorkbenchController({
      fs, settings, surface, processQueued: async () => completeQueued(fs, "original analysis", "2026-08-11T10:00:00.000Z")
    });
    const mark = { style: "highlight", color: "#417bd2" } as const;
    const highlight = await controller.capture({
      type: "text", page: 1, selectedText: "passage", rects: [{ left: 10, top: 10, width: 20, height: 20 }]
    }, mark);
    const queue = new AnalysisQueue(fs, settings.annotationsRoot);
    const originalRun = await queue.load(highlight.annotationId);
    const originalMetadata = JSON.parse(await fs.readText(highlight.artifact.metadata));

    await controller.setAnnotationColor(highlight.annotationId, "#D64C58");
    await controller.setAnnotationColor(legacy.annotationId, "#258563");
    expect(JSON.parse(await fs.readText(highlight.artifact.metadata))).toEqual({
      ...originalMetadata, colorOverride: "#d64c58"
    });
    expect(await queue.load(highlight.annotationId)).toEqual(originalRun);
    const reopened = new PdfWorkbenchController({ fs, settings, surface });
    const { annotations } = await reopened.setCurrentPdf(pdfHash);
    expect(annotations.find(({ annotationId }) => annotationId === highlight.annotationId)).toMatchObject({
      textMark: mark, colorOverride: "#d64c58", analysisMarkdown: "original analysis"
    });
    expect(annotations.find(({ annotationId }) => annotationId === legacy.annotationId)).toMatchObject({
      textMark: undefined, colorOverride: "#258563", rects: legacy.source.rects
    });
  });

  it("opens saved versions and reconstructs legacy references from their own manifest", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("versioned PDF");
    const current = await persistedRawAnnotation(fs, pdfHash, "current", 1, "2026-08-11T08:00:00.000Z");
    const controller = new PdfWorkbenchController({ fs, settings: DEFAULT_SETTINGS, surface: new FakePdfSurface(pdfHash) });
    const queue = new AnalysisQueue(fs, DEFAULT_SETTINGS.annotationsRoot);
    await queue.enqueue(current, "2026-08-11T09:00:00.000Z");
    await completeQueued(fs, "first explanation", "2026-08-11T09:10:00.000Z");
    const [directory] = await controller.analysisVersions(current.annotationId);
    const originalReferences = await fs.readText(joinVaultPath(directory, "references.md"));
    await fs.writeText(joinVaultPath(directory, "analysis.md"), "edited first explanation");
    expect(await fs.readText(joinVaultPath(directory, "references.md"))).toBe(originalReferences);

    await queue.enqueue(current, "2026-08-11T10:00:00.000Z");
    await completeQueued(fs, "reread explanation", "2026-08-11T10:10:00.000Z");
    const [latest, first] = await controller.analysisVersions(current.annotationId);
    expect(await fs.readText(joinVaultPath(latest, "analysis.md"))).toBe("reread explanation");
    expect(await fs.readText(joinVaultPath(first, "analysis.md"))).toBe("edited first explanation");
    expect(await fs.readText(await controller.analysisReferences(current.annotationId, first))).toBe(originalReferences);

    await fs.remove(joinVaultPath(first, "references.md"));
    await fs.writeText(joinVaultPath(first, "context-manifest.json"), JSON.stringify({
      selected: [{ annotationId: current.annotationId, reason: "original manifest record", relevance: 1 }],
      rejected: [{ annotationId: "old-candidate", reason: "legacy rejection reason", relevance: 0.1 }]
    }));
    const legacy = await fs.readText(await controller.analysisReferences(current.annotationId, first));
    expect(legacy).toContain("original manifest record");
    expect(legacy).toContain("old-candidate · legacy rejection reason（当时记录的分数 0.10）");
    expect(await fs.readText(await controller.analysisReferences(current.annotationId, latest))).not.toContain("old-candidate");
  });

  it("deletes the annotation and its queued rerun without affecting other annotations or reviving it on restart", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("pdf with deleted annotation");
    const removed = await persistedRawAnnotation(fs, pdfHash, "remove", 1, "2026-08-11T08:00:00.000Z");
    const kept = await persistedRawAnnotation(fs, pdfHash, "keep", 1, "2026-08-11T08:10:00.000Z");
    const root = DEFAULT_SETTINGS.annotationsRoot;
    const queue = new AnalysisQueue(fs, root);
    await queue.enqueue(removed, "2026-08-11T09:00:00.000Z");
    await completeQueued(fs, "original analysis", "2026-08-11T09:32:00.000Z");
    await queue.enqueue(removed, "2026-08-11T10:00:00.000Z");
    const running = await queue.acquire(removed.annotationId, "test", "2026-08-11T10:01:00.000Z", "2026-08-11T10:02:00.000Z");

    const options = { fs, settings: DEFAULT_SETTINGS, surface: new FakePdfSurface(pdfHash) };
    const controller = new PdfWorkbenchController(options);
    await controller.setCurrentPdf(pdfHash);
    await controller.deleteAnnotation(removed.annotationId);

    expect(currentPdfNotesOrder(controller.getState().annotations)).toEqual([kept.annotationId]);
    expect(controller.getState().activeAnnotationId).toBe(kept.annotationId);
    expect(await fs.exists(removed.artifact.metadata)).toBe(false);
    expect(await fs.readText(`${root}/${pdfHash}/.deleted-${removed.annotationId}/analysis/analysis.md`)).toBe("original analysis");
    expect(await queue.load(removed.annotationId)).toBeNull();
    await expect(queue.complete(removed.annotationId, running.analysisRunId!, "2026-08-11T10:01:30.000Z")).rejects.toThrow("queue record not found");
    expect(await queue.requeueCurrent(removed.annotationId, running.analysisRunId!, "2026-08-11T10:01:30.000Z")).toBeNull();
    expect((await new PositionIndex(fs, root).load()).byAnnotationId[removed.annotationId]).toBeUndefined();

    await new RecoveryStore(fs, root).recover("2026-08-11T10:03:00.000Z");
    const reopened = new PdfWorkbenchController(options);
    await reopened.setCurrentPdf(pdfHash);
    expect(currentPdfNotesOrder(reopened.getState().annotations)).toEqual([kept.annotationId]);
    expect(await reopened.analysisVersions(kept.annotationId)).toEqual([]);
  });
});

class FakePdfSurface implements PdfSurfaceAdapter {
  readonly kind = "owned" as const;
  readonly nativeEnabled = false;
  readonly navigations: Array<{ readonly page: number }> = [];
  private readonly transform: ViewportTransform = {
    zoom: 1,
    rotationDegrees: 0,
    pageBox: { width: 612, height: 792 },
    cropBox: { left: 0, top: 0, width: 612, height: 792 }
  };

  constructor(private readonly pdfHash: string) {}

  mount(_container: HTMLElement, _source: PdfDocumentSource): Promise<readonly PdfPageDescriptor[]> {
    return Promise.resolve([this.getPageDescriptor(1)]);
  }

  getPageTransform(): ViewportTransform {
    return this.transform;
  }

  getPageDescriptor(page: number): PdfPageDescriptor {
    return {
      page,
      label: `Page ${page}`,
      transform: this.transform,
      element: {} as HTMLElement,
      textLayer: {} as HTMLElement,
      overlayLayer: {} as HTMLElement
    };
  }

  normalizeSelection(selection: PdfCaptureSelection) {
    return import("../../src/integration/pdf/selection-normalizer").then(({ normalizePdfSelection }) => normalizePdfSelection(selection, {
      pdfPath: "paper.pdf",
      pdfHash: this.pdfHash,
      transformForPage: () => this.transform,
      capturePng: async (current) => current.type === "region" ? current.imagePng : new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    }));
  }

  navigateTo(page: number): Promise<void> {
    this.navigations.push({ page });
    return Promise.resolve();
  }

  destroy(): void {
    return;
  }
}

async function completeQueued(fs: InMemoryVaultFileSystem, markdown: string, analysisCreatedAt: string, annotationId?: string): Promise<readonly AnalysisRunOutcome[]> {
  const queue = new AnalysisQueue(fs, "PDF Notes");
  const writer = new AnalysisArtifactWriter(fs, "PDF Notes");
  const queued = (await queue.list()).filter((record) => record.status === "QUEUED" && record.analysisRunId && (!annotationId || record.annotationId === annotationId));
  const outcomes: AnalysisRunOutcome[] = [];
  for (const record of queued) {
    const acquired = await queue.acquire(record.annotationId, "pdf-workbench-test", "2026-08-11T09:30:00.000Z", "2026-08-11T09:31:00.000Z");
    const artifacts = await writer.writeCurrent({
      annotationId: acquired.annotationId,
      analysisRunId: acquired.analysisRunId!,
      analysisCreatedAt,
      markdown,
      imagePng: new Uint8Array([137, 80, 78, 71]),
      contextManifest: { selected: [], rejected: [] }
    });
    outcomes.push({ annotationId: acquired.annotationId, analysisRunId: acquired.analysisRunId!, status: "completed", artifacts });
  }
  return outcomes;
}

async function persistedRawAnnotation(
  fs: InMemoryVaultFileSystem,
  pdfHash: string,
  suffix: string,
  page: number,
  annotationCreatedAt: string
): Promise<AnnotationMetadata> {
  const store = new AnnotationStore(fs, "PDF Notes");
  return store.commitRawAnnotation({
    annotationCreatedAt,
    annotationMarkdown: `# Annotation\n\n${suffix}\n`,
    capturePng: new Uint8Array([137, 80, 78, 71, suffix.length]),
    source: {
      pdfPath: `${pdfHash}.pdf`,
      pdfHash,
      page,
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }],
      selectedText: suffix,
      type: "text"
    }
  });
}

function viewModel(annotationId: string, analysisCreatedAt: string) {
  return {
    annotationId,
    page: 1,
    rects: [{ left: 0.1, top: 0.1, width: 0.1, height: 0.1 }],
    type: "text" as const,
    annotationCreatedAt: "2026-08-11T08:00:00.000Z",
    status: "COMPLETED" as const,
    analysisCreatedAt,
    analysisMarkdown: annotationId,
    freshnessDepth: 0
  };
}

function sequenceNow(...values: readonly string[]): () => string {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}
