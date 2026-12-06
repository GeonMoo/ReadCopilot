import type { NormalizedRect } from "./coordinates";
import { assertNormalizedRect } from "./coordinates";
import type { AnnotationStatus } from "./status";

export type AnnotationType = "text" | "region";

export interface TextMark {
  readonly style: "underline" | "highlight";
  readonly color: string;
}

export const DEFAULT_TEXT_MARK: TextMark = { style: "underline", color: "#b8860b" };

export interface DocumentTextAnchor {
  readonly start: number;
  readonly quote: string;
}

export function normalizeTextMark(mark?: Partial<TextMark>): TextMark {
  return {
    style: mark?.style === "highlight" ? "highlight" : "underline",
    color: typeof mark?.color === "string" && /^#[0-9a-f]{6}$/i.test(mark.color)
      ? mark.color.toLowerCase()
      : DEFAULT_TEXT_MARK.color
  };
}

export interface AnnotationSource {
  readonly pdfPath: string;
  readonly pdfHash: string;
  readonly page: number;
  readonly rects: readonly NormalizedRect[];
  readonly selectedText?: string;
  readonly textAnchor?: DocumentTextAnchor;
  readonly textFingerprint?: string;
  readonly imageFingerprint?: string;
  readonly embeddedAnnotationId?: string;
  readonly type: AnnotationType;
}

export interface ArtifactRefs {
  readonly rawMarkdown: string;
  readonly metadata: string;
  readonly capture: string;
}

export interface AnnotationMetadata {
  readonly annotationId: string;
  readonly source: AnnotationSource;
  readonly textMark?: TextMark;
  readonly colorOverride?: string;
  readonly annotationCreatedAt: string;
  readonly artifact: ArtifactRefs;
  readonly status: AnnotationStatus;
  readonly transformChain: {
    readonly viewportToCanonical: readonly string[];
    readonly canonicalToViewport: readonly string[];
  };
}

export interface AnnotationRecord extends AnnotationMetadata {
  readonly annotationMarkdown: string;
}

export interface AnnotationFactsInput {
  readonly source: AnnotationSource;
  readonly annotationCreatedAt: string;
  readonly captureSha256: string;
}

export function assertAnnotationSource(source: AnnotationSource): void {
  if (!source.pdfPath.trim()) {
    throw new Error("source.pdfPath is required");
  }
  if (!source.pdfHash.trim()) {
    throw new Error("source.pdfHash is required");
  }
  if (!Number.isInteger(source.page) || source.page < 1) {
    throw new Error("source.page must be a 1-based integer");
  }
  if (source.rects.length === 0) {
    throw new Error("at least one normalized rect is required");
  }
  source.rects.forEach(assertNormalizedRect);
  if (source.type === "text" && !source.selectedText?.trim()) {
    throw new Error("text annotations require selectedText");
  }
  if (source.textAnchor && (source.type !== "text" || !Number.isSafeInteger(source.textAnchor.start)
      || source.textAnchor.start < 0 || typeof source.textAnchor.quote !== "string" || !source.textAnchor.quote.trim())) {
    throw new Error("Invalid document text anchor");
  }
  if (source.type === "text" && source.textFingerprint !== undefined && !source.textFingerprint.trim()) {
    throw new Error("textFingerprint must be non-empty when provided");
  }
  if (source.type === "region" && !source.imageFingerprint?.trim()) {
    throw new Error("region annotations require imageFingerprint");
  }
}

export async function createAnnotationId(input: AnnotationFactsInput): Promise<string> {
  assertAnnotationSource(input.source);
  if (input.source.embeddedAnnotationId) {
    return createEmbeddedAnnotationId(input.source.pdfHash, input.source.embeddedAnnotationId);
  }
  const digest = await sha256Hex(stableStringify({
    ...input,
    source: sourceForStableId(input.source)
  }));
  return `ann-${digest.slice(0, 24)}`;
}

export async function createEmbeddedAnnotationId(pdfHash: string, embeddedAnnotationId: string): Promise<string> {
  const digest = await sha256Hex(JSON.stringify([pdfHash, embeddedAnnotationId]));
  return `ann-${digest.slice(0, 24)}`;
}

export async function createPdfHash(content: ArrayBuffer | Uint8Array | string): Promise<string> {
  if (typeof content !== "string") {
    const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
    const original = await readOriginalPdfHash(bytes);
    if (original) return original;
  }
  return sha256Hex(content);
}

export const PDF_SYNC_MARKER = "\n%ReadCopilot original ";

export async function readOriginalPdfHash(bytes: Uint8Array): Promise<string | undefined> {
  const decoder = new TextDecoder();
  if (decoder.decode(bytes.subarray(0, 5)) !== "%PDF-") return;
  const marker = new TextEncoder().encode(PDF_SYNC_MARKER);
  for (let i = bytes.indexOf(marker[1]); i !== -1; i = bytes.indexOf(marker[1], i + 1)) {
    if (i < 2 || !marker.every((value, offset) => bytes[i - 1 + offset] === value)) continue;
    const start = i - 1 + marker.length;
    const hash = decoder.decode(bytes.subarray(start, start + 64));
    if (bytes[start + 64] === 10 && /^[a-f0-9]{64}$/.test(hash) && hash === await sha256Hex(bytes.subarray(0, i - 1))) {
      return hash;
    }
  }
}

export async function createTextFingerprint(text: string): Promise<string> {
  return `text-${await sha256Hex(text.normalize("NFC").replace(/\s+/g, " ").trim())}`;
}

export async function createImageFingerprint(content: ArrayBuffer | Uint8Array | string): Promise<string> {
  return `image-${await sha256Hex(content)}`;
}

export async function sha256Hex(content: ArrayBuffer | Uint8Array | string): Promise<string> {
  const bytes = typeof content === "string"
    ? new TextEncoder().encode(content)
    : content instanceof Uint8Array
      ? content
      : new Uint8Array(content);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sourceForStableId(source: AnnotationSource): AnnotationSource {
  const { textFingerprint, ...stableSource } = source;
  void textFingerprint;
  return stableSource;
}
