export interface UserProfileRef {
  readonly notePath: string;
}

export function normalizeProfileNotePath(path: string): string {
  const normalized = path.trim().replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.includes("..")) {
    throw new Error("profile note path must be a vault-relative path");
  }
  return normalized;
}
