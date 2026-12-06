import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isBrokenMapping, mapFolder } from "../../src/integration/document/folder-mapping";

describe("local folder mapping", () => {
  let root: string;
  let vault: string;
  let target: string;
  let alias: string;
  const path = "Papers/Library";
  const remember = vi.fn(async () => {});

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "readcopilot-mapping-"));
    vault = join(root, "vault");
    target = join(root, "external library");
    alias = join(vault, path);
    await Promise.all([mkdir(alias, { recursive: true }), mkdir(target)]);
    remember.mockClear();
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("opens external content at the same vault path after the target moves", async () => {
    await writeFile(join(target, "Study.md"), "Source document");
    await mapFolder(vault, path, target, [], false, remember);
    expect(remember).toHaveBeenCalledOnce();
    expect((await lstat(alias)).isSymbolicLink()).toBe(true);
    expect(await readFile(join(alias, "Study.md"), "utf8")).toBe("Source document");
    expect(await isBrokenMapping(vault, path)).toBe(false);

    const moved = join(root, "new library location");
    await rename(target, moved);
    expect(await isBrokenMapping(vault, path)).toBe(true);
    await mapFolder(vault, path, moved, [path], true, remember);
    expect(await isBrokenMapping(vault, path)).toBe(false);
    expect(await realpath(alias)).toBe(await realpath(moved));
    expect(await readFile(join(alias, "Study.md"), "utf8")).toBe("Source document");
  });

  it("preserves vault files and rejects paths that overlap the vault or another mapping", async () => {
    const localNote = join(alias, "local.md");
    await writeFile(localNote, "Keep");
    await expect(mapFolder(vault, path, target, [], false, remember)).rejects.toThrow("must be empty");
    expect(await readFile(localNote, "utf8")).toBe("Keep");
    await expect(mapFolder(vault, path, root, [], false, remember)).rejects.toThrow("outside the vault");
    await expect(mapFolder(vault, "../external library", target, [], false, remember)).rejects.toThrow("regular folder");

    const nested = join(target, "nested");
    await mkdir(nested);
    await mkdir(join(vault, "Original"));
    await mapFolder(vault, "Original", target, [], false, remember);
    await expect(mapFolder(vault, path, nested, ["Original"], false, remember)).rejects.toThrow("overlaps");
    await expect(mapFolder(vault, "Original/nested", join(root, "other"), ["Original"], false, remember))
      .rejects.toThrow("outside any mapped folders");
  });

  it("leaves the placeholder in place if tracking cannot be saved", async () => {
    await expect(mapFolder(vault, path, target, [], false, async () => {
      throw new Error("Could not save tracking");
    })).rejects.toThrow("Could not save tracking");
    expect((await lstat(alias)).isSymbolicLink()).toBe(false);
  });
});
