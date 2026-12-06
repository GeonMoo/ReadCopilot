import { lstat, mkdir, readlink, realpath, rmdir, stat, symlink, unlink } from "fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "path";

const linkType = process.platform === "win32" ? "junction" : "dir";

export function isMappingPath(path: unknown): path is string {
  return typeof path === "string" && path.split("/").every((part) =>
    part.length > 0 && !part.startsWith(".") && !/[\\:\x00-\x1f]/.test(part) && part.trimEnd() === part);
}

function missing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

function overlaps(a: string, b: string): boolean {
  return contains(a, b) || contains(b, a);
}

async function linkTargetMissing(alias: string): Promise<boolean> {
  try {
    return !(await stat(alias)).isDirectory();
  } catch (error) {
    if (!missing(error)) throw error;
    return true;
  }
}

async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if (!missing(error)) throw error;
    return false;
  }
}

export async function isBrokenMapping(base: string, path: string): Promise<boolean> {
  if (!isMappingPath(path)) return false;
  const alias = join(base, path);
  return await isLink(alias) && await linkTargetMissing(alias);
}

export async function mapFolder(
  base: string, path: string, selected: string, knownFolders: Iterable<string>, repair: boolean,
  remember: () => Promise<void>
): Promise<void> {
  if (!isMappingPath(path)) throw new Error("Choose a regular folder in the vault.");
  const vault = await realpath(base);
  const alias = join(vault, path);
  if (relative(await realpath(dirname(alias)), dirname(alias)) !== "") {
    throw new Error("Choose a folder outside any mapped folders in the vault.");
  }
  const target = await realpath(selected);
  if (!(await stat(target)).isDirectory() || (linkType === "junction" && target.startsWith("\\\\"))) {
    throw new Error("Choose a local directory.");
  }
  if (overlaps(vault, target)) {
    throw new Error("The selected folder must be outside the vault and cannot contain it.");
  }
  for (const folder of knownFolders) {
    if (folder === path || !isMappingPath(folder)) continue;
    const existing = join(vault, folder);
    if (await isLink(existing) && !await linkTargetMissing(existing) && overlaps(await realpath(existing), target)) {
      throw new Error(`The selected folder overlaps the existing mapping at "${folder}".`);
    }
  }

  await remember();
  let previousTarget: string | undefined;
  if (repair) {
    if (!await isBrokenMapping(vault, path)) throw new Error("This folder no longer has a broken mapping.");
    previousTarget = await readlink(alias);
    await unlink(alias);
  } else {
    if (!(await lstat(alias)).isDirectory()) throw new Error("Choose an empty, unmapped vault folder.");
    try {
      await rmdir(alias);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOTEMPTY") {
        throw new Error("The vault folder must be empty.");
      }
      throw error;
    }
  }
  try {
    await symlink(target, alias, linkType);
  } catch (error) {
    try {
      if (previousTarget === undefined) await mkdir(alias);
      else await symlink(previousTarget, alias, linkType);
    } catch (restoreError) {
      throw new Error(`The mapping failed and the vault entry "${path}" could not be restored.`, { cause: restoreError });
    }
    throw error;
  }
}
