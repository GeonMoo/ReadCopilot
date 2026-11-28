export type AnalysisRunId = string;

export interface AnalysisRunRef {
  readonly analysisRunId: AnalysisRunId;
  readonly annotationId: string;
  readonly createdAt: string;
}

export async function createAnalysisRunId(annotationId: string, createdAt: string): Promise<AnalysisRunId> {
  return `run-${await sha256Hex(`${annotationId}:${createdAt}`)}`;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
