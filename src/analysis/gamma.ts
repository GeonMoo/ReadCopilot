import { normalizeGamma } from "../domain/analysis";

export interface WeightedPreviousAnalysis {
  readonly annotationId: string;
  readonly gamma: number;
  readonly weightedText: string;
}

export function weightPreviousAnalysis(annotationId: string, analysisMarkdown: string, gamma: number): WeightedPreviousAnalysis {
  const normalizedGamma = normalizeGamma(gamma);
  const trimmed = analysisMarkdown.trim();
  return {
    annotationId,
    gamma: normalizedGamma,
    weightedText: trimmed
      ? `Previous AI interpretation for ${annotationId}. Weight gamma=${normalizedGamma.toFixed(2)}.\n\n${trimmed}`
      : ""
  };
}
