import type { AnnotationMetadata } from "../domain/annotation";
import { AnalysisQueue } from "../queue/analysis-queue";
import { annotationDirectory, annotationStagingDirectory, joinVaultPath, queueDirectoryPath } from "./vault-paths";
import { PositionIndex } from "./position-index";
import type { VaultFileSystem } from "./write-plan";

export interface RecoveryReport {
  readonly resetAnalyzing: readonly string[];
  readonly synthesizedQueueRecords: readonly string[];
  readonly removedInvalidQueueRecords: readonly string[];
  readonly promotedStagingDirectories: readonly string[];
  readonly cleanedStagingDirectories: readonly string[];
}

export class RecoveryStore {
  private readonly queue: AnalysisQueue;
  private readonly index: PositionIndex;

  constructor(private readonly fs: VaultFileSystem, private readonly annotationsRoot: string) {
    this.queue = new AnalysisQueue(fs, annotationsRoot);
    this.index = new PositionIndex(fs, annotationsRoot);
  }

  async recover(now: string): Promise<RecoveryReport> {
    const reset = await this.queue.resetExpiredAnalyzing(now);
    const { promoted, cleaned } = await this.reconcileStagingDirectories();
    const removedInvalidQueueRecords = await this.removeQueueRecordsWithoutCompleteRawBundle();
    const completeRawMetadata = await this.findCompleteRawMetadata();
    await this.index.rebuildExact(completeRawMetadata);
    const synthesizedQueueRecords = await this.synthesizeMissingQueueRecords(now, completeRawMetadata);
    return {
      resetAnalyzing: reset.map((record) => record.annotationId),
      synthesizedQueueRecords,
      removedInvalidQueueRecords,
      promotedStagingDirectories: promoted,
      cleanedStagingDirectories: cleaned
    };
  }

  private async reconcileStagingDirectories(): Promise<{ readonly promoted: readonly string[]; readonly cleaned: readonly string[] }> {
    const promoted: string[] = [];
    const cleaned: string[] = [];
    if (!(await this.fs.exists(this.annotationsRoot))) {
      return { promoted, cleaned };
    }
    for (const pdfDir of await this.list(this.annotationsRoot)) {
      if (pdfDir === queueDirectoryPath(this.annotationsRoot)) {
        continue;
      }
      const pdfHash = pdfDir.split("/").at(-1);
      if (!pdfHash) {
        continue;
      }
      const staging = annotationStagingDirectory(this.annotationsRoot, pdfHash);
      if (await this.fs.exists(staging)) {
        for (const stagedDir of await this.list(staging)) {
          const metadata = await this.readCompleteStagedMetadata(stagedDir);
          if (!metadata) {
            await this.fs.remove(stagedDir);
            cleaned.push(stagedDir);
            continue;
          }
          const finalDir = annotationDirectory(this.annotationsRoot, metadata.source.pdfHash, metadata.annotationId);
          if (await this.fs.exists(finalDir)) {
            await this.fs.remove(stagedDir);
            cleaned.push(stagedDir);
            continue;
          }
          await this.fs.rename(stagedDir, finalDir);
          promoted.push(stagedDir);
        }
      }
    }
    return { promoted, cleaned };
  }

  private async removeQueueRecordsWithoutCompleteRawBundle(): Promise<readonly string[]> {
    const removed: string[] = [];
    for (const record of await this.queue.list()) {
      if (await this.hasCompleteRawBundle(record.pdfHash, record.annotationId)) {
        continue;
      }
      await this.queue.delete(record.annotationId);
      removed.push(record.annotationId);
    }
    return removed;
  }

  private async synthesizeMissingQueueRecords(now: string, completeRawMetadata: readonly AnnotationMetadata[]): Promise<readonly string[]> {
    const synthesized: string[] = [];
    for (const metadata of completeRawMetadata) {
      if (await this.queue.load(metadata.annotationId)) {
        continue;
      }
      const result = await this.queue.enqueue(metadata, now);
      if (result.enqueued) {
        synthesized.push(metadata.annotationId);
      }
    }
    return synthesized;
  }

  private async findCompleteRawMetadata(): Promise<readonly AnnotationMetadata[]> {
    const metadata: AnnotationMetadata[] = [];
    if (!(await this.fs.exists(this.annotationsRoot))) {
      return metadata;
    }
    for (const pdfDir of await this.list(this.annotationsRoot)) {
      if (pdfDir === queueDirectoryPath(this.annotationsRoot)) {
        continue;
      }
      const annotationsDir = joinVaultPath(pdfDir, "annotations");
      if (!(await this.fs.exists(annotationsDir))) {
        continue;
      }
      for (const annotationDir of await this.list(annotationsDir)) {
        const metadataPath = joinVaultPath(annotationDir, "metadata.json");
        if (!(await this.fs.exists(metadataPath))) {
          continue;
        }
        const parsed = JSON.parse(await this.fs.readText(metadataPath)) as AnnotationMetadata;
        if (await this.isCompleteRawMetadata(parsed)) {
          metadata.push(parsed);
        }
      }
    }
    return metadata;
  }

  private async hasCompleteRawBundle(pdfHash: string, annotationId: string): Promise<boolean> {
    const dir = annotationDirectory(this.annotationsRoot, pdfHash, annotationId);
    const metadataPath = joinVaultPath(dir, "metadata.json");
    if (!(await this.fs.exists(metadataPath))) {
      return false;
    }
    return this.isCompleteRawMetadata(JSON.parse(await this.fs.readText(metadataPath)) as AnnotationMetadata);
  }

  private async isCompleteRawMetadata(metadata: AnnotationMetadata): Promise<boolean> {
    if (metadata.status !== "PERSISTED") {
      return false;
    }
    return (await this.fs.exists(metadata.artifact.rawMarkdown))
      && (await this.fs.exists(metadata.artifact.metadata))
      && (await this.fs.exists(metadata.artifact.capture));
  }

  private async readCompleteStagedMetadata(stagedDir: string): Promise<AnnotationMetadata | null> {
    const metadataPath = joinVaultPath(stagedDir, "metadata.json");
    if (!(await this.fs.exists(metadataPath))) {
      return null;
    }
    try {
      const metadata = JSON.parse(await this.fs.readText(metadataPath)) as AnnotationMetadata;
      const finalDir = annotationDirectory(this.annotationsRoot, metadata.source.pdfHash, metadata.annotationId);
      if (
        metadata.status !== "PERSISTED"
        || metadata.artifact.rawMarkdown !== joinVaultPath(finalDir, "annotation.md")
        || metadata.artifact.metadata !== joinVaultPath(finalDir, "metadata.json")
        || metadata.artifact.capture !== joinVaultPath(finalDir, "capture.png")
      ) {
        return null;
      }
      const stagedRawMarkdown = joinVaultPath(stagedDir, "annotation.md");
      const stagedCapture = joinVaultPath(stagedDir, "capture.png");
      if ((await this.fs.exists(stagedRawMarkdown)) && (await this.fs.exists(stagedCapture))) {
        return metadata;
      }
    } catch {
      return null;
    }
    return null;
  }

  private async list(path: string): Promise<readonly string[]> {
    if (!this.fs.list) {
      throw new Error("vault filesystem list support is required for recovery");
    }
    return this.fs.list(path);
  }
}
