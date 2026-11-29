import { describe, expect, it } from "vitest";
import type { AnalysisQueueRecord } from "../../src/queue/queue-record";
import { QueuePersistence } from "../../src/queue/queue-persistence";
import { AnalysisQueue } from "../../src/queue/analysis-queue";
import { AnalysisArtifactWriter } from "../../src/analysis/analysis-writer";
import { RecoveryStore } from "../../src/storage/recovery-store";
import { analysisArtifactDirectory, annotationDirectory, annotationStagingDirectory, joinVaultPath, queueRecordPath } from "../../src/storage/vault-paths";
import { createPdfHash } from "../../src/domain/annotation";
import { createAnalysisRunId } from "../../src/domain/analysis-run";
import type { AnnotationMetadata } from "../../src/domain/annotation";
import { AnnotationStore } from "../../src/storage/annotation-store";
import { PositionIndex } from "../../src/storage/position-index";
import { ContextSelector } from "../../src/analysis/context-selector";
import { PdfWorkbenchController } from "../../src/views/pdf-workbench-controller";
import { DEFAULT_SETTINGS } from "../../src/settings/plugin-settings";
import type { ViewportTransform } from "../../src/domain/coordinates";
import type { PdfCaptureSelection, PdfDocumentSource, PdfPageDescriptor, PdfSurfaceAdapter } from "../../src/integration/pdf/pdf-surface-adapter";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

describe("analysis queue and recovery", () => {
  it("persists the durable transition path from PERSISTED to QUEUED to ANALYZING to COMPLETED", async () => {
    const fs = new InMemoryVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const queue = new AnalysisQueue(fs, "PDF Notes");

    const persisted = await queue.recordPersisted(metadata, "2026-08-11T14:00:01.000Z");
    expect(persisted.status).toBe("PERSISTED");
    expect(persisted.analysisRunId).toBeUndefined();

    const queued = await queue.enqueue(metadata, "2026-08-11T14:00:02.000Z");
    expect(queued.record.status).toBe("QUEUED");
    expect(queued.record.analysisRunId).toBe(await createAnalysisRunId(metadata.annotationId, "2026-08-11T14:00:02.000Z"));

    const analyzing = await queue.acquire(metadata.annotationId, "worker-1", "2026-08-11T14:00:03.000Z", "2026-08-11T14:05:03.000Z");
    expect(analyzing.status).toBe("ANALYZING");
    expect(analyzing.lease?.ownerId).toBe("worker-1");

    const completed = await queue.complete(metadata.annotationId, analyzing.analysisRunId!, "2026-08-11T14:00:04.000Z");
    expect(completed.status).toBe("COMPLETED");
    expect(completed.lease).toBeUndefined();
    expect(JSON.parse(await fs.readText(queueRecordPath("PDF Notes", metadata.annotationId))).status).toBe("COMPLETED");
  });

  it("enforces transition preconditions before queueing or completing", async () => {
    const fs = new InMemoryVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const createdMetadata: AnnotationMetadata = { ...metadata, status: "CREATED" };

    await expect(queue.enqueue(createdMetadata, "2026-08-11T14:00:02.000Z")).rejects.toThrow("PERSISTED");
    await fs.remove(metadata.artifact.capture);
    await expect(queue.enqueue(metadata, "2026-08-11T14:00:02.000Z")).rejects.toThrow("raw artifact missing");

    const fs2 = new InMemoryVaultFileSystem();
    const metadata2 = await persistedRawAnnotation(fs2);
    const queue2 = new AnalysisQueue(fs2, "PDF Notes");
    await queue2.recordPersisted(metadata2, "2026-08-11T14:00:01.000Z");
    await expect(queue2.acquire(metadata2.annotationId, "worker-1", "2026-08-11T14:00:03.000Z", "2026-08-11T14:05:03.000Z"))
      .rejects.toThrow("only QUEUED");
    await expect(queue2.complete(metadata2.annotationId, "run-missing", "2026-08-11T14:00:04.000Z"))
      .rejects.toThrow("only ANALYZING");
  });

  it("keeps queue records atomic when first write or replace promotion fails", async () => {
    const fs = new FailingQueuePromotionVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const persistence = new QueuePersistence(fs, "PDF Notes");
    const initial: AnalysisQueueRecord = {
      annotationId: metadata.annotationId,
      pdfHash: metadata.source.pdfHash,
      annotationCreatedAt: metadata.annotationCreatedAt,
      status: "PERSISTED",
      createdAt: "2026-08-11T14:00:01.000Z",
      updatedAt: "2026-08-11T14:00:01.000Z"
    };

    fs.failNextQueuePromotion();
    await expect(persistence.save(initial)).rejects.toThrow("simulated queue promotion failure");
    expect(await persistence.load(metadata.annotationId)).toBeNull();
    expect((await persistence.list()).map((record) => record.annotationId)).toEqual([]);

    await persistence.save(initial);
    const replacement: AnalysisQueueRecord = {
      ...initial,
      status: "QUEUED",
      analysisRunId: await createAnalysisRunId(metadata.annotationId, "2026-08-11T14:00:02.000Z"),
      analysisRunCreatedAt: "2026-08-11T14:00:02.000Z",
      updatedAt: "2026-08-11T14:00:02.000Z"
    };
    fs.failNextQueuePromotion();
    await expect(persistence.save(replacement)).rejects.toThrow("simulated queue promotion failure");
    expect(await persistence.load(metadata.annotationId)).toEqual(initial);
  });

  it("suppresses live or newer duplicates and uses analysis_run_id as the completion CAS key", async () => {
    const fs = new InMemoryVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const queue = new AnalysisQueue(fs, "PDF Notes");

    const first = await queue.enqueue(metadata, "2026-08-11T14:00:02.000Z");
    expect(first.enqueued).toBe(true);

    const older = await queue.enqueue(metadata, "2026-08-11T14:00:01.000Z");
    expect(older.suppressed).toBe(true);
    expect(older.record.analysisRunId).toBe(first.record.analysisRunId);

    const live = await queue.acquire(metadata.annotationId, "worker-1", "2026-08-11T14:00:03.000Z", "2026-08-11T14:05:03.000Z");
    await expect(queue.complete(metadata.annotationId, "run-stale", "2026-08-11T14:00:04.000Z"))
      .rejects.toThrow("stale analysis result rejected");

    const completed = await queue.complete(metadata.annotationId, live.analysisRunId!, "2026-08-11T14:00:05.000Z");
    expect(completed.status).toBe("COMPLETED");

    const newer = await queue.enqueue(metadata, "2026-08-11T14:10:00.000Z");
    expect(newer.enqueued).toBe(true);
    expect(newer.record.status).toBe("QUEUED");
    expect(newer.record.analysisRunId).not.toBe(first.record.analysisRunId);

    const newerAnalyzing = await queue.acquire(metadata.annotationId, "worker-2", "2026-08-11T14:10:01.000Z", "2026-08-11T14:15:01.000Z");
    await expect(queue.complete(metadata.annotationId, live.analysisRunId!, "2026-08-11T14:10:02.000Z"))
      .rejects.toThrow("stale analysis result rejected");
    expect((await queue.complete(metadata.annotationId, newerAnalyzing.analysisRunId!, "2026-08-11T14:10:03.000Z")).analysisRunId)
      .toBe(newer.record.analysisRunId);
  });

  it("serializes concurrent acquire calls so only one worker wins within the plugin process", async () => {
    const fs = new SlowQueueWriteVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const queue = new AnalysisQueue(fs, "PDF Notes");
    await queue.enqueue(metadata, "2026-08-11T14:00:02.000Z");

    const results = await Promise.allSettled([
      queue.acquire(metadata.annotationId, "worker-1", "2026-08-11T14:00:03.000Z", "2026-08-11T14:05:03.000Z"),
      queue.acquire(metadata.annotationId, "worker-2", "2026-08-11T14:00:03.001Z", "2026-08-11T14:05:03.001Z")
    ]);

    const winners = results.filter((result): result is PromiseFulfilledResult<AnalysisQueueRecord> => result.status === "fulfilled");
    const losers = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].reason.message).toContain("only QUEUED");
    expect((await queue.load(metadata.annotationId))?.lease?.ownerId).toBe(winners[0].value.lease?.ownerId);
  });

  it("reconciles canonical queue records after tmp/bak crash states", async () => {
    const fs = new InMemoryVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const persistence = new QueuePersistence(fs, "PDF Notes");
    const path = queueRecordPath("PDF Notes", metadata.annotationId);
    const initial: AnalysisQueueRecord = {
      annotationId: metadata.annotationId,
      pdfHash: metadata.source.pdfHash,
      annotationCreatedAt: metadata.annotationCreatedAt,
      status: "PERSISTED",
      createdAt: "2026-08-11T14:00:01.000Z",
      updatedAt: "2026-08-11T14:00:01.000Z"
    };
    const queued: AnalysisQueueRecord = {
      ...initial,
      status: "QUEUED",
      analysisRunId: await createAnalysisRunId(metadata.annotationId, "2026-08-11T14:00:02.000Z"),
      analysisRunCreatedAt: "2026-08-11T14:00:02.000Z",
      updatedAt: "2026-08-11T14:00:02.000Z"
    };

    await persistence.save(initial);
    await fs.rename(path, `${path}.bak`);
    await fs.writeText(`${path}.tmp`, `${JSON.stringify(queued, null, 2)}\n`);
    expect(await persistence.load(metadata.annotationId)).toEqual(queued);
    expect(JSON.parse(await fs.readText(path))).toEqual(queued);
    expect(await fs.exists(`${path}.tmp`)).toBe(false);
    expect(await fs.exists(`${path}.bak`)).toBe(false);

    const completed: AnalysisQueueRecord = {
      ...queued,
      status: "COMPLETED",
      analysisCreatedAt: "2026-08-11T14:00:04.000Z",
      updatedAt: "2026-08-11T14:00:04.000Z"
    };
    await fs.writeText(path, `${JSON.stringify(completed, null, 2)}\n`);
    await fs.writeText(`${path}.bak`, `${JSON.stringify(queued, null, 2)}\n`);
    expect((await persistence.list()).map((record) => record.status)).toEqual(["COMPLETED"]);
    expect(await fs.exists(`${path}.bak`)).toBe(false);

    await fs.remove(path);
    await fs.writeText(`${path}.tmp`, `${JSON.stringify(queued, null, 2)}\n`);
    expect(await persistence.load(metadata.annotationId)).toBeNull();
    expect(await fs.exists(`${path}.tmp`)).toBe(false);
  });

  it("resets expired or missing ANALYZING leases to QUEUED on restart", async () => {
    const fs = new InMemoryVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const active = await queue.enqueue(metadata, "2026-08-11T14:00:02.000Z");
    await queue.acquire(metadata.annotationId, "worker-1", "2026-08-11T14:00:03.000Z", "2026-08-11T14:05:03.000Z");
    expect(await queue.resetExpiredAnalyzing("2026-08-11T14:04:00.000Z")).toEqual([]);
    const expired = await queue.resetExpiredAnalyzing("2026-08-11T14:06:00.000Z");
    expect(expired.map((record) => record.annotationId)).toEqual([metadata.annotationId]);

    const metadata2 = await persistedRawAnnotation(fs, "second");
    const persistence = new QueuePersistence(fs, "PDF Notes");
    await persistence.save({
      annotationId: metadata2.annotationId,
      pdfHash: metadata2.source.pdfHash,
      annotationCreatedAt: metadata2.annotationCreatedAt,
      status: "ANALYZING",
      analysisRunId: active.record.analysisRunId,
      analysisRunCreatedAt: "2026-08-11T14:00:02.000Z",
      createdAt: "2026-08-11T14:00:02.000Z",
      updatedAt: "2026-08-11T14:00:03.000Z"
    });
    const missingLeaseReset = await queue.resetExpiredAnalyzing("2026-08-11T14:06:00.000Z");
    expect(missingLeaseReset.map((record) => record.annotationId)).toEqual([metadata2.annotationId]);
  });

  it("reconciles raw bundles and queue records while cleaning staged partials", async () => {
    const fs = new InMemoryVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    await fs.mkdir(`PDF Notes/${metadata.source.pdfHash}/.staging/partial`);
    await fs.writeText(`PDF Notes/${metadata.source.pdfHash}/.staging/partial/metadata.json`, "{}");

    const recovery = new RecoveryStore(fs, "PDF Notes");
    const report = await recovery.recover("2026-08-11T14:30:00.000Z");
    expect(report.cleanedStagingDirectories).toEqual([`PDF Notes/${metadata.source.pdfHash}/.staging/partial`]);
    expect(report.synthesizedQueueRecords).toEqual([metadata.annotationId]);

    const queue = new AnalysisQueue(fs, "PDF Notes");
    expect((await queue.load(metadata.annotationId))?.status).toBe("QUEUED");
    expect([...fs.snapshot().keys()].some((path) => path.includes("/.staging/partial"))).toBe(false);

    await fs.remove(metadata.artifact.capture);
    const secondReport = await recovery.recover("2026-08-11T14:31:00.000Z");
    expect(secondReport.removedInvalidQueueRecords).toEqual([metadata.annotationId]);
    expect(await queue.load(metadata.annotationId)).toBeNull();
  });

  it("promotes complete staged raw bundles and cleans incomplete staged bundles during recovery", async () => {
    const fs = new InMemoryVaultFileSystem();
    const complete = await persistedRawAnnotation(fs, "complete-stage");
    const incomplete = await persistedRawAnnotation(fs, "incomplete-stage");
    const completeFinal = `PDF Notes/${complete.source.pdfHash}/annotations/${complete.annotationId}`;
    const incompleteFinal = `PDF Notes/${incomplete.source.pdfHash}/annotations/${incomplete.annotationId}`;
    const completeStaged = joinVaultPath(annotationStagingDirectory("PDF Notes", complete.source.pdfHash), `${complete.annotationId}-crash`);
    const incompleteStaged = joinVaultPath(annotationStagingDirectory("PDF Notes", incomplete.source.pdfHash), `${incomplete.annotationId}-crash`);
    await fs.rename(completeFinal, completeStaged);
    await fs.rename(incompleteFinal, incompleteStaged);
    await fs.remove(joinVaultPath(incompleteStaged, "capture.png"));

    const recovery = new RecoveryStore(fs, "PDF Notes");
    const report = await recovery.recover("2026-08-11T14:30:00.000Z");

    expect(report.promotedStagingDirectories).toEqual([completeStaged]);
    expect(report.cleanedStagingDirectories).toEqual([incompleteStaged]);
    expect(await fs.exists(completeFinal)).toBe(true);
    expect(await fs.exists(joinVaultPath(completeFinal, "metadata.json"))).toBe(true);
    expect(await fs.exists(incompleteFinal)).toBe(false);
    expect(await fs.exists(incompleteStaged)).toBe(false);
  });

  it("rebuilds the position index from complete raw bundles, including a promoted staged bundle, before queue synthesis", async () => {
    const fs = new FailingIndexAfterRawCommitVaultFileSystem();
    fs.failNextIndexPromotion();
    await expect(persistedRawAnnotation(fs, "crash-after-bundle")).rejects.toThrow("simulated crash after raw bundle commit before index update");
    const committed = await readOnlyCompleteMetadata(fs, "crash-after-bundle");
    const staged = await persistedRawAnnotation(fs, "promoted-stage");
    const committedFinal = `PDF Notes/${committed.source.pdfHash}/annotations/${committed.annotationId}`;
    const stagedFinal = `PDF Notes/${staged.source.pdfHash}/annotations/${staged.annotationId}`;
    const stagedCrash = joinVaultPath(annotationStagingDirectory("PDF Notes", staged.source.pdfHash), `${staged.annotationId}-crash`);
    await fs.rename(stagedFinal, stagedCrash);
    await fs.remove("PDF Notes/position-index.json");

    const recovery = new RecoveryStore(fs, "PDF Notes");
    const report = await recovery.recover("2026-08-11T14:30:00.000Z");

    const index = new PositionIndex(fs, "PDF Notes");
    const snapshot = await index.load();
    expect(report.promotedStagingDirectories).toEqual([stagedCrash]);
    expect(report.synthesizedQueueRecords).toEqual([committed.annotationId, staged.annotationId]);
    expect(index.findAnnotation(snapshot, committed.annotationId)?.pdfHash).toBe(committed.source.pdfHash);
    expect(index.findAnnotation(snapshot, staged.annotationId)?.pdfHash).toBe(staged.source.pdfHash);
    expect(await fs.exists(committedFinal)).toBe(true);
    expect(await fs.exists(stagedFinal)).toBe(true);

    const selector = new ContextSelector(fs, "PDF Notes");
    const context = await selector.select({
      annotationId: committed.annotationId,
      pdfHash: committed.source.pdfHash,
      profileNotePath: "profile.md"
    });
    expect(context.payload.currentAnnotation.annotationId).toBe(committed.annotationId);

    const controller = new PdfWorkbenchController({
      fs,
      settings: DEFAULT_SETTINGS,
      surface: new RecoveryFakeSurface(committed.source.pdfHash)
    });
    await controller.setCurrentPdf(committed.source.pdfHash);
    expect(controller.getState().annotations.map((annotation) => annotation.annotationId)).toEqual([committed.annotationId]);
    expect((await new AnalysisQueue(fs, "PDF Notes").load(committed.annotationId))?.status).toBe("QUEUED");
  });

  it("exactly replaces stale position index entries for deleted, incomplete, and ghost raw bundles during recovery", async () => {
    const fs = new InMemoryVaultFileSystem();
    const pdfHash = await createPdfHash("same pdf stale index rebuild");
    const survivor = await persistedRawAnnotationForPdf(fs, pdfHash, "survivor", 1);
    const samePdfContext = await persistedRawAnnotationForPdf(fs, pdfHash, "same-pdf-context", 2);
    const deleted = await persistedRawAnnotationForPdf(fs, pdfHash, "deleted", 3);
    const partial = await persistedRawAnnotationForPdf(fs, pdfHash, "partial", 4);
    const ghostId = "ann-ghost-index-only";
    const index = new PositionIndex(fs, "PDF Notes");
    await index.upsert({
      ...survivor,
      annotationId: ghostId,
      source: {
        ...survivor.source,
        page: 5,
        selectedText: "ghost index only"
      },
      artifact: {
        rawMarkdown: `PDF Notes/${pdfHash}/annotations/${ghostId}/annotation.md`,
        metadata: `PDF Notes/${pdfHash}/annotations/${ghostId}/metadata.json`,
        capture: `PDF Notes/${pdfHash}/annotations/${ghostId}/capture.png`
      }
    });
    await fs.remove(annotationDirectory("PDF Notes", deleted.source.pdfHash, deleted.annotationId));
    await fs.remove(partial.artifact.capture);

    const report = await new RecoveryStore(fs, "PDF Notes").recover("2026-08-11T14:45:00.000Z");

    const rebuilt = await index.load();
    expect(index.findAnnotation(rebuilt, survivor.annotationId)?.pdfHash).toBe(pdfHash);
    expect(index.findAnnotation(rebuilt, samePdfContext.annotationId)?.pdfHash).toBe(pdfHash);
    expect(index.findAnnotation(rebuilt, deleted.annotationId)).toBeUndefined();
    expect(index.findAnnotation(rebuilt, partial.annotationId)).toBeUndefined();
    expect(index.findAnnotation(rebuilt, ghostId)).toBeUndefined();
    expect(index.findPdfAnnotations(rebuilt, pdfHash).map((entry) => entry.annotationId)).toEqual([
      survivor.annotationId,
      samePdfContext.annotationId
    ]);
    expect(report.synthesizedQueueRecords).toEqual([survivor.annotationId, samePdfContext.annotationId]);

    const controller = new PdfWorkbenchController({
      fs,
      settings: DEFAULT_SETTINGS,
      surface: new RecoveryFakeSurface(pdfHash)
    });
    await expect(controller.setCurrentPdf(pdfHash)).resolves.toMatchObject({ status: "queued" });
    expect(controller.getState().annotations.map((annotation) => annotation.annotationId)).toEqual([
      survivor.annotationId,
      samePdfContext.annotationId
    ]);

    const context = await new ContextSelector(fs, "PDF Notes").select({
      annotationId: survivor.annotationId,
      pdfHash,
      profileNotePath: "profile.md"
    });
    expect(context.payload.currentAnnotation.annotationId).toBe(survivor.annotationId);
    expect(context.payload.samePdfAnnotations).toEqual([]);
    expect(context.manifest.rejected.map((entry) => entry.annotationId)).not.toContain(ghostId);
  });

  it("writes analysis artifacts only after current analysis_run_id CAS and rejects stale replacements", async () => {
    const fs = new InMemoryVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const writer = new AnalysisArtifactWriter(fs, "PDF Notes");
    const firstQueued = await queue.enqueue(metadata, "2026-08-11T14:00:02.000Z");
    const firstAnalyzing = await queue.acquire(metadata.annotationId, "worker-1", "2026-08-11T14:00:03.000Z", "2026-08-11T14:05:03.000Z");

    await expect(writer.writeCurrent({
      annotationId: metadata.annotationId,
      analysisRunId: "run-stale",
      analysisCreatedAt: "2026-08-11T14:00:04.000Z",
      markdown: "stale",
      imagePng: new Uint8Array([1])
    })).rejects.toThrow("stale analysis result rejected");
    const analysisDir = analysisArtifactDirectory("PDF Notes", metadata.source.pdfHash, metadata.annotationId);
    expect(await fs.exists(joinVaultPath(analysisDir, "analysis.md"))).toBe(false);

    const firstRefs = await writer.writeCurrent({
      annotationId: metadata.annotationId,
      analysisRunId: firstAnalyzing.analysisRunId!,
      analysisCreatedAt: "2026-08-11T14:00:05.000Z",
      markdown: "first analysis",
      imagePng: new Uint8Array([1, 2, 3])
    });
    expect(await fs.readText(firstRefs.markdown)).toBe("first analysis");

    const newer = await queue.enqueue(metadata, "2026-08-11T14:10:00.000Z");
    const newerAnalyzing = await queue.acquire(metadata.annotationId, "worker-2", "2026-08-11T14:10:01.000Z", "2026-08-11T14:15:01.000Z");
    expect(newer.record.analysisRunId).not.toBe(firstQueued.record.analysisRunId);
    await expect(writer.writeCurrent({
      annotationId: metadata.annotationId,
      analysisRunId: firstAnalyzing.analysisRunId!,
      analysisCreatedAt: "2026-08-11T14:10:02.000Z",
      markdown: "old replacement",
      imagePng: new Uint8Array([9])
    })).rejects.toThrow("stale analysis result rejected");
    expect(await fs.readText(firstRefs.markdown)).toBe("first analysis");

    await writer.writeCurrent({
      annotationId: metadata.annotationId,
      analysisRunId: newerAnalyzing.analysisRunId!,
      analysisCreatedAt: "2026-08-11T14:10:03.000Z",
      markdown: "newer analysis",
      imagePng: new Uint8Array([4, 5, 6])
    });
    expect(await fs.readText(firstRefs.markdown)).toBe("newer analysis");
  });

  it("replaces analysis artifacts as one recoverable bundle without mixed crash state", async () => {
    const fs = new FailingAnalysisBundlePromotionVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const writer = new AnalysisArtifactWriter(fs, "PDF Notes");
    await queue.enqueue(metadata, "2026-08-11T14:00:02.000Z");
    const firstAnalyzing = await queue.acquire(metadata.annotationId, "worker-1", "2026-08-11T14:00:03.000Z", "2026-08-11T14:05:03.000Z");
    const persistedQueuePath = queueRecordPath("PDF Notes", metadata.annotationId);
    const interruptedQueueState = await fs.readText(persistedQueuePath);
    const firstVersion = {
      annotationId: metadata.annotationId,
      analysisRunId: firstAnalyzing.analysisRunId!,
      analysisCreatedAt: "2026-08-11T14:00:04.000Z",
      markdown: "first analysis",
      imagePng: new Uint8Array([1, 2, 3]),
      contextManifest: {
        selected: [{ annotationId: metadata.annotationId, reason: "first", relevance: 1 }],
        rejected: []
      }
    };
    const firstRefs = await writer.writeCurrent(firstVersion);
    const originalReferences = await fs.readText(firstRefs.references);
    await fs.writeText(persistedQueuePath, interruptedQueueState);
    await writer.writeCurrent({ ...firstVersion, markdown: "same run retried" });
    expect(await fs.readText(firstRefs.markdown)).toBe("first analysis");
    expect(await fs.exists(joinVaultPath(analysisArtifactDirectory("PDF Notes", metadata.source.pdfHash, metadata.annotationId), "history"))).toBe(false);

    await queue.enqueue(metadata, "2026-08-11T14:10:00.000Z");
    const secondAnalyzing = await queue.acquire(metadata.annotationId, "worker-2", "2026-08-11T14:10:01.000Z", "2026-08-11T14:15:01.000Z");
    fs.failNextAnalysisBundlePromotion();
    await expect(writer.writeCurrent({
      annotationId: metadata.annotationId,
      analysisRunId: secondAnalyzing.analysisRunId!,
      analysisCreatedAt: "2026-08-11T14:10:02.000Z",
      markdown: "second analysis",
      imagePng: new Uint8Array([9, 9, 9]),
      contextManifest: {
        selected: [{ annotationId: metadata.annotationId, reason: "second", relevance: 1 }],
        rejected: []
      }
    })).rejects.toThrow("simulated analysis bundle promotion failure");

    await writer.reconcileBundle(analysisArtifactDirectory("PDF Notes", metadata.source.pdfHash, metadata.annotationId));
    expect(await fs.readText(firstRefs.markdown)).toBe("first analysis");
    expect(await fs.readText(firstRefs.references)).toBe(originalReferences);
    expect(JSON.parse(await fs.readText(firstRefs.contextManifest!)).selected[0].reason).toBe("first");
    expect([...fs.snapshot().keys()].some((path) => path.includes(".tmp/analysis.md"))).toBe(false);
  });

  it("serializes older artifact commit against newer re-analysis enqueue without stale clobber", async () => {
    const fs = new PausedAnalysisWriteVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const writer = new AnalysisArtifactWriter(fs, "PDF Notes");
    await queue.enqueue(metadata, "2026-08-11T14:00:02.000Z");
    const olderAnalyzing = await queue.acquire(metadata.annotationId, "worker-1", "2026-08-11T14:00:03.000Z", "2026-08-11T14:05:03.000Z");

    const olderCommit = writer.writeCurrent({
      annotationId: metadata.annotationId,
      analysisRunId: olderAnalyzing.analysisRunId!,
      analysisCreatedAt: "2026-08-11T14:00:04.000Z",
      markdown: "older overlapping analysis",
      imagePng: new Uint8Array([1, 2, 3])
    });
    await fs.waitForAnalysisWriteStarted();

    let newerEnqueueSettled = false;
    const newerEnqueue = queue.enqueue(metadata, "2026-08-11T14:10:00.000Z").finally(() => {
      newerEnqueueSettled = true;
    });
    await Promise.resolve();
    expect(newerEnqueueSettled).toBe(false);

    fs.releaseAnalysisWrite();
    const [olderRefs, newer] = await Promise.all([olderCommit, newerEnqueue]);
    expect(newer.record.status).toBe("QUEUED");
    expect(newer.record.analysisRunId).toBe(await createAnalysisRunId(metadata.annotationId, "2026-08-11T14:10:00.000Z"));
    expect((await queue.load(metadata.annotationId))?.analysisRunId).toBe(newer.record.analysisRunId);
    expect(await fs.readText(olderRefs.markdown)).toBe("older overlapping analysis");

    const newerAnalyzing = await queue.acquire(metadata.annotationId, "worker-2", "2026-08-11T14:10:01.000Z", "2026-08-11T14:15:01.000Z");
    await writer.writeCurrent({
      annotationId: metadata.annotationId,
      analysisRunId: newerAnalyzing.analysisRunId!,
      analysisCreatedAt: "2026-08-11T14:10:03.000Z",
      markdown: "newer overlapping analysis",
      imagePng: new Uint8Array([4, 5, 6])
    });
    expect(await fs.readText(olderRefs.markdown)).toBe("newer overlapping analysis");
    expect((await queue.load(metadata.annotationId))?.status).toBe("COMPLETED");
  });

  it("routes delete through the same per-annotation mutation boundary", async () => {
    const fs = new PausedAnalysisWriteVaultFileSystem();
    const metadata = await persistedRawAnnotation(fs);
    const queue = new AnalysisQueue(fs, "PDF Notes");
    const writer = new AnalysisArtifactWriter(fs, "PDF Notes");
    await queue.enqueue(metadata, "2026-08-11T14:00:02.000Z");
    const analyzing = await queue.acquire(metadata.annotationId, "worker-1", "2026-08-11T14:00:03.000Z", "2026-08-11T14:05:03.000Z");

    const commit = writer.writeCurrent({
      annotationId: metadata.annotationId,
      analysisRunId: analyzing.analysisRunId!,
      analysisCreatedAt: "2026-08-11T14:00:04.000Z",
      markdown: "analysis before delete",
      imagePng: new Uint8Array([1, 2, 3])
    });
    await fs.waitForAnalysisWriteStarted();

    let deleteSettled = false;
    const deletion = queue.delete(metadata.annotationId).finally(() => {
      deleteSettled = true;
    });
    await Promise.resolve();
    expect(deleteSettled).toBe(false);

    fs.releaseAnalysisWrite();
    await commit;
    await deletion;
    expect(await queue.load(metadata.annotationId)).toBeNull();
  });
});

async function persistedRawAnnotation(fs: InMemoryVaultFileSystem, suffix = "first"): Promise<AnnotationMetadata> {
  const pdfHash = await createPdfHash(`fixture pdf bytes ${suffix}`);
  return persistedRawAnnotationForPdf(fs, pdfHash, suffix, 1);
}

async function persistedRawAnnotationForPdf(fs: InMemoryVaultFileSystem, pdfHash: string, suffix = "first", page = 1): Promise<AnnotationMetadata> {
  const selectedText = `queue durability ${suffix}`;
  const store = new AnnotationStore(fs, "PDF Notes");
  const record = await store.commitRawAnnotation({
    annotationCreatedAt: `2026-08-11T14:00:00.000Z`,
    annotationMarkdown: `# Annotation\n\n${selectedText}\n`,
    capturePng: new Uint8Array([137, 80, 78, 71, suffix.length]),
    source: {
      pdfPath: `${suffix}.pdf`,
      pdfHash,
      page,
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }],
      selectedText,
      type: "text"
    }
  });
  return record;
}

async function readOnlyCompleteMetadata(fs: InMemoryVaultFileSystem, suffix: string): Promise<AnnotationMetadata> {
  const pdfHash = await createPdfHash(`fixture pdf bytes ${suffix}`);
  const annotationsDir = `PDF Notes/${pdfHash}/annotations`;
  const [annotationDir] = await fs.list(annotationsDir);
  if (!annotationDir) {
    throw new Error(`missing recovered annotation directory for ${suffix}`);
  }
  return JSON.parse(await fs.readText(joinVaultPath(annotationDir, "metadata.json"))) as AnnotationMetadata;
}

class FailingQueuePromotionVaultFileSystem extends InMemoryVaultFileSystem {
  private shouldFailQueuePromotion = false;

  failNextQueuePromotion(): void {
    this.shouldFailQueuePromotion = true;
  }

  async rename(from: string, to: string): Promise<void> {
    if (this.shouldFailQueuePromotion && from.endsWith(".json.tmp") && to.endsWith(".json")) {
      this.shouldFailQueuePromotion = false;
      throw new Error("simulated queue promotion failure");
    }
    await super.rename(from, to);
  }
}

class SlowQueueWriteVaultFileSystem extends InMemoryVaultFileSystem {
  async writeText(path: string, content: string): Promise<void> {
    if (path.endsWith(".json.tmp")) {
      await Promise.resolve();
    }
    await super.writeText(path, content);
  }
}

class PausedAnalysisWriteVaultFileSystem extends InMemoryVaultFileSystem {
  private started!: () => void;
  private release!: () => void;
  private readonly startedPromise = new Promise<void>((resolve) => {
    this.started = resolve;
  });
  private readonly releasePromise = new Promise<void>((resolve) => {
    this.release = resolve;
  });
  private paused = false;

  async writeText(path: string, content: string): Promise<void> {
    if (!this.paused && path.includes(".tmp/analysis.md")) {
      this.paused = true;
      this.started();
      await this.releasePromise;
    }
    await super.writeText(path, content);
  }

  waitForAnalysisWriteStarted(): Promise<void> {
    return this.startedPromise;
  }

  releaseAnalysisWrite(): void {
    this.release();
  }
}

class FailingAnalysisBundlePromotionVaultFileSystem extends InMemoryVaultFileSystem {
  private shouldFailAnalysisBundlePromotion = false;

  failNextAnalysisBundlePromotion(): void {
    this.shouldFailAnalysisBundlePromotion = true;
  }

  async rename(from: string, to: string): Promise<void> {
    if (this.shouldFailAnalysisBundlePromotion && from.includes(".tmp") && to.endsWith("/analysis")) {
      this.shouldFailAnalysisBundlePromotion = false;
      throw new Error("simulated analysis bundle promotion failure");
    }
    await super.rename(from, to);
  }
}

class FailingIndexAfterRawCommitVaultFileSystem extends InMemoryVaultFileSystem {
  private shouldFail = false;

  failNextIndexPromotion(): void {
    this.shouldFail = true;
  }

  async rename(from: string, to: string): Promise<void> {
    if (this.shouldFail && from.endsWith("position-index.json.tmp") && to.endsWith("position-index.json")) {
      this.shouldFail = false;
      throw new Error("simulated crash after raw bundle commit before index update");
    }
    await super.rename(from, to);
  }
}

class RecoveryFakeSurface implements PdfSurfaceAdapter {
  readonly kind = "owned" as const;
  readonly nativeEnabled = false;
  private readonly transform: ViewportTransform = {
    zoom: 1,
    rotationDegrees: 0,
    pageBox: { width: 612, height: 792 },
    cropBox: { left: 0, top: 0, width: 612, height: 792 }
  };

  constructor(private readonly pdfHash: string) {}

  mount(_container: HTMLElement, _source: PdfDocumentSource): Promise<readonly PdfPageDescriptor[]> {
    return Promise.resolve([]);
  }

  getPageTransform(): ViewportTransform {
    return this.transform;
  }

  getPageDescriptor(page: number): PdfPageDescriptor {
    return {
      page,
      label: `Page ${page}`,
      transform: this.transform,
      element: {} as HTMLElement,
      textLayer: {} as HTMLElement,
      overlayLayer: {} as HTMLElement
    };
  }

  normalizeSelection(selection: PdfCaptureSelection) {
    return import("../../src/integration/pdf/selection-normalizer").then(({ normalizePdfSelection }) => normalizePdfSelection(selection, {
      pdfPath: "recovered.pdf",
      pdfHash: this.pdfHash,
      transformForPage: () => this.transform,
      capturePng: async (current) => current.type === "region" ? current.imagePng : new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    }));
  }

  navigateTo(): Promise<void> {
    return Promise.resolve();
  }

  destroy(): void {
    return;
  }
}
