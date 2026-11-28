export interface NormalizedRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ViewportRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function distinctTextRects(rects: readonly ViewportRect[]): ViewportRect[] {
  // A browser range can report both the text span and the glyphs inside it.
  const tolerance = 0.02;
  return rects.filter((rect, index) => {
    const area = rect.width * rect.height;
    const right = rect.left + rect.width;
    const bottom = rect.top + rect.height;
    return !rects.some((other, otherIndex) => {
      const otherArea = other.width * other.height;
      return (otherArea > area || (otherArea === area && otherIndex < index))
        && other.left <= rect.left + tolerance && other.top <= rect.top + tolerance
        && other.left + other.width >= right - tolerance && other.top + other.height >= bottom - tolerance;
    });
  });
}

export interface PageBox {
  readonly width: number;
  readonly height: number;
}

export interface CropBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ViewportTransform {
  readonly zoom: number;
  readonly rotationDegrees: 0 | 90 | 180 | 270;
  readonly pageBox: PageBox;
  readonly cropBox: CropBox;
}

export interface TransformStep {
  readonly from: string;
  readonly to: string;
  readonly operation: string;
}

export const VIEWPORT_TO_CANONICAL_CHAIN: readonly TransformStep[] = [
  { from: "viewport/DOM rect", to: "zoom-neutral viewport rect", operation: "inverse zoom" },
  { from: "zoom-neutral viewport rect", to: "unrotated page rect", operation: "inverse rotation" },
  { from: "unrotated page rect", to: "crop-box page rect", operation: "subtract crop-box origin" },
  { from: "crop-box page rect", to: "normalized crop-box rect", operation: "divide by crop-box width/height" }
];

export const CANONICAL_TO_VIEWPORT_CHAIN: readonly TransformStep[] = [
  { from: "normalized crop-box rect", to: "crop-box page rect", operation: "multiply by crop-box width/height" },
  { from: "crop-box page rect", to: "unrotated page rect", operation: "add crop-box origin" },
  { from: "unrotated page rect", to: "rotated page rect", operation: "apply rotation" },
  { from: "rotated page rect", to: "viewport/DOM rect", operation: "apply zoom" }
];

function assertFinitePositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a finite positive number`);
  }
}

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} must be finite`);
  }
}

function validateTransform(transform: ViewportTransform): void {
  assertFinitePositive(transform.zoom, "zoom");
  assertFinitePositive(transform.pageBox.width, "pageBox.width");
  assertFinitePositive(transform.pageBox.height, "pageBox.height");
  assertFinitePositive(transform.cropBox.width, "cropBox.width");
  assertFinitePositive(transform.cropBox.height, "cropBox.height");
  assertFinite(transform.cropBox.left, "cropBox.left");
  assertFinite(transform.cropBox.top, "cropBox.top");
}

function rotateRectToUnrotated(rect: ViewportRect, pageBox: PageBox, rotation: ViewportTransform["rotationDegrees"]): ViewportRect {
  switch (rotation) {
    case 0:
      return rect;
    case 90:
      return {
        left: rect.top,
        top: pageBox.height - rect.left - rect.width,
        width: rect.height,
        height: rect.width
      };
    case 180:
      return {
        left: pageBox.width - rect.left - rect.width,
        top: pageBox.height - rect.top - rect.height,
        width: rect.width,
        height: rect.height
      };
    case 270:
      return {
        left: pageBox.width - rect.top - rect.height,
        top: rect.left,
        width: rect.height,
        height: rect.width
      };
  }
}

function rotateRectToViewport(rect: ViewportRect, pageBox: PageBox, rotation: ViewportTransform["rotationDegrees"]): ViewportRect {
  switch (rotation) {
    case 0:
      return rect;
    case 90:
      return {
        left: pageBox.height - rect.top - rect.height,
        top: rect.left,
        width: rect.height,
        height: rect.width
      };
    case 180:
      return {
        left: pageBox.width - rect.left - rect.width,
        top: pageBox.height - rect.top - rect.height,
        width: rect.width,
        height: rect.height
      };
    case 270:
      return {
        left: rect.top,
        top: pageBox.width - rect.left - rect.width,
        width: rect.height,
        height: rect.width
      };
  }
}

export function normalizeViewportRect(rect: ViewportRect, transform: ViewportTransform): NormalizedRect {
  validateTransform(transform);
  const zoomNeutral = {
    left: rect.left / transform.zoom,
    top: rect.top / transform.zoom,
    width: rect.width / transform.zoom,
    height: rect.height / transform.zoom
  };
  const unrotated = rotateRectToUnrotated(zoomNeutral, transform.pageBox, transform.rotationDegrees);
  const normalized = {
    left: (unrotated.left - transform.cropBox.left) / transform.cropBox.width,
    top: (unrotated.top - transform.cropBox.top) / transform.cropBox.height,
    width: unrotated.width / transform.cropBox.width,
    height: unrotated.height / transform.cropBox.height
  };
  assertNormalizedRect(normalized);
  return normalized;
}

export function denormalizeToViewportRect(rect: NormalizedRect, transform: ViewportTransform): ViewportRect {
  validateTransform(transform);
  assertNormalizedRect(rect);
  const cropBoxRect = {
    left: transform.cropBox.left + rect.left * transform.cropBox.width,
    top: transform.cropBox.top + rect.top * transform.cropBox.height,
    width: rect.width * transform.cropBox.width,
    height: rect.height * transform.cropBox.height
  };
  const rotated = rotateRectToViewport(cropBoxRect, transform.pageBox, transform.rotationDegrees);
  return {
    left: rotated.left * transform.zoom,
    top: rotated.top * transform.zoom,
    width: rotated.width * transform.zoom,
    height: rotated.height * transform.zoom
  };
}

export function assertNormalizedRect(rect: NormalizedRect): void {
  for (const [key, value] of Object.entries(rect)) {
    assertFinite(value, `rect.${key}`);
  }
  if (rect.left < 0 || rect.top < 0 || rect.width <= 0 || rect.height <= 0) {
    throw new Error("normalized rect must have non-negative origin and positive size");
  }
  if (rect.left + rect.width > 1.000001 || rect.top + rect.height > 1.000001) {
    throw new Error("normalized rect must be inside [0,1] crop-box space");
  }
}
