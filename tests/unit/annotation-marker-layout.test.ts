import { describe, expect, it } from "vitest";
import { annotationMarkerLayout, sectionMarkerPosition } from "../../src/views/annotation-marker-layout";

describe("annotation marker layout", () => {
  it("clusters by rendered track distance on a long document", () => {
    const longDocumentPositions = [100 / 100_000 * 100, 104 / 100_000 * 100];

    expect(annotationMarkerLayout(longDocumentPositions, 500).map(({ count }) => count)).toEqual([2, 2]);
  });

  it("calculates clustering independently for tracks with different spans", () => {
    const positions = [10, 10.5];

    expect(annotationMarkerLayout(positions, 400).map(({ count }) => count)).toEqual([2, 2]);
    expect(annotationMarkerLayout(positions, 1_000).map(({ count }) => count)).toEqual([1, 1]);
  });

  it("positions ticks on the current range and omits pages outside it", () => {
    const range = { start: 11, end: 20 };
    expect(sectionMarkerPosition(10, 0.9, range)).toBeUndefined();
    expect(sectionMarkerPosition(11, 0, range)).toBe(0);
    expect(sectionMarkerPosition(16, 0.5, range)).toBe(55);
    expect(sectionMarkerPosition(20, 1, range)).toBe(100);
    expect(sectionMarkerPosition(21, 0, range)).toBeUndefined();
  });
});
