import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Obsidian desktop smoke harness", () => {
  it("reports desktop availability from read-only probes and provides a reproducible fixture handoff", () => {
    const probe = probeObsidianDesktop(process.env.OBSIDIAN_DESKTOP_PATH ?? "D:\\Program Files\\Obsidian\\Obsidian.exe");

    expect(probe.launchAttempted).toBe(false);
    expect(probe.fixtureFlow).toEqual([
      "install built plugin into a disposable vault",
      "open fixture PDF in the plugin-owned PDF workbench",
      "capture one text highlight and one region box",
      "verify processing indicator, notes order, margin explanation, context inspector, and navigation"
    ]);
    if (process.env.OBSIDIAN_DESKTOP_PATH) {
      expect(probe.status).toBe(existsSync(process.env.OBSIDIAN_DESKTOP_PATH) ? "available" : "unavailable");
    } else {
      expect(probe.evidence).toContain("D:\\Program Files\\Obsidian\\Obsidian.exe");
    }
    expect(probe.launchCommand).toContain("--user-data-dir");
    expect(probe.launchCommand).toContain("tests\\fixtures\\obsidian-vault\\generated");
  });

  it("generates a disposable vault that installs the built plugin and exposes smoke hooks", () => {
    const productionBefore = readFileSync("main.js", "utf8");
    const productionHashBefore = sha256(productionBefore);
    mkdirSync("tests/fixtures/obsidian-vault/generated", { recursive: true });
    writeFileSync("tests/fixtures/obsidian-vault/generated/SMOKE-RESULT.json", "{\"stale\":true}\n");
    const generated = JSON.parse(execFileSync(process.execPath, ["tests/fixtures/obsidian-vault/generate-smoke-vault.mjs"], {
      cwd: resolve("."),
      encoding: "utf8"
    }));
    const productionAfter = readFileSync("main.js", "utf8");
    const productionCopy = readFileSync(join(generated.pluginDir, "production-main.js"), "utf8");
    const copiedBundle = readFileSync(join(generated.pluginDir, "main.js"), "utf8");
    const marker = readFileSync(join(generated.vaultDir, "SMOKE-MARKER.md"), "utf8");
    const registry = JSON.parse(readFileSync(join(generated.userDataDir, "obsidian.json"), "utf8"));

    expect(existsSync(join(generated.pluginDir, "manifest.json"))).toBe(true);
    expect(existsSync(join(generated.pluginDir, "main.js"))).toBe(true);
    expect(existsSync(join(generated.pluginDir, "production-main.js"))).toBe(true);
    expect(existsSync(join(generated.pluginDir, "styles.css"))).toBe(true);
    expect(existsSync(generated.userDataDir)).toBe(true);
    expect(existsSync(generated.tempDir)).toBe(true);
    expect(registry).toEqual({
      vaults: {
        [generated.smokeVaultId]: {
          path: generated.vaultDir,
          ts: 1786464000000,
          open: true
        }
      },
      cli: true
    });
    expect(existsSync(generated.smokeResultPath)).toBe(false);
    expect(productionAfter).toBe(productionBefore);
    expect(sha256(productionAfter)).toBe(productionHashBefore);
    expect(sha256(productionCopy)).toBe(productionHashBefore);
    expect(productionAfter).not.toContain("PDF_CONTEXTUAL_ANNOTATION_AGENT_SMOKE_LOADER_START");
    expect(productionCopy).not.toContain("PDF_CONTEXTUAL_ANNOTATION_AGENT_SMOKE_LOADER_START");
    expect(copiedBundle).toContain("PDF_CONTEXTUAL_ANNOTATION_AGENT_SMOKE_LOADER_START");
    expect(copiedBundle).toContain("SMOKE-RESULT.json");
    expect(copiedBundle).toContain("production-main.js");
    expect(copiedBundle).toContain("SmokeInstrumentedPlugin");
    execFileSync(process.execPath, ["--check", join(generated.pluginDir, "main.js")], {
      cwd: resolve("."),
      encoding: "utf8"
    });
    expect(JSON.parse(readFileSync(join(generated.vaultDir, ".obsidian", "community-plugins.json"), "utf8"))).toEqual([generated.pluginId]);
    expect(existsSync(generated.fixturePdf)).toBe(true);
    expect(marker).toContain("pdf-contextual-annotation-agent:open-pdf-research-workbench");
    expect(marker).toContain("[data-testid='pdf-agent-workbench']");
    expect(marker).toContain("[data-testid='pdf-agent-page-canvas']");
    expect(marker).toContain("SMOKE-RESULT.json");
  });

  it("writes registry to a workspace-local user-data override and rejects paths outside the smoke fixture root", () => {
    const generated = JSON.parse(execFileSync(process.execPath, [
      "tests/fixtures/obsidian-vault/generate-smoke-vault.mjs",
      "--user-data-dir",
      "tests/fixtures/obsidian-vault/user-data-fresh-a"
    ], {
      cwd: resolve("."),
      encoding: "utf8"
    }));
    const registry = JSON.parse(readFileSync(join(generated.userDataDir, "obsidian.json"), "utf8"));

    expect(generated.userDataDir).toBe(resolve("tests/fixtures/obsidian-vault/user-data-fresh-a"));
    expect(registry.vaults[generated.smokeVaultId]).toMatchObject({
      path: generated.vaultDir,
      open: true
    });

    expect(() => execFileSync(process.execPath, [
      "tests/fixtures/obsidian-vault/generate-smoke-vault.mjs",
      "--user-data-dir",
      "tests/outside-smoke-profile"
    ], {
      cwd: resolve("."),
      encoding: "utf8",
      stdio: "pipe"
    })).toThrow();
  });
});

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function probeObsidianDesktop(configuredPath: string | undefined) {
  const repoRoot = resolve(".");
  const vaultDir = join(repoRoot, "tests", "fixtures", "obsidian-vault", "generated");
  const userDataDir = join(repoRoot, "tests", "fixtures", "obsidian-vault", "user-data");
  const tempDir = join(repoRoot, "tests", "fixtures", "obsidian-vault", "tmp");
  const fixtureFlow = [
    "install built plugin into a disposable vault",
    "open fixture PDF in the plugin-owned PDF workbench",
    "capture one text highlight and one region box",
    "verify processing indicator, notes order, margin explanation, context inspector, and navigation"
  ];
  if (!configuredPath) {
    return {
      status: "unavailable" as const,
      launchAttempted: false,
      evidence: "OBSIDIAN_DESKTOP_PATH is not configured in this test environment",
      fixtureFlow,
      launchCommand: ""
    };
  }
  return {
    status: existsSync(configuredPath) ? "available" as const : "unavailable" as const,
    launchAttempted: false,
    evidence: `OBSIDIAN_DESKTOP_PATH=${configuredPath}`,
    fixtureFlow,
    launchCommand: `$env:TEMP="${tempDir}"; $env:TMP="${tempDir}"; & "${configuredPath}" --user-data-dir "${userDataDir}" "${vaultDir}"`
  };
}
