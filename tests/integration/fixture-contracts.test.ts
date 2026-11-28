import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertContextManifest } from "../../src/domain/context-manifest";
import { createPdfHash } from "../../src/domain/annotation";
import { denormalizeToViewportRect, normalizeViewportRect } from "../../src/domain/coordinates";
import { AnnotationStore } from "../../src/storage/annotation-store";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

const fixtureRoot = "tests/fixtures";

describe("fixture contracts", () => {
  it("keeps deterministic PDF fixtures structurally loadable by the lightweight smoke parser", () => {
    for (const file of ["mixed-text-region.pdf", "zoom-rotation-crop.pdf", "reanalysis-order.pdf"]) {
      const pdf = readFileSync(join(fixtureRoot, "pdfs", file), "utf8");
      expect(pdf.startsWith("%PDF-1.4")).toBe(true);
      expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
      expect(pdf).toContain("/Type /Catalog");
      expect(pdf).toContain("/Type /Pages");
      expect(pdf).toContain("/Type /Page");
      expect(pdf).toContain("xref");
      expect(pdf).toContain("trailer");
      expect([...pdf.matchAll(/\d+ 0 obj/g)]).toHaveLength(Number(pdf.match(/\/Size (\d+)/)?.[1]) - 1);
    }
  });

  it("matches the mixed text raw fixture to the persisted raw artifact contract", async () => {
    const expectedMarkdown = readFileSync(join(fixtureRoot, "expected-artifacts/mixed-text-region/raw/annotation.md"), "utf8");
    const expectedMetadata = JSON.parse(readFileSync(join(fixtureRoot, "expected-artifacts/mixed-text-region/raw/metadata.json"), "utf8"));
    const pdfBytes = readFileSync(join(fixtureRoot, "pdfs/mixed-text-region.pdf"));
    const pdfHash = await createPdfHash(pdfBytes);
    const fs = new InMemoryVaultFileSystem();
    const record = await new AnnotationStore(fs, "PDF Notes").commitRawAnnotation({
      annotationCreatedAt: "2026-08-11T12:00:00.000Z",
      annotationMarkdown: expectedMarkdown,
      capturePng: new Uint8Array([137, 80, 78, 71]),
      source: {
        ...expectedMetadata.source,
        pdfHash
      }
    });

    expect(await fs.readText(record.artifact.rawMarkdown)).toBe(expectedMarkdown);
    expect(record.status).toBe(expectedMetadata.status);
    expect(record.source).toMatchObject({
      pdfPath: expectedMetadata.source.pdfPath,
      page: expectedMetadata.source.page,
      type: expectedMetadata.source.type,
      selectedText: expectedMetadata.source.selectedText,
      rects: expectedMetadata.source.rects
    });
    expect(record.transformChain).toEqual(expectedMetadata.transformChain);
  });

  it("keeps expected analysis manifests valid and reason strings stable", () => {
    const mixed = JSON.parse(readFileSync(join(fixtureRoot, "expected-artifacts/mixed-text-region/analysis/context-manifest.json"), "utf8"));
    const reanalysis = JSON.parse(readFileSync(join(fixtureRoot, "expected-artifacts/reanalysis-order/analysis/context-manifest.json"), "utf8"));

    expect(() => assertContextManifest(mixed)).not.toThrow();
    expect(() => assertContextManifest(reanalysis)).not.toThrow();
    expect(mixed.selected.map((item: { reason: string }) => item.reason)).toContain("current annotation raw payload");
    expect(reanalysis.selected.map((item: { reason: string }) => item.reason)).toContain("same PDF later annotation available for re-analysis");
    expect(reanalysis.selected.map((item: { reason: string }) => item.reason)).toContain("previous analysis included with gamma 0.30");
  });

  it("uses the zoom rotation crop fixture values for a reversible coordinate round trip", () => {
    const expectedMetadata = JSON.parse(readFileSync(join(fixtureRoot, "expected-artifacts/zoom-rotation-crop/raw/metadata.json"), "utf8"));
    const canonical = expectedMetadata.source.rects[0];
    const viewport = denormalizeToViewportRect(canonical, expectedMetadata.transform);

    const roundTrip = normalizeViewportRect(viewport, expectedMetadata.transform);
    expect(roundTrip.left).toBeCloseTo(canonical.left, 12);
    expect(roundTrip.top).toBeCloseTo(canonical.top, 12);
    expect(roundTrip.width).toBeCloseTo(canonical.width, 12);
    expect(roundTrip.height).toBeCloseTo(canonical.height, 12);
  });
});
