import { describe, expect, it } from "vitest";
import { performance } from "node:perf_hooks";
import { createPdfHash, createTextFingerprint } from "../../src/domain/annotation";
import { AnnotationStore } from "../../src/storage/annotation-store";
import { PositionIndex } from "../../src/storage/position-index";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

describe("raw bundle and position index", () => {
  it("stages annotation.md, metadata.json, and capture.png then promotes a complete immutable bundle", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("fixture pdf bytes");
    const selectedText = "canonical coordinates";
    const store = new AnnotationStore(fs, "PDF Notes");

    const record = await store.commitRawAnnotation({
      annotationCreatedAt: "2026-08-11T14:00:00.000Z",
      annotationMarkdown: `# Annotation\n\n${selectedText}\n`,
      capturePng: new Uint8Array([137, 80, 78, 71]),
      source: {
        pdfPath: "paper.pdf",
        pdfHash,
        page: 3,
        rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }],
        selectedText,
        imageFingerprint: undefined,
        type: "text"
      }
    });

    const files = fs.snapshot();
    expect(files.has(record.artifact.rawMarkdown)).toBe(true);
    expect(files.has(record.artifact.metadata)).toBe(true);
    expect(files.has(record.artifact.capture)).toBe(true);
    expect([...files.keys()].some((path) => path.includes("/.staging/"))).toBe(false);

    const metadata = JSON.parse(await fs.readText(record.artifact.metadata));
    const expectedTextFingerprint = await createTextFingerprint(selectedText);
    expect(metadata.status).toBe("PERSISTED");
    expect(metadata.source.rects[0]).toEqual({ left: 0.1, top: 0.2, width: 0.3, height: 0.1 });
    expect(metadata.source.textFingerprint).toBe(expectedTextFingerprint);
    expect(metadata.transformChain.viewportToCanonical).toContain("viewport/DOM rect -> zoom-neutral viewport rect: inverse zoom");

    const index = new PositionIndex(fs, "PDF Notes");
    const snapshot = await index.load();
    expect(index.findAnnotation(snapshot, record.annotationId)?.pdfHash).toBe(pdfHash);
    expect(index.findAnnotation(snapshot, record.annotationId)?.textFingerprint).toBe(expectedTextFingerprint);
    expect(index.findPdfAnnotations(snapshot, pdfHash).map((entry) => entry.annotationId)).toEqual([record.annotationId]);

    await expect(store.commitRawAnnotation({
      annotationCreatedAt: "2026-08-11T14:00:00.000Z",
      annotationMarkdown: `# Annotation\n\n${selectedText}\n`,
      capturePng: new Uint8Array([137, 80, 78, 71]),
      source: {
        pdfPath: "paper.pdf",
        pdfHash,
        page: 3,
        rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }],
        selectedText,
        type: "text"
      }
    })).rejects.toThrow("already exists");
  });

  it("keeps annotation IDs stable when a caller supplies the derived text fingerprint", async () => {
    const pdfHash = await createPdfHash("fixture pdf bytes");
    const selectedText = "canonical coordinates";
    const textFingerprint = await createTextFingerprint(selectedText);
    const first = new AnnotationStore(new InMemoryVaultFileSystem(), "PDF Notes");
    const second = new AnnotationStore(new InMemoryVaultFileSystem(), "PDF Notes");

    const withoutFingerprint = await first.commitRawAnnotation({
      annotationCreatedAt: "2026-08-11T14:00:00.000Z",
      annotationMarkdown: `# Annotation\n\n${selectedText}\n`,
      capturePng: new Uint8Array([137, 80, 78, 71]),
      source: {
        pdfPath: "paper.pdf",
        pdfHash,
        page: 3,
        rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }],
        selectedText,
        type: "text"
      }
    });

    const withFingerprint = await second.commitRawAnnotation({
      annotationCreatedAt: "2026-08-11T14:00:00.000Z",
      annotationMarkdown: `# Annotation\n\n${selectedText}\n`,
      capturePng: new Uint8Array([137, 80, 78, 71]),
      source: {
        pdfPath: "paper.pdf",
        pdfHash,
        page: 3,
        rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }],
        selectedText,
        textFingerprint,
        type: "text"
      }
    });

    expect(withFingerprint.annotationId).toBe(withoutFingerprint.annotationId);
    expect(withFingerprint.source.textFingerprint).toBe(textFingerprint);
  });

  it("records 10-capture raw bundle p95 instrumentation with an explicit non-desktop reference note", async () => {
    const fs = new InMemoryVaultFileSystem();
    const store = new AnnotationStore(fs, "PDF Notes");
    const pdfHash = await createPdfHash("p95 fixture pdf bytes");
    const durationsMs: number[] = [];

    for (let index = 0; index < 10; index += 1) {
      const selectedText = `p95 capture ${index}`;
      const started = performance.now();
      const record = await store.commitRawAnnotation({
        annotationCreatedAt: `2026-08-11T14:00:${String(index).padStart(2, "0")}.000Z`,
        annotationMarkdown: `# Annotation\n\n${selectedText}\n`,
        capturePng: new Uint8Array([137, 80, 78, 71, index]),
        source: {
          pdfPath: "paper.pdf",
          pdfHash,
          page: 1,
          rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.1 }],
          selectedText,
          type: "text"
        }
      });
      durationsMs.push(performance.now() - started);
      expect(await fs.exists(record.artifact.rawMarkdown)).toBe(true);
      expect(await fs.exists(record.artifact.metadata)).toBe(true);
      expect(await fs.exists(record.artifact.capture)).toBe(true);
    }

    const report = rawBundleInstrumentationReport(durationsMs);
    expect(report.captureCount).toBe(10);
    expect(Number.isFinite(report.p95Ms)).toBe(true);
    expect(report.referenceEnvironmentNote).toContain("in-memory Vitest instrumentation");
    expect(report.referenceEnvironmentNote).toContain("not an Obsidian desktop SLO");
  });

  it("restores the prior position index when temp promotion fails", async () => {
    const fs = new FailingPromotionVaultFileSystem();
    const index = new PositionIndex(fs, "PDF Notes");
    const pdfHash = await createPdfHash("fixture pdf bytes");

    const first = await index.upsert({
      annotationId: "ann-first",
      annotationCreatedAt: "2026-08-11T14:00:00.000Z",
      status: "PERSISTED",
      source: {
        pdfPath: "paper.pdf",
        pdfHash,
        page: 1,
        rects: [{ left: 0, top: 0, width: 0.1, height: 0.1 }],
        selectedText: "first",
        textFingerprint: await createTextFingerprint("first"),
        type: "text"
      },
      artifact: {
        rawMarkdown: "annotation.md",
        metadata: "metadata.json",
        capture: "capture.png"
      },
      transformChain: {
        viewportToCanonical: [],
        canonicalToViewport: []
      }
    });

    fs.failNextTempPromotion();
    await expect(index.upsert({
      annotationId: "ann-second",
      annotationCreatedAt: "2026-08-11T14:01:00.000Z",
      status: "PERSISTED",
      source: {
        pdfPath: "paper.pdf",
        pdfHash,
        page: 2,
        rects: [{ left: 0.2, top: 0.2, width: 0.1, height: 0.1 }],
        selectedText: "second",
        textFingerprint: await createTextFingerprint("second"),
        type: "text"
      },
      artifact: {
        rawMarkdown: "annotation.md",
        metadata: "metadata.json",
        capture: "capture.png"
      },
      transformChain: {
        viewportToCanonical: [],
        canonicalToViewport: []
      }
    })).rejects.toThrow("simulated temp promotion failure");

    expect(await index.load()).toEqual(first);
    expect(fs.snapshot().has("PDF Notes/position-index.json.bak")).toBe(false);
  });
});

function rawBundleInstrumentationReport(durationsMs: readonly number[]) {
  const sorted = [...durationsMs].sort((a, b) => a - b);
  const p95Index = Math.ceil(sorted.length * 0.95) - 1;
  return {
    captureCount: durationsMs.length,
    p95Ms: sorted[Math.max(0, p95Index)],
    referenceEnvironmentNote: "This is in-memory Vitest instrumentation for 10 sequential raw bundle commits; it is not an Obsidian desktop SLO."
  };
}

class FailingPromotionVaultFileSystem extends InMemoryVaultFileSystem {
  private shouldFailTempPromotion = false;

  failNextTempPromotion(): void {
    this.shouldFailTempPromotion = true;
  }

  async rename(from: string, to: string): Promise<void> {
    if (this.shouldFailTempPromotion && from.endsWith(".tmp") && to.endsWith("position-index.json")) {
      this.shouldFailTempPromotion = false;
      throw new Error("simulated temp promotion failure");
    }
    await super.rename(from, to);
  }
}
