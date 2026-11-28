import { describe, expect, it } from "vitest";
import { AgentOrchestrator } from "../../src/analysis/agent-orchestrator";
import type { AnalysisProvider, AnalysisProviderRequest } from "../../src/analysis/provider/analysis-provider";
import { createPdfHash } from "../../src/domain/annotation";
import type { ViewportTransform } from "../../src/domain/coordinates";
import type { PdfCaptureSelection, PdfDocumentSource, PdfPageDescriptor, PdfSurfaceAdapter } from "../../src/integration/pdf/pdf-surface-adapter";
import { AnalysisQueue } from "../../src/queue/analysis-queue";
import { DEFAULT_SETTINGS, selectProvider, type SecretStore } from "../../src/settings/plugin-settings";
import { analysisArtifactDirectory, joinVaultPath } from "../../src/storage/vault-paths";
import { contextInspectorCounts } from "../../src/views/context-inspector";
import { annotationColor, matchingAnnotations } from "../../src/views/annotation-search";
import { currentPdfNotesOrder } from "../../src/views/notes-view";
import { PdfWorkbenchController, type PdfWorkbenchState } from "../../src/views/pdf-workbench-controller";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

describe("end-to-end workflow hardening", () => {
  it("captures text and region annotations through provider analysis into notes, margin, inspector, and navigation state", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("e2e fixture pdf");
    const surface = new MatrixSurface(pdfHash);
    const statuses: PdfWorkbenchState["status"][] = [];
    const regionLoading: boolean[] = [];
    const settings = selectProvider(DEFAULT_SETTINGS, "deepseek");
    const provider = new InspectingProvider(statuses);
    const orchestrator = new AgentOrchestrator({
      fs,
      settings,
      secrets: new StaticSecretStore(null),
      ownerId: "e2e-worker",
      provider,
      onAnalysisChange: (record, running) => {
        if (controller.getState().annotations.some((item) => item.annotationId === record.annotationId && item.type === "region")) {
          regionLoading.push(running);
        }
      },
      now: sequenceNow(
        "2026-08-11T12:00:02.000Z",
        "2026-08-11T12:00:03.000Z",
        "2026-08-11T12:00:12.000Z",
        "2026-08-11T12:00:13.000Z"
      )
    });
    const controller = new PdfWorkbenchController({
      fs,
      settings,
      surface,
      now: sequenceNow(
        "2026-08-11T12:00:00.000Z",
        "2026-08-11T12:00:01.000Z",
        "2026-08-11T12:00:10.000Z",
        "2026-08-11T12:00:11.000Z"
      ),
      onStateChange: (state) => statuses.push(state.status),
      processQueued: () => orchestrator.processQueued()
    });

    const text = await controller.capture({
      type: "text",
      page: 1,
      selectedText: "gamma passage",
      rects: [{ left: 61.2, top: 79.2, width: 122.4, height: 39.6 }]
    });
    const capturePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const region = await controller.capture({
      type: "region",
      page: 2,
      rect: { left: 200, top: 50, width: 60, height: 80 },
      imagePng: capturePng
    }, { style: "highlight", color: "#B8860B" });
    await controller.navigateTo(text.annotationId);
    const inspector = await controller.inspectContext(region.annotationId);

    expect(statuses).toEqual(expect.arrayContaining(["capturing", "queued", "analyzing", "complete"]));
    expect(provider.requests).toHaveLength(2);
    expect(provider.observedStatusBeforeAnalyze).toEqual(["analyzing", "analyzing"]);
    expect(provider.rawBundleExistedBeforeAnalyze).toEqual([true, true]);
    expect(provider.requests[0].payload.currentAnnotation.metadata.source.type).toBe("text");
    expect(provider.requests[1].payload.currentAnnotation.metadata.source.type).toBe("region");
    expect(provider.requests[1].capturePng).toEqual(capturePng.buffer);
    expect(regionLoading).toEqual([true, false]);
    expect(provider.requests[1].payload.samePdfAnnotations.map((item) => item.annotationId)).toEqual([text.annotationId]);

    const textAnalysisDir = analysisArtifactDirectory("PDF Notes", pdfHash, text.annotationId);
    const regionAnalysisDir = analysisArtifactDirectory("PDF Notes", pdfHash, region.annotationId);
    expect(await fs.readText(joinVaultPath(textAnalysisDir, "analysis.md"))).toContain(text.annotationId);
    expect(await fs.readText(joinVaultPath(regionAnalysisDir, "analysis.md"))).toContain(region.annotationId);
    expect(JSON.parse(await fs.readText(joinVaultPath(regionAnalysisDir, "context-manifest.json"))).selected
      .map((item: { annotationId: string }) => item.annotationId)).toContain(text.annotationId);

    const state = controller.getState();
    const regionNote = state.annotations.find((item) => item.annotationId === region.annotationId)!;
    expect(regionNote.textMark).toBeUndefined();
    expect(regionNote.colorOverride).toBe("#b8860b");
    expect(annotationColor(regionNote)).toBe("#b8860b");
    expect(matchingAnnotations([regionNote], "", "#b8860b")).toEqual([regionNote]);
    expect(currentPdfNotesOrder(state.annotations)).toEqual([text.annotationId, region.annotationId]);
    expect(state.annotations.filter((item) => item.analysisMarkdown).map((item) => item.annotationId)).toEqual([text.annotationId, region.annotationId]);
    expect(surface.navigations).toEqual([{ page: 1, rectCount: 1 }]);
    expect(contextInspectorCounts(inspector)).toMatchObject({ selected: 3, rejected: 0 });
    expect((await new AnalysisQueue(fs, "PDF Notes").list()).map((record) => record.status)).toEqual(["COMPLETED", "COMPLETED"]);
  });
});

class InspectingProvider implements AnalysisProvider {
  readonly requests: AnalysisProviderRequest[] = [];
  readonly observedStatusBeforeAnalyze: PdfWorkbenchState["status"][] = [];
  readonly rawBundleExistedBeforeAnalyze: boolean[] = [];

  constructor(private readonly statuses: readonly PdfWorkbenchState["status"][]) {}

  async analyze(request: AnalysisProviderRequest): Promise<{ readonly markdown: string; readonly imagePng: Uint8Array }> {
    this.requests.push(request);
    this.observedStatusBeforeAnalyze.push(this.statuses.at(-1) ?? "idle");
    this.rawBundleExistedBeforeAnalyze.push(request.payload.currentAnnotation.metadata.status === "PERSISTED"
      && request.payload.currentAnnotation.rawMarkdown.includes("#"));
    return {
      markdown: `analysis for ${request.payload.currentAnnotation.annotationId}`,
      imagePng: new Uint8Array([137, 80, 78, 71])
    };
  }
}

class MatrixSurface implements PdfSurfaceAdapter {
  readonly kind = "owned" as const;
  readonly nativeEnabled = false;
  readonly navigations: Array<{ readonly page: number; readonly rectCount: number }> = [];
  private readonly transforms = new Map<number, ViewportTransform>([
    [1, {
      zoom: 1,
      rotationDegrees: 0,
      pageBox: { width: 612, height: 792 },
      cropBox: { left: 0, top: 0, width: 612, height: 792 }
    }],
    [2, {
      zoom: 1.25,
      rotationDegrees: 90,
      pageBox: { width: 612, height: 792 },
      cropBox: { left: 12, top: 18, width: 560, height: 700 }
    }]
  ]);

  constructor(private readonly pdfHash: string) {}

  mount(_container: HTMLElement, _source: PdfDocumentSource): Promise<readonly PdfPageDescriptor[]> {
    return Promise.resolve([]);
  }

  getPageTransform(page: number): ViewportTransform {
    return this.transforms.get(page) ?? this.transforms.get(1)!;
  }

  getPageDescriptor(page: number): PdfPageDescriptor {
    return {
      page,
      label: `Page ${page}`,
      transform: this.getPageTransform(page),
      element: {} as HTMLElement,
      textLayer: {} as HTMLElement,
      overlayLayer: {} as HTMLElement
    };
  }

  normalizeSelection(selection: PdfCaptureSelection) {
    return import("../../src/integration/pdf/selection-normalizer").then(({ normalizePdfSelection }) => normalizePdfSelection(selection, {
      pdfPath: "fixture.pdf",
      pdfHash: this.pdfHash,
      transformForPage: (page) => this.getPageTransform(page),
      capturePng: async (current) => current.type === "region" ? current.imagePng : new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    }));
  }

  navigateTo(page: number, rects: readonly unknown[]): Promise<void> {
    this.navigations.push({ page, rectCount: rects.length });
    return Promise.resolve();
  }

  destroy(): void {
    return;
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

function sequenceNow(...values: readonly string[]): () => string {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}
