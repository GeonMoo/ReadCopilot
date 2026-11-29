import type { Vault } from "obsidian";
import type { VaultFileSystem } from "./write-plan";

export class ObsidianVaultFileSystem implements VaultFileSystem {
  constructor(private readonly vault: Vault) {}

  exists(path: string): Promise<boolean> {
    return this.vault.adapter.exists(path);
  }

  mkdir(path: string): Promise<void> {
    return this.vault.adapter.mkdir(path);
  }

  list(path: string): Promise<readonly string[]> {
    return this.vault.adapter.list(path).then((result) => [...result.files, ...result.folders]);
  }

  writeText(path: string, content: string): Promise<void> {
    return this.vault.adapter.write(path, content);
  }

  processText(path: string, update: (content: string) => string): Promise<string> {
    return this.vault.adapter.process(path, update);
  }

  writeBinary(path: string, content: Uint8Array): Promise<void> {
    const copy = new ArrayBuffer(content.byteLength);
    new Uint8Array(copy).set(content);
    return this.vault.adapter.writeBinary(path, copy);
  }

  readBinary(path: string): Promise<ArrayBuffer> {
    return this.vault.adapter.readBinary(path);
  }

  readText(path: string): Promise<string> {
    return this.vault.adapter.read(path);
  }

  rename(from: string, to: string): Promise<void> {
    return this.vault.adapter.rename(from, to);
  }

  async remove(path: string): Promise<void> {
    const adapter = this.vault.adapter;
    const entry = await adapter.stat(path);
    if (entry?.type === "folder") {
      await adapter.rmdir(path, true);
    } else if (entry?.type === "file") {
      await adapter.remove(path);
    }
  }
}
