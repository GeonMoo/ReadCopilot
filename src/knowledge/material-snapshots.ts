import { sha256Hex } from "../domain/annotation";
import type { VaultFileSystem } from "../storage/write-plan";
import type { Citation, NodeVersion } from "./knowledge-node";

export interface MaterialSnapshot extends Omit<Citation, "digest"> {
  readonly markdown: string;
  readonly metadata?: string;
  readonly references?: string;
  readonly manifest?: string;
  readonly location?: string;
  readonly document?: string;
  readonly page?: number;
  readonly version?: string;
  readonly context?: string;
  readonly images: readonly { name: string; digest: string }[];
}

export interface Evidence {
  readonly snapshot: MaterialSnapshot;
  readonly images: ReadonlyMap<string, ArrayBuffer>;
}

export async function materialCitation(material: MaterialSnapshot): Promise<Citation> {
  const { key, path, kind, label } = material;
  return { key, path, kind, label, digest: await sha256Hex(JSON.stringify(material)) };
}

export class MaterialSnapshots {
  constructor(private readonly fs: VaultFileSystem, private readonly directory: string) {}

  async saveMaterial(evidence: Evidence): Promise<Citation> {
    const citation = await materialCitation(evidence.snapshot);
    for (const { digest } of evidence.snapshot.images) {
      const bytes = evidence.images.get(digest);
      if (!bytes) throw new Error("A snapshot attachment is missing.");
      await this.put("image", digest, (stage) => this.fs.writeBinary(stage, new Uint8Array(bytes)));
    }
    await this.put("material", citation.digest, (stage) => this.fs.writeText(stage, JSON.stringify(evidence.snapshot)));
    return citation;
  }

  async saveNode(version: NodeVersion): Promise<string> {
    const json = JSON.stringify(version);
    const digest = await sha256Hex(json);
    await this.put("node", digest, (stage) => this.fs.writeText(stage, json));
    return digest;
  }

  readNode(digest: string): Promise<NodeVersion> {
    return this.read("node", digest);
  }

  readMaterial(digest: string): Promise<MaterialSnapshot> {
    return this.read("material", digest);
  }

  readImage(digest: string): Promise<ArrayBuffer> {
    return this.fs.readBinary(this.path("image", digest));
  }

  private async read<T>(kind: "node" | "material", digest: string): Promise<T> {
    const json = await this.fs.readText(this.path(kind, digest));
    if (await sha256Hex(json) !== digest) throw new Error("The saved knowledge snapshot is damaged.");
    return JSON.parse(json) as T;
  }

  private path(kind: "node" | "material" | "image", digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("Invalid knowledge snapshot ID.");
    return this.directory + "/" + kind + "-" + digest + (kind === "image" ? ".png" : ".json");
  }

  private async put(kind: "node" | "material" | "image", digest: string, write: (stage: string) => Promise<void>): Promise<void> {
    const path = this.path(kind, digest);
    if (await this.fs.exists(path)) return;
    if (!(await this.fs.exists(this.directory))) {
      try {
        await this.fs.mkdir(this.directory);
      } catch (error) {
        if (!(await this.fs.exists(this.directory))) throw error;
      }
    }
    const stage = path + "." + globalThis.crypto.randomUUID() + ".tmp";
    try {
      await write(stage);
      await this.fs.rename(stage, path);
    } catch (error) {
      if (!(await this.fs.exists(path))) throw error;
    } finally {
      if (await this.fs.exists(stage)) await this.fs.remove(stage);
    }
  }
}
