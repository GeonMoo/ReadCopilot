import { describe, expect, it } from "vitest";
import { annotationMarkerLayout } from "../../src/views/annotation-marker-layout";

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
});
