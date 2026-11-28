import type { DataAdapter } from "obsidian";
import type { AnnotationMetadata } from "../domain/annotation";
import { CANONICAL_TO_VIEWPORT_CHAIN, VIEWPORT_TO_CANONICAL_CHAIN } from "../domain/coordinates";
import { annotationDirectory, annotationStagingDirectory, joinVaultPath } from "./vault-paths";
import type { RawBundlePaths, RawBundleWritePlan, VaultFileSystem } from "./write-plan";

export interface RawAnnotationBundleInput {
  readonly annotationsRoot: string;
  readonly pdfHash: string;
  readonly annotationId: string;
  readonly annotationMarkdown: string;
  readonly metadata: Omit<AnnotationMetadata, "artifact" | "transformChain">;
  readonly capturePng: Uint8Array;
}

export interface CommittedRawAnnotationBundle {
  readonly paths: RawBundlePaths;
  readonly metadata: AnnotationMetadata;
}

export class ObsidianVaultFileSystem implements VaultFileSystem {
  constructor(private readonly adapter: DataAdapter) {}

  exists(path: string): Promise<boolean> {
    return this.adapter.exists(path);
  }

  async mkdir(path: string): Promise<void> {
    if (!(await this.adapter.exists(path))) {
      await this.adapter.mkdir(path);
    }
  }

  async list(path: string): Promise<readonly string[]> {
    const listed = await this.adapter.list(path);
    return [...listed.files, ...listed.folders];
  }

  writeText(path: string, content: string): Promise<void> {
    return this.adapter.write(path, content);
  }

  processText(path: string, update: (content: string) => string): Promise<string> {
    return this.adapter.process(path, update);
  }

  writeBinary(path: string, content: Uint8Array): Promise<void> {
    const buffer = new ArrayBuffer(content.byteLength);
    new Uint8Array(buffer).set(content);
    return this.adapter.writeBinary(path, buffer);
  }

  readBinary(path: string): Promise<ArrayBuffer> {
    return this.adapter.readBinary(path);
  }

  readText(path: string): Promise<string> {
    return this.adapter.read(path);
  }

  rename(from: string, to: string): Promise<void> {
    return this.adapter.rename(from, to);
  }

  async remove(path: string): Promise<void> {
    await this.adapter.remove(path);
  }
}

export class ArtifactWriter {
  constructor(private readonly fs: VaultFileSystem) {}

  async commitRawBundle(input: RawAnnotationBundleInput): Promise<CommittedRawAnnotationBundle> {
    const plan = this.createRawBundleWritePlan(input.annotationsRoot, input.pdfHash, input.annotationId);
    if (await this.fs.exists(plan.final.directory)) {
      throw new Error(`annotation bundle already exists: ${plan.final.directory}`);
    }

    await this.ensureParentDirs(input.annotationsRoot, input.pdfHash);
    if (await this.fs.exists(plan.staging.directory)) {
      await this.fs.remove(plan.staging.directory);
    }
    await this.fs.mkdir(plan.staging.directory);

    const metadata: AnnotationMetadata = {
      ...input.metadata,
      artifact: {
        rawMarkdown: plan.final.annotationMd,
        metadata: plan.final.metadataJson,
        capture: plan.final.capturePng
      },
      transformChain: {
        viewportToCanonical: VIEWPORT_TO_CANONICAL_CHAIN.map((step) => `${step.from} -> ${step.to}: ${step.operation}`),
        canonicalToViewport: CANONICAL_TO_VIEWPORT_CHAIN.map((step) => `${step.from} -> ${step.to}: ${step.operation}`)
      }
    };

    await this.fs.writeText(plan.staging.annotationMd, input.annotationMarkdown);
    await this.fs.writeText(plan.staging.metadataJson, `${JSON.stringify(metadata, null, 2)}\n`);
    await this.fs.writeBinary(plan.staging.capturePng, input.capturePng);
    await this.fs.rename(plan.staging.directory, plan.final.directory);

    return { paths: plan.final, metadata };
  }

  createRawBundleWritePlan(root: string, pdfHash: string, annotationId: string): RawBundleWritePlan {
    const finalDir = annotationDirectory(root, pdfHash, annotationId);
    const stagingDir = joinVaultPath(annotationStagingDirectory(root, pdfHash), `${annotationId}-${Date.now()}`);
    return {
      staging: this.pathsFor(stagingDir),
      final: this.pathsFor(finalDir)
    };
  }

  private pathsFor(directory: string): RawBundlePaths {
    return {
      directory,
      annotationMd: joinVaultPath(directory, "annotation.md"),
      metadataJson: joinVaultPath(directory, "metadata.json"),
      capturePng: joinVaultPath(directory, "capture.png")
    };
  }

  private async ensureParentDirs(root: string, pdfHash: string): Promise<void> {
    await this.fs.mkdir(root);
    await this.fs.mkdir(joinVaultPath(root, pdfHash));
    await this.fs.mkdir(joinVaultPath(root, pdfHash, "annotations"));
    await this.fs.mkdir(annotationStagingDirectory(root, pdfHash));
  }
}
