export type AnnotationStatus = "CREATED" | "PERSISTED" | "QUEUED" | "ANALYZING" | "COMPLETED";

export const PROCESSING_STATUSES: ReadonlySet<AnnotationStatus> = new Set(["QUEUED", "ANALYZING"]);

export function isProcessingStatus(status: AnnotationStatus): boolean {
  return PROCESSING_STATUSES.has(status);
}
