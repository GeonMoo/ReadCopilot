import type { AnalysisQueueRecord } from "./queue-record";
import { queueDirectoryPath, queueRecordPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";

export class QueuePersistence {
  constructor(private readonly fs: VaultFileSystem, private readonly annotationsRoot: string) {}

  async load(annotationId: string): Promise<AnalysisQueueRecord | null> {
    return this.reconcile(annotationId);
  }

  async list(loadRecord = (annotationId: string) => this.reconcile(annotationId)): Promise<readonly AnalysisQueueRecord[]> {
    await this.ensureQueueDir();
    const files = await this.listRequired(queueDirectoryPath(this.annotationsRoot));
    const annotationIds = new Set<string>();
    for (const file of files) {
      const match = file.match(/\/([^/]+)\.json(?:\.(?:tmp|bak))?$/);
      if (match) {
        annotationIds.add(match[1]);
      }
    }
    const records: AnalysisQueueRecord[] = [];
    for (const annotationId of [...annotationIds].sort()) {
      const record = await loadRecord(annotationId);
      if (record) {
        records.push(record);
      }
    }
    return records;
  }

  async save(record: AnalysisQueueRecord): Promise<void> {
    await this.ensureQueueDir();
    const path = queueRecordPath(this.annotationsRoot, record.annotationId);
    const tmp = `${path}.tmp`;
    const backup = `${path}.bak`;
    await this.fs.writeText(tmp, `${JSON.stringify(record, null, 2)}\n`);
    if (!(await this.fs.exists(path))) {
      await this.fs.rename(tmp, path);
      return;
    }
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
      if (await this.fs.exists(tmp)) {
        await this.fs.remove(tmp);
      }
      throw error;
    }
    if (await this.fs.exists(backup)) {
      await this.fs.remove(backup);
    }
  }

  async delete(annotationId: string): Promise<void> {
    const path = queueRecordPath(this.annotationsRoot, annotationId);
    for (const candidate of [path, `${path}.tmp`, `${path}.bak`]) {
      if (await this.fs.exists(candidate)) {
        await this.fs.remove(candidate);
      }
    }
  }

  private async reconcile(annotationId: string): Promise<AnalysisQueueRecord | null> {
    await this.ensureQueueDir();
    const path = queueRecordPath(this.annotationsRoot, annotationId);
    const candidates = await this.validCandidates(annotationId, path);
    if (candidates.length === 0) {
      await this.delete(annotationId);
      return null;
    }
    const hasCanonical = candidates.some((candidate) => candidate.kind === "canonical");
    const hasRestorableRecord = candidates.some((candidate) => candidate.kind !== "temp");
    if (!hasRestorableRecord) {
      await this.delete(annotationId);
      return null;
    }
    const winner = candidates.sort(compareCandidates)[0];
    if (winner.path !== path || !hasCanonical) {
      if (await this.fs.exists(path)) {
        await this.fs.remove(path);
      }
      await this.fs.writeText(path, `${JSON.stringify(winner.record, null, 2)}\n`);
    }
    for (const stale of [`${path}.tmp`, `${path}.bak`]) {
      if (await this.fs.exists(stale)) {
        await this.fs.remove(stale);
      }
    }
    return winner.record;
  }

  private async validCandidates(annotationId: string, path: string): Promise<QueueCandidate[]> {
    const candidates: QueueCandidate[] = [];
    for (const [candidatePath, kind] of [
      [path, "canonical"],
      [`${path}.tmp`, "temp"],
      [`${path}.bak`, "backup"]
    ] as const) {
      if (!(await this.fs.exists(candidatePath))) {
        continue;
      }
      try {
        const record = JSON.parse(await this.fs.readText(candidatePath)) as AnalysisQueueRecord;
        if (record.annotationId === annotationId && record.updatedAt) {
          candidates.push({ path: candidatePath, kind, record });
        }
      } catch {
        await this.fs.remove(candidatePath);
      }
    }
    return candidates;
  }

  private async ensureQueueDir(): Promise<void> {
    if (!(await this.fs.exists(this.annotationsRoot))) {
      await this.fs.mkdir(this.annotationsRoot);
    }
    const queueDir = queueDirectoryPath(this.annotationsRoot);
    if (!(await this.fs.exists(queueDir))) {
      await this.fs.mkdir(queueDir);
    }
  }

  private async listRequired(path: string): Promise<readonly string[]> {
    if (!this.fs.list) {
      throw new Error("vault filesystem list support is required for queue recovery");
    }
    return this.fs.list(path);
  }
}

interface QueueCandidate {
  readonly path: string;
  readonly kind: "canonical" | "temp" | "backup";
  readonly record: AnalysisQueueRecord;
}

function compareCandidates(a: QueueCandidate, b: QueueCandidate): number {
  const updated = b.record.updatedAt.localeCompare(a.record.updatedAt);
  if (updated !== 0) {
    return updated;
  }
  return candidatePriority(b.kind) - candidatePriority(a.kind);
}

function candidatePriority(kind: QueueCandidate["kind"]): number {
  switch (kind) {
    case "canonical":
      return 3;
    case "temp":
      return 2;
    case "backup":
      return 1;
  }
}
