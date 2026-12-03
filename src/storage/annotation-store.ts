import type { AnnotationMetadata, AnnotationRecord } from "../domain/annotation";
import { assertAnnotationSource, createAnnotationId, createTextFingerprint, normalizeTextMark, sha256Hex } from "../domain/annotation";
import { AnalysisQueue } from "../queue/analysis-queue";
import { ArtifactWriter } from "./artifact-writer";
import { PositionIndex } from "./position-index";
import { annotationDirectory, joinVaultPath } from "./vault-paths";
import type { VaultFileSystem } from "./write-plan";

export interface CaptureAnnotationInput {
  readonly annotationsRoot: string;
  readonly source: AnnotationMetadata["source"];
  readonly textMark?: AnnotationMetadata["textMark"];
  readonly colorOverride?: AnnotationMetadata["colorOverride"];
  readonly annotationCreatedAt: string;
  readonly annotationMarkdown: string;
  readonly capturePng: Uint8Array;
}

export class AnnotationStore {
  private readonly writer: ArtifactWriter;
  private readonly index: PositionIndex;

  constructor(private readonly fs: VaultFileSystem, private readonly annotationsRoot: string) {
    this.writer = new ArtifactWriter(fs);
    this.index = new PositionIndex(fs, annotationsRoot);
  }

  async setAnnotationColor(annotationId: string, color: string): Promise<AnnotationMetadata> {
    const queue = new AnalysisQueue(this.fs, this.annotationsRoot);
    return queue.withAnnotationMutation(annotationId, async () => {
      const entry = this.index.findAnnotation(await this.index.load(), annotationId);
      if (!entry || !/^ann-[0-9a-f]{24}$/.test(annotationId) || !/^[\w-]+$/.test(entry.pdfHash)) {
        throw new Error("Invalid annotation path");
      }
      const path = joinVaultPath(annotationDirectory(this.annotationsRoot, entry.pdfHash, annotationId), "metadata.json");
      const colorOverride = normalizeTextMark({ color }).color;
      const updated = await this.fs.processText(path, (content) => {
        const metadata = JSON.parse(content) as AnnotationMetadata;
        return `${JSON.stringify({ ...metadata, colorOverride }, null, 2)}\n`;
      });
      return JSON.parse(updated) as AnnotationMetadata;
    });
  }

  async deleteAnnotation(annotationId: string): Promise<void> {
    if (!/^ann-[0-9a-f]{24}$/.test(annotationId)) {
      throw new Error("Invalid annotation ID");
    }
    const queue = new AnalysisQueue(this.fs, this.annotationsRoot);
    await queue.delete(annotationId, async () => {
      const entry = this.index.findAnnotation(await this.index.load(), annotationId);
      if (!entry) return;
      if (!/^[\w-]+$/.test(entry.pdfHash)) {
        throw new Error("Invalid annotation path");
      }

      const directory = annotationDirectory(this.annotationsRoot, entry.pdfHash, annotationId);
      const archived = joinVaultPath(this.annotationsRoot, entry.pdfHash, `.deleted-${annotationId}`);
      if (await this.fs.exists(archived)) {
        throw new Error("This annotation already has a deleted copy");
      }
      // Move the whole bundle outside the active recovery scan so deletion can be recovered manually.
      await this.fs.rename(directory, archived);
      try {
        await this.index.remove(annotationId);
      } catch (error) {
        await this.fs.rename(archived, directory);
        throw error;
      }
    });
  }

  async commitRawAnnotation(input: Omit<CaptureAnnotationInput, "annotationsRoot">): Promise<AnnotationRecord> {
    assertAnnotationSource(input.source);
    const source = await sourceWithDerivedTextFingerprint(input.source);
    const captureSha256 = await sha256Hex(input.capturePng);
    const annotationId = await createAnnotationId({
      source,
      annotationCreatedAt: input.annotationCreatedAt,
      captureSha256
    });
    const committed = await this.writer.commitRawBundle({
      annotationsRoot: this.annotationsRoot,
      pdfHash: source.pdfHash,
      annotationId,
      annotationMarkdown: input.annotationMarkdown,
      capturePng: input.capturePng,
      metadata: {
        annotationId,
        source,
        textMark: input.textMark,
        colorOverride: input.colorOverride,
        annotationCreatedAt: input.annotationCreatedAt,
        status: "PERSISTED"
      }
    });
    await this.index.upsert(committed.metadata);
    return {
      ...committed.metadata,
      annotationMarkdown: input.annotationMarkdown
    };
  }
}

async function sourceWithDerivedTextFingerprint(source: AnnotationMetadata["source"]): Promise<AnnotationMetadata["source"]> {
  if (source.type !== "text" || source.textFingerprint?.trim()) {
    return source;
  }
  return {
    ...source,
    textFingerprint: await createTextFingerprint(source.selectedText ?? "")
  };
}
