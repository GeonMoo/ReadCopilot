export interface ContextDecision {
  readonly annotationId: string;
  readonly reason: string;
  readonly relevance: number;
}

export interface ContextManifest {
  readonly selected: readonly ContextDecision[];
  readonly rejected: readonly ContextDecision[];
}

export function assertContextManifest(manifest: ContextManifest): void {
  for (const entry of [...manifest.selected, ...manifest.rejected]) {
    if (!entry.annotationId || !entry.reason.trim()) {
      throw new Error("context decisions require annotationId and reason");
    }
    if (!Number.isFinite(entry.relevance) || entry.relevance < 0 || entry.relevance > 1) {
      throw new Error("context relevance must be between 0 and 1");
    }
  }
}
