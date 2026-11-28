export interface RawBundlePaths {
  readonly directory: string;
  readonly annotationMd: string;
  readonly metadataJson: string;
  readonly capturePng: string;
}

export interface RawBundleWritePlan {
  readonly staging: RawBundlePaths;
  readonly final: RawBundlePaths;
}

export interface VaultFileSystem {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  list?(path: string): Promise<readonly string[]>;
  writeText(path: string, content: string): Promise<void>;
  processText(path: string, update: (content: string) => string): Promise<string>;
  writeBinary(path: string, content: Uint8Array): Promise<void>;
  readBinary(path: string): Promise<ArrayBuffer>;
  readText(path: string): Promise<string>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
}
