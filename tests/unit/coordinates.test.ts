import { describe, expect, it } from "vitest";
import { denormalizeToViewportRect, normalizeViewportRect, VIEWPORT_TO_CANONICAL_CHAIN } from "../../src/domain/coordinates";

describe("coordinate contract", () => {
  it("normalizes viewport rectangles into unrotated crop-box coordinates and reverses them", () => {
    const transform = {
      zoom: 2,
      rotationDegrees: 90 as const,
      pageBox: { width: 200, height: 100 },
      cropBox: { left: 10, top: 5, width: 180, height: 90 }
    };
    const viewport = { left: 40, top: 60, width: 20, height: 30 };

    const normalized = normalizeViewportRect(viewport, transform);
    const roundTrip = denormalizeToViewportRect(normalized, transform);

    expect(normalized.left).toBeGreaterThanOrEqual(0);
    expect(normalized.top).toBeGreaterThanOrEqual(0);
    expect(normalized.left + normalized.width).toBeLessThanOrEqual(1);
    expect(normalized.top + normalized.height).toBeLessThanOrEqual(1);
    expect(roundTrip).toEqual(viewport);
  });

  it("round-trips canonical rectangles across zoom, rotation, and crop-box combinations", () => {
    const canonical = { left: 0.2, top: 0.25, width: 0.15, height: 0.1 };
    const transforms = [
      {
        zoom: 1,
        rotationDegrees: 0 as const,
        pageBox: { width: 612, height: 792 },
        cropBox: { left: 0, top: 0, width: 612, height: 792 }
      },
      {
        zoom: 1.75,
        rotationDegrees: 90 as const,
        pageBox: { width: 612, height: 792 },
        cropBox: { left: 36, top: 72, width: 540, height: 648 }
      },
      {
        zoom: 2.25,
        rotationDegrees: 180 as const,
        pageBox: { width: 612, height: 792 },
        cropBox: { left: 18, top: 24, width: 576, height: 720 }
      },
      {
        zoom: 0.8,
        rotationDegrees: 270 as const,
        pageBox: { width: 612, height: 792 },
        cropBox: { left: 48, top: 96, width: 480, height: 600 }
      }
    ];

    for (const transform of transforms) {
      const viewport = denormalizeToViewportRect(canonical, transform);
      const normalized = normalizeViewportRect(viewport, transform);

      expect(normalized.left).toBeCloseTo(canonical.left, 12);
      expect(normalized.top).toBeCloseTo(canonical.top, 12);
      expect(normalized.width).toBeCloseTo(canonical.width, 12);
      expect(normalized.height).toBeCloseTo(canonical.height, 12);
    }
  });

  it("documents the reversible transform chain explicitly", () => {
    expect(VIEWPORT_TO_CANONICAL_CHAIN.map((step) => step.operation)).toEqual([
      "inverse zoom",
      "inverse rotation",
      "subtract crop-box origin",
      "divide by crop-box width/height"
    ]);
  });
});
