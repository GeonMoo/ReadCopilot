import type { VaultFileSystem } from "../../src/storage/write-plan";

export class InMemoryVaultFileSystem implements VaultFileSystem {
  private readonly dirs = new Set<string>();
  private readonly files = new Map<string, string | Uint8Array>();

  async exists(path: string): Promise<boolean> {
    return this.dirs.has(path) || this.files.has(path);
  }

  async mkdir(path: string): Promise<void> {
    this.dirs.add(path);
  }

  async list(path: string): Promise<readonly string[]> {
    const prefix = `${path}/`;
    const children = new Set<string>();
    for (const dir of this.dirs) {
      if (dir.startsWith(prefix)) {
        const next = dir.slice(prefix.length).split("/")[0];
        children.add(`${prefix}${next}`);
      }
    }
    for (const file of this.files.keys()) {
      if (file.startsWith(prefix)) {
        const next = file.slice(prefix.length).split("/")[0];
        children.add(`${prefix}${next}`);
      }
    }
    return [...children];
  }

  async writeText(path: string, content: string): Promise<void> {
    this.files.set(path, content);
  }

  async processText(path: string, update: (content: string) => string): Promise<string> {
    const content = update(await this.readText(path));
    await this.writeText(path, content);
    return content;
  }

  async writeBinary(path: string, content: Uint8Array): Promise<void> {
    this.files.set(path, new Uint8Array(content));
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    const value = this.files.get(path);
    if (!(value instanceof Uint8Array)) {
      throw new Error(`binary file not found: ${path}`);
    }
    return new Uint8Array(value).buffer;
  }

  async readText(path: string): Promise<string> {
    const value = this.files.get(path);
    if (typeof value !== "string") {
      throw new Error(`text file not found: ${path}`);
    }
    return value;
  }

  async rename(from: string, to: string): Promise<void> {
    if (this.dirs.has(from)) {
      for (const path of [...this.dirs]) {
        if (path === from || path.startsWith(`${from}/`)) {
          this.dirs.delete(path);
          this.dirs.add(to + path.slice(from.length));
        }
      }
      const moving = [...this.files.entries()].filter(([path]) => path === from || path.startsWith(`${from}/`));
      for (const [path, value] of moving) {
        this.files.delete(path);
        this.files.set(path.replace(from, to), value);
      }
      return;
    }
    if (this.files.has(from)) {
      const value = this.files.get(from);
      this.files.delete(from);
      this.files.set(to, value!);
      return;
    }
    throw new Error(`source not found: ${from}`);
  }

  async remove(path: string): Promise<void> {
    for (const dir of [...this.dirs]) {
      if (dir === path || dir.startsWith(`${path}/`)) {
        this.dirs.delete(dir);
      }
    }
    for (const file of [...this.files.keys()]) {
      if (file === path || file.startsWith(`${path}/`)) {
        this.files.delete(file);
      }
    }
  }

  snapshot(): ReadonlyMap<string, string | Uint8Array> {
    return this.files;
  }
}
