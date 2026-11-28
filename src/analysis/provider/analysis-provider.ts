import type { AnalysisRunId } from "../../domain/analysis-run";
import type { ContextManifest } from "../../domain/context-manifest";
import type { AnnotationMetadata } from "../../domain/annotation";
import type { WeightedPreviousAnalysis } from "../gamma";

export interface AnalysisContextAnnotation {
  readonly annotationId: string;
  readonly rawMarkdown: string;
  readonly metadata: AnnotationMetadata;
  readonly relevance: number;
  readonly reason: string;
}

export interface AnalysisProviderProfileNote {
  readonly path: string;
  readonly markdown: string;
}

export interface AnalysisProviderPayload {
  readonly currentAnnotation: AnalysisContextAnnotation;
  readonly samePdfAnnotations: readonly AnalysisContextAnnotation[];
  readonly profileNote: AnalysisProviderProfileNote;
  readonly previousAnalysis?: WeightedPreviousAnalysis;
  readonly contextManifest: ContextManifest;
}

export interface AnalysisProviderRequest {
  readonly analysisRunId: AnalysisRunId;
  readonly model: string;
  readonly payload: AnalysisProviderPayload;
  readonly capturePng?: ArrayBuffer;
}

export interface AnalysisProviderResult {
  readonly markdown: string;
  readonly imagePng: Uint8Array;
}

export interface AnalysisProvider {
  analyze(request: AnalysisProviderRequest, signal: AbortSignal): Promise<AnalysisProviderResult>;
}
