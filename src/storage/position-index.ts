import type { AnnotationMetadata } from "../domain/annotation";
import { positionIndexPath } from "./vault-paths";
import type { VaultFileSystem } from "./write-plan";

export interface PositionIndexEntry {
  readonly annotationId: string;
  readonly pdfPath: string;
  readonly pdfHash: string;
  readonly page: number;
  readonly rects: AnnotationMetadata["source"]["rects"];
  readonly selectedText?: string;
  readonly textFingerprint?: string;
  readonly imageFingerprint?: string;
}

export interface PositionIndexSnapshot {
  readonly byAnnotationId: Record<string, PositionIndexEntry>;
  readonly byPdfHash: Record<string, readonly string[]>;
}

export class PositionIndex {
  private static readonly pendingWrites = new WeakMap<VaultFileSystem, Promise<unknown>>();

  constructor(private readonly fs: VaultFileSystem, private readonly annotationsRoot: string) {}

  async load(): Promise<PositionIndexSnapshot> {
    await PositionIndex.pendingWrites.get(this.fs);
    return this.readSnapshot();
  }

  private async readSnapshot(): Promise<PositionIndexSnapshot> {
    const path = positionIndexPath(this.annotationsRoot);
    if (!(await this.fs.exists(path))) {
      return { byAnnotationId: {}, byPdfHash: {} };
    }
    return JSON.parse(await this.fs.readText(path)) as PositionIndexSnapshot;
  }

  upsert(metadata: AnnotationMetadata): Promise<PositionIndexSnapshot> {
    return this.mutate(async () => {
      const snapshot = await this.readSnapshot();
      const entry = entryFromMetadata(metadata);
      const byAnnotationId = { ...snapshot.byAnnotationId, [metadata.annotationId]: entry };
      const existingPdfIds = snapshot.byPdfHash[metadata.source.pdfHash] ?? [];
      const byPdfHash = {
        ...snapshot.byPdfHash,
        [metadata.source.pdfHash]: [...new Set([...existingPdfIds, metadata.annotationId])]
      };
      const next = { byAnnotationId, byPdfHash };
      await this.persist(next);
      return next;
    });
  }

  remove(annotationId: string): Promise<void> {
    return this.mutate(async () => {
      const snapshot = await this.readSnapshot();
      const entry = this.findAnnotation(snapshot, annotationId);
      if (!entry) return;

      const byAnnotationId = { ...snapshot.byAnnotationId };
      const byPdfHash = { ...snapshot.byPdfHash };
      const remaining = byPdfHash[entry.pdfHash]?.filter((id) => id !== annotationId);
      delete byAnnotationId[annotationId];
      if (remaining?.length) {
        byPdfHash[entry.pdfHash] = remaining;
      } else {
        delete byPdfHash[entry.pdfHash];
      }
      await this.persist({ byAnnotationId, byPdfHash });
    });
  }

  async rebuildExact(metadataSet: readonly AnnotationMetadata[]): Promise<PositionIndexSnapshot> {
    const byAnnotationId: Record<string, PositionIndexEntry> = {};
    const byPdfHash: Record<string, string[]> = {};
    for (const metadata of metadataSet) {
      const entry = entryFromMetadata(metadata);
      byAnnotationId[metadata.annotationId] = entry;
      byPdfHash[metadata.source.pdfHash] = [...new Set([...(byPdfHash[metadata.source.pdfHash] ?? []), metadata.annotationId])];
    }
    const next = { byAnnotationId, byPdfHash };
    await this.mutate(() => this.persist(next));
    return next;
  }

  findAnnotation(snapshot: PositionIndexSnapshot, annotationId: string): PositionIndexEntry | undefined {
    return snapshot.byAnnotationId[annotationId];
  }

  findPdfAnnotations(snapshot: PositionIndexSnapshot, pdfHash: string): readonly PositionIndexEntry[] {
    return (snapshot.byPdfHash[pdfHash] ?? []).map((id) => snapshot.byAnnotationId[id]).filter((entry): entry is PositionIndexEntry => Boolean(entry));
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const write = (PositionIndex.pendingWrites.get(this.fs) ?? Promise.resolve()).then(operation);
    PositionIndex.pendingWrites.set(this.fs, write.catch(() => {}));
    return write;
  }

  private async persist(snapshot: PositionIndexSnapshot): Promise<void> {
    const path = positionIndexPath(this.annotationsRoot);
    const tmp = `${path}.tmp`;
    const backup = `${path}.bak`;
    await this.fs.writeText(tmp, `${JSON.stringify(snapshot, null, 2)}\n`);
    if (await this.fs.exists(path)) {
      if (await this.fs.exists(backup)) {
        await this.fs.remove(backup);
      }
      await this.fs.rename(path, backup);
      try {
        await this.fs.rename(tmp, path);
      } catch (error) {
        if (!(await this.fs.exists(path)) && await this.fs.exists(backup)) {
          await this.fs.rename(backup, path);
        }
        throw error;
      }
      if (await this.fs.exists(backup)) {
        await this.fs.remove(backup);
      }
      return;
    }
    await this.fs.rename(tmp, path);
  }
}

function entryFromMetadata(metadata: AnnotationMetadata): PositionIndexEntry {
  return {
    annotationId: metadata.annotationId,
    pdfPath: metadata.source.pdfPath,
    pdfHash: metadata.source.pdfHash,
    page: metadata.source.page,
    rects: metadata.source.rects,
    selectedText: metadata.source.selectedText,
    textFingerprint: metadata.source.textFingerprint,
    imageFingerprint: metadata.source.imageFingerprint
  };
}
