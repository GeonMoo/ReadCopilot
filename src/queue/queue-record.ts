import type { AnalysisRunId } from "../domain/analysis-run";
import type { AnnotationMetadata } from "../domain/annotation";
import type { AnnotationStatus } from "../domain/status";

export type QueueStatus = Extract<AnnotationStatus, "PERSISTED" | "QUEUED" | "ANALYZING" | "COMPLETED">;

export interface AnalysisLease {
  readonly ownerId: string;
  readonly acquiredAt: string;
  readonly expiresAt: string;
}

export interface AnalysisQueueRecord {
  readonly annotationId: string;
  readonly pdfHash: string;
  readonly annotationCreatedAt: string;
  readonly status: QueueStatus;
  readonly analysisRunId?: AnalysisRunId;
  readonly analysisRunCreatedAt?: string;
  readonly readingTrailId?: string;
  readonly lease?: AnalysisLease;
  readonly analysisCreatedAt?: string;
  readonly analysisError?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function persistedQueueRecord(metadata: AnnotationMetadata, createdAt: string): AnalysisQueueRecord {
  if (metadata.status !== "PERSISTED") {
    throw new Error("raw annotation must be PERSISTED before queue tracking");
  }
  return {
    annotationId: metadata.annotationId,
    pdfHash: metadata.source.pdfHash,
    annotationCreatedAt: metadata.annotationCreatedAt,
    status: "PERSISTED",
    createdAt,
    updatedAt: createdAt
  };
}

export function assertRunIsCurrent(record: AnalysisQueueRecord, analysisRunId: AnalysisRunId): void {
  if (record.analysisRunId !== analysisRunId) {
    throw new Error("stale analysis result rejected");
  }
}
