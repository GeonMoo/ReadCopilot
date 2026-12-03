import { createAnalysisRunId, type AnalysisRunId } from "../domain/analysis-run";
import type { AnnotationMetadata } from "../domain/annotation";
import type { VaultFileSystem } from "../storage/write-plan";
import { persistedQueueRecord, type AnalysisQueueRecord } from "./queue-record";
import { QueuePersistence } from "./queue-persistence";

export interface EnqueueResult {
  readonly record: AnalysisQueueRecord;
  readonly enqueued: boolean;
  readonly suppressed: boolean;
}

export interface AnalysisArtifactCommitInput {
  readonly annotationId: string;
  readonly analysisRunId: AnalysisRunId;
  readonly analysisCreatedAt: string;
}

export class AnalysisQueue {
  // Concurrency boundary: one Obsidian plugin process owns queue mutations for a vault.
  // All per-annotation state transitions and analysis artifact CAS commits serialize here.
  private static readonly locks = new Map<string, Promise<void>>();
  private readonly persistence: QueuePersistence;

  constructor(private readonly fs: VaultFileSystem, private readonly annotationsRoot: string) {
    this.persistence = new QueuePersistence(fs, annotationsRoot);
  }

  async recordPersisted(metadata: AnnotationMetadata, createdAt: string): Promise<AnalysisQueueRecord> {
    return this.withAnnotationMutation(metadata.annotationId, async () => this.recordPersistedUnlocked(metadata, createdAt));
  }

  async enqueue(metadata: AnnotationMetadata, runCreatedAt: string, readingTrailId?: string): Promise<EnqueueResult> {
    return this.withAnnotationMutation(metadata.annotationId, async () => {
      await this.recordPersistedUnlocked(metadata, runCreatedAt);
      const existing = await this.requireUnlocked(metadata.annotationId);
      const analysisRunId = await createAnalysisRunId(metadata.annotationId, runCreatedAt);
      if (existing.analysisRunCreatedAt && existing.analysisRunCreatedAt >= runCreatedAt) {
        return { record: existing, enqueued: false, suppressed: true };
      }
      const next: AnalysisQueueRecord = {
        ...existing,
        status: "QUEUED",
        analysisRunId,
        analysisRunCreatedAt: runCreatedAt,
        readingTrailId,
        lease: undefined,
        analysisCreatedAt: undefined,
        analysisError: undefined,
        updatedAt: runCreatedAt
      };
      await this.persistence.save(next);
      return { record: next, enqueued: true, suppressed: false };
    });
  }

  async acquire(annotationId: string, ownerId: string, acquiredAt: string, leaseExpiresAt: string): Promise<AnalysisQueueRecord> {
    return this.withAnnotationMutation(annotationId, async () => {
      const existing = await this.requireUnlocked(annotationId);
      if (existing.status !== "QUEUED" || !existing.analysisRunId) {
        throw new Error("only QUEUED records with analysis_run_id can be acquired");
      }
      const next: AnalysisQueueRecord = {
        ...existing,
        status: "ANALYZING",
        analysisError: undefined,
        lease: {
          ownerId,
          acquiredAt,
          expiresAt: leaseExpiresAt
        },
        updatedAt: acquiredAt
      };
      await this.persistence.save(next);
      return next;
    });
  }

  async complete(annotationId: string, analysisRunId: AnalysisRunId, analysisCreatedAt: string): Promise<AnalysisQueueRecord> {
    return this.withAnnotationMutation(annotationId, async () => this.completeUnlocked(annotationId, analysisRunId, analysisCreatedAt));
  }

  async requeueCurrent(annotationId: string, analysisRunId: AnalysisRunId, updatedAt: string, analysisError?: string): Promise<AnalysisQueueRecord | null> {
    return this.withAnnotationMutation(annotationId, async () => {
      const existing = await this.persistence.load(annotationId);
      if (existing?.status !== "ANALYZING" || existing.analysisRunId !== analysisRunId) {
        return null;
      }
      const next: AnalysisQueueRecord = {
        ...existing,
        status: "QUEUED",
        lease: undefined,
        analysisError,
        updatedAt
      };
      await this.persistence.save(next);
      return next;
    });
  }

  async commitCurrentAnalysis<T>(input: AnalysisArtifactCommitInput, commitArtifacts: (record: AnalysisQueueRecord) => Promise<T>): Promise<{ readonly record: AnalysisQueueRecord; readonly artifacts: T }> {
    return this.withAnnotationMutation(input.annotationId, async () => {
      const existing = await this.requireCurrentAnalyzingUnlocked(input.annotationId, input.analysisRunId);
      const artifacts = await commitArtifacts(existing);
      const next = await this.completeUnlocked(input.annotationId, input.analysisRunId, input.analysisCreatedAt);
      return { record: next, artifacts };
    });
  }

  async resetExpiredAnalyzing(now: string): Promise<readonly AnalysisQueueRecord[]> {
    const reset: AnalysisQueueRecord[] = [];
    for (const record of await this.list()) {
      const next = await this.withAnnotationMutation(record.annotationId, async () => {
        const current = await this.persistence.load(record.annotationId);
        if (current?.status !== "ANALYZING") {
          return null;
        }
        if (current.lease && current.lease.expiresAt > now) {
          return null;
        }
        const queued: AnalysisQueueRecord = {
          ...current,
          status: "QUEUED",
          lease: undefined,
          updatedAt: now
        };
        await this.persistence.save(queued);
        return queued;
      });
      if (next) {
        reset.push(next);
      }
    }
    return reset;
  }

  async load(annotationId: string): Promise<AnalysisQueueRecord | null> {
    return this.withAnnotationMutation(annotationId, () => this.persistence.load(annotationId));
  }

  async delete(annotationId: string, archiveAnnotation?: () => Promise<void>): Promise<void> {
    await this.withAnnotationMutation(annotationId, async () => {
      await archiveAnnotation?.();
      await this.persistence.delete(annotationId);
    });
  }

  async list(): Promise<readonly AnalysisQueueRecord[]> {
    return this.persistence.list((annotationId) => this.load(annotationId));
  }

  private async recordPersistedUnlocked(metadata: AnnotationMetadata, createdAt: string): Promise<AnalysisQueueRecord> {
    await this.assertRawBundleComplete(metadata);
    const existing = await this.persistence.load(metadata.annotationId);
    if (existing) {
      return existing;
    }
    const record = persistedQueueRecord(metadata, createdAt);
    await this.persistence.save(record);
    return record;
  }

  private async completeUnlocked(annotationId: string, analysisRunId: AnalysisRunId, analysisCreatedAt: string): Promise<AnalysisQueueRecord> {
    const existing = await this.requireCurrentAnalyzingUnlocked(annotationId, analysisRunId);
    const next: AnalysisQueueRecord = {
      ...existing,
      status: "COMPLETED",
      lease: undefined,
      analysisCreatedAt,
      updatedAt: analysisCreatedAt
    };
    await this.persistence.save(next);
    return next;
  }

  private async requireCurrentAnalyzingUnlocked(annotationId: string, analysisRunId: AnalysisRunId): Promise<AnalysisQueueRecord> {
    const existing = await this.requireUnlocked(annotationId);
    if (existing.status !== "ANALYZING") {
      throw new Error("only ANALYZING records can complete");
    }
    if (existing.analysisRunId !== analysisRunId) {
      throw new Error("stale analysis result rejected");
    }
    return existing;
  }

  private async requireUnlocked(annotationId: string): Promise<AnalysisQueueRecord> {
    const record = await this.persistence.load(annotationId);
    if (!record) {
      throw new Error(`queue record not found: ${annotationId}`);
    }
    return record;
  }

  private async assertRawBundleComplete(metadata: AnnotationMetadata): Promise<void> {
    if (metadata.status !== "PERSISTED") {
      throw new Error("raw annotation must be PERSISTED before enqueue");
    }
    for (const path of [metadata.artifact.rawMarkdown, metadata.artifact.metadata, metadata.artifact.capture]) {
      if (!(await this.fs.exists(path))) {
        throw new Error(`raw artifact missing before enqueue: ${path}`);
      }
    }
  }

  withAnnotationMutation<T>(annotationId: string, operation: () => Promise<T>): Promise<T> {
    return AnalysisQueue.withRecordLock(`${this.annotationsRoot}:${annotationId}`, operation);
  }

  private static async withRecordLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = AnalysisQueue.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stored = previous.then(() => current, () => current);
    AnalysisQueue.locks.set(key, stored);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (AnalysisQueue.locks.get(key) === stored) {
        AnalysisQueue.locks.delete(key);
      }
    }
  }
}
