export function normalizeVaultPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
  if (!normalized || normalized.includes("..")) {
    throw new Error(`invalid vault path: ${path}`);
  }
  return normalized;
}

export function joinVaultPath(...parts: readonly string[]): string {
  return normalizeVaultPath(parts.filter(Boolean).join("/"));
}

export function annotationDirectory(root: string, pdfHash: string, annotationId: string): string {
  return joinVaultPath(root, pdfHash, "annotations", annotationId);
}

export function annotationStagingDirectory(root: string, pdfHash: string): string {
  return joinVaultPath(root, pdfHash, ".staging");
}

export function positionIndexPath(root: string): string {
  return joinVaultPath(root, "position-index.json");
}

export function queueDirectoryPath(root: string): string {
  return joinVaultPath(root, "queue");
}

export function queueRecordPath(root: string, annotationId: string): string {
  return joinVaultPath(queueDirectoryPath(root), `${annotationId}.json`);
}

export function analysisArtifactDirectory(root: string, pdfHash: string, annotationId: string): string {
  return joinVaultPath(annotationDirectory(root, pdfHash, annotationId), "analysis");
}
