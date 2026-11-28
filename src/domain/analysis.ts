import type { AnalysisRunId } from "./analysis-run";
import type { ContextManifest } from "./context-manifest";

export const DEFAULT_GAMMA = 0.3;

export interface AnalysisArtifactSet {
  readonly markdown: string;
  readonly image: string;
  readonly analysisCreatedAt: string;
  readonly gamma: number;
}

export interface AnalysisRecord extends AnalysisArtifactSet {
  readonly analysisRunId: AnalysisRunId;
  readonly contextManifest: ContextManifest;
}

export function normalizeGamma(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error("gamma must be a finite number between 0 and 1");
  }
  return value;
}
