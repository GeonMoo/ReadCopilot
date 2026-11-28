import type { WorkbenchAnnotationViewModel } from "./pdf-workbench-controller";

export function currentPdfNotesOrder(annotations: readonly WorkbenchAnnotationViewModel[]): readonly string[] {
  return [...annotations]
    .sort((a, b) => a.annotationCreatedAt.localeCompare(b.annotationCreatedAt) || a.annotationId.localeCompare(b.annotationId))
    .map((annotation) => annotation.annotationId);
}
