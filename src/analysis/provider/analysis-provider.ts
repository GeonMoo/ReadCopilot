import type { AnalysisRunId } from "../../domain/analysis-run";
import type { AnnotationMetadata } from "../../domain/annotation";
import type { TrailEvidence } from "../../storage/reading-trail";

export const SEARCH_LIMIT = 2;

export interface AnalysisContextAnnotation {
  readonly annotationId: string;
  readonly rawMarkdown: string;
  readonly metadata: AnnotationMetadata;
  readonly relevance: number;
  readonly reason: string;
  readonly historicalInterpretation?: {
    readonly label: "历史解读";
    readonly excerpt: string;
  };
}

export interface AnalysisProviderProfileNote {
  readonly path: string;
  readonly markdown: string;
}

export interface AnalysisProviderPayload {
  readonly currentAnnotation: AnalysisContextAnnotation;
  readonly samePdfAnnotations: readonly AnalysisContextAnnotation[];
  readonly profileNote: AnalysisProviderProfileNote;
  readonly readingTrail?: readonly TrailEvidence[];
}

export interface AnnotationChatTurn {
  readonly question: string;
  readonly reference?: string;
  readonly answer: string;
}

export interface PdfChatSearchHit {
  readonly page: number;
  readonly excerpt: string;
}

export interface AnnotationChatPayload extends Pick<AnalysisProviderPayload, "currentAnnotation" | "samePdfAnnotations" | "readingTrail"> {
  readonly conclusion: string;
  readonly pageText: string;
  readonly captureEvidence?: string;
  readonly question: string;
  readonly reference?: string;
  readonly history: readonly AnnotationChatTurn[];
}

export interface AnalysisProviderRequest {
  readonly analysisRunId: AnalysisRunId;
  readonly model: string;
  readonly payload: AnalysisProviderPayload;
  readonly capturePng?: ArrayBuffer;
  readonly prepareContext?: (captureDescription: string) => Promise<void>;
  readonly searchContext?: (query: string) => Promise<boolean>;
}

export interface AnalysisProviderResult {
  readonly markdown: string;
  readonly imagePng: Uint8Array;
}

export interface AnalysisProvider {
  analyze(request: AnalysisProviderRequest, signal: AbortSignal): Promise<AnalysisProviderResult>;
}
