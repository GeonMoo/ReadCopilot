import type { AnalysisRunId } from "../domain/analysis-run";
import type { ContextManifest } from "../domain/context-manifest";
import { AnalysisQueue } from "../queue/analysis-queue";
import { analysisArtifactDirectory, joinVaultPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";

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
      await this.replaceBundle(directory, input);
      return { markdown, image, contextManifest };
    });
    return artifacts;
  }

  private async replaceBundle(directory: string, input: AnalysisArtifactWriteInput): Promise<void> {
    const stage = `${directory}.${input.analysisRunId}.tmp`;
    const backup = `${directory}.bak`;
    await this.reconcileBundle(directory);
    if (await this.fs.exists(stage)) {
      await this.fs.remove(stage);
    }
    await this.fs.mkdir(stage);
    await this.fs.writeText(joinVaultPath(stage, "analysis.md"), input.markdown);
    await this.fs.writeBinary(joinVaultPath(stage, "analysis.png"), input.imagePng);
    await this.fs.writeText(joinVaultPath(stage, "context-manifest.json"), `${JSON.stringify(input.contextManifest ?? { selected: [], rejected: [] }, null, 2)}\n`);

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

    if (await this.fs.exists(backup)) {
      await this.fs.remove(backup);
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
    if (await this.fs.exists(backup)) {
      await this.fs.remove(backup);
    }
  }

  async reconcileBundle(directory: string): Promise<void> {
    await reconcileAnalysisBundle(this.fs, directory);
  }
}

export async function reconcileAnalysisBundle(fs: VaultFileSystem, directory: string): Promise<void> {
  const backup = `${directory}.bak`;
  if (await fs.exists(directory)) {
    if (await fs.exists(backup)) {
      await fs.remove(backup);
    }
    await removeStagedBundles(fs, directory);
    return;
  }
  if (await fs.exists(backup)) {
    await fs.rename(backup, directory);
  }
  await removeStagedBundles(fs, directory);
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
