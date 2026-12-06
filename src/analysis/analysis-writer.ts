import type { AnalysisRunId } from "../domain/analysis-run";
import type { ContextManifest } from "../domain/context-manifest";
import { AnalysisQueue } from "../queue/analysis-queue";
import { analysisArtifactDirectory, joinVaultPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";
import { referencesMarkdown } from "./references-markdown";
import { APPENDIX_FILE, linkConclusionAppendix, readConclusionAppendix, splitConclusion } from "./conclusion-appendix";

export interface AnalysisArtifactWriteInput {
  readonly annotationId: string;
  readonly analysisRunId: AnalysisRunId;
  readonly analysisCreatedAt: string;
  readonly markdown: string;
  readonly imagePng: Uint8Array;
  readonly contextManifest?: ContextManifest;
}

export interface AnalysisArtifactRefs {
  readonly markdown: string;
  readonly image: string;
  readonly contextManifest?: string;
  readonly references: string;
}

export class AnalysisArtifactWriter {
  private readonly queue: AnalysisQueue;

  constructor(private readonly fs: VaultFileSystem, private readonly annotationsRoot: string) {
    this.queue = new AnalysisQueue(fs, annotationsRoot);
  }

  async writeCurrent(input: AnalysisArtifactWriteInput): Promise<AnalysisArtifactRefs> {
    const { artifacts } = await this.queue.commitCurrentAnalysis(input, async (record) => {
      const directory = analysisArtifactDirectory(this.annotationsRoot, record.pdfHash, input.annotationId);
      const markdown = joinVaultPath(directory, "analysis.md");
      const image = joinVaultPath(directory, "analysis.png");
      const contextManifest = joinVaultPath(directory, "context-manifest.json");
      const references = joinVaultPath(directory, "references.md");
      await this.replaceBundle(directory, input);
      return { markdown, image, contextManifest, references };
    });
    return artifacts;
  }

  private async replaceBundle(directory: string, input: AnalysisArtifactWriteInput): Promise<void> {
    const stage = `${directory}.${input.analysisRunId}.tmp`;
    const backup = `${directory}.bak`;
    await this.reconcileBundle(directory);
    const currentManifest = joinVaultPath(directory, "context-manifest.json");
    if (await this.fs.exists(currentManifest)) {
      const content = await this.fs.readText(currentManifest);
      try {
        const saved = JSON.parse(content) as ContextManifest | null;
        if (saved?.analysisRunId === input.analysisRunId) return;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    if (await this.fs.exists(stage)) {
      await this.fs.remove(stage);
    }
    const currentMarkdown = joinVaultPath(directory, "analysis.md");
    const inline = await this.fs.exists(currentMarkdown)
      ? splitConclusion(await this.fs.readText(currentMarkdown)).appendix
      : undefined;
    const appendix = await readConclusionAppendix(this.fs, directory, inline);
    await this.fs.mkdir(stage);
    if (appendix !== undefined) await this.fs.writeText(joinVaultPath(stage, APPENDIX_FILE), appendix);
    await this.fs.writeText(joinVaultPath(stage, "analysis.md"), appendix !== undefined
      ? linkConclusionAppendix(input.markdown)
      : input.markdown);
    await this.fs.writeBinary(joinVaultPath(stage, "analysis.png"), input.imagePng);
    const manifest = { ...(input.contextManifest ?? { selected: [], rejected: [] }), analysisRunId: input.analysisRunId };
    await this.fs.writeText(joinVaultPath(stage, "context-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    await this.fs.writeText(joinVaultPath(stage, "references.md"), referencesMarkdown(manifest));

    if (!(await this.fs.exists(directory))) {
      try {
        await this.fs.rename(stage, directory);
      } catch (error) {
        if (await this.fs.exists(stage)) {
          await this.fs.remove(stage);
        }
        throw error;
      }
      return;
    }

    await this.fs.rename(directory, backup);
    try {
      await this.fs.rename(stage, directory);
    } catch (error) {
      if (!(await this.fs.exists(directory)) && await this.fs.exists(backup)) {
        await this.fs.rename(backup, directory);
      }
      if (await this.fs.exists(stage)) {
        await this.fs.remove(stage);
      }
      throw error;
    }
    await archiveAnalysisBackup(this.fs, directory, backup);
  }

  async reconcileBundle(directory: string): Promise<void> {
    await reconcileAnalysisBundle(this.fs, directory);
  }
}

export async function reconcileAnalysisBundle(fs: VaultFileSystem, directory: string): Promise<void> {
  const backup = `${directory}.bak`;
  if (await fs.exists(backup)) {
    if (await fs.exists(directory)) {
      await archiveAnalysisBackup(fs, directory, backup);
    } else {
      await fs.rename(backup, directory);
    }
  }
  await removeStagedBundles(fs, directory);
}

async function archiveAnalysisBackup(fs: VaultFileSystem, directory: string, backup: string): Promise<void> {
  const history = joinVaultPath(directory, "history");
  const previousHistory = joinVaultPath(backup, "history");
  // Carry earlier versions forward before archiving the previous current bundle.
  if (await fs.exists(previousHistory)) {
    await fs.rename(previousHistory, history);
  } else if (!(await fs.exists(history))) {
    await fs.mkdir(history);
  }

  const timestamp = new Date().toISOString().replace(/:/g, "-");
  let version = joinVaultPath(history, timestamp);
  for (let suffix = 2; await fs.exists(version); suffix += 1) {
    version = joinVaultPath(history, `${timestamp}-${suffix}`);
  }
  await fs.rename(backup, version);
}

async function removeStagedBundles(fs: VaultFileSystem, directory: string): Promise<void> {
  if (!fs.list) {
    return;
  }
  const slash = directory.lastIndexOf("/");
  if (slash < 0) {
    return;
  }
  const parent = directory.slice(0, slash);
  const name = directory.slice(slash + 1);
  if (!(await fs.exists(parent))) {
    return;
  }
  for (const candidate of await fs.list(parent)) {
    const candidateName = candidate.slice(candidate.lastIndexOf("/") + 1);
    if (candidateName.startsWith(`${name}.`) && candidateName.endsWith(".tmp")) {
      await fs.remove(candidate);
    }
  }
}
