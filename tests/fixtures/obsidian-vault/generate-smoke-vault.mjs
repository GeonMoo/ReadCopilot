import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../..");
const vaultDir = join(scriptDir, "generated");
const userDataDir = resolveUserDataDir();
const tempDir = join(scriptDir, "tmp");
const pluginId = "pdf-contextual-annotation-agent";
const pluginDir = join(vaultDir, ".obsidian", "plugins", pluginId);
const smokeResultPath = join(vaultDir, "SMOKE-RESULT.json");
const smokeVaultId = "pdfAgentSmokeVault";

rmSync(vaultDir, { recursive: true, force: true });
rmSync(smokeResultPath, { force: true });
mkdirSync(pluginDir, { recursive: true });
mkdirSync(join(vaultDir, "PDF Fixtures"), { recursive: true });
mkdirSync(userDataDir, { recursive: true });
mkdirSync(tempDir, { recursive: true });

copyFileSync(join(repoRoot, "manifest.json"), join(pluginDir, "manifest.json"));
copyFileSync(join(repoRoot, "main.js"), join(pluginDir, "production-main.js"));
writeSmokeLoader(join(pluginDir, "main.js"));
copyFileSync(join(repoRoot, "styles.css"), join(pluginDir, "styles.css"));

for (const file of ["mixed-text-region.pdf", "zoom-rotation-crop.pdf", "reanalysis-order.pdf"]) {
  copyFileSync(join(repoRoot, "tests", "fixtures", "pdfs", file), join(vaultDir, "PDF Fixtures", file));
}

writeFileSync(join(vaultDir, ".obsidian", "community-plugins.json"), `${JSON.stringify([pluginId], null, 2)}\n`);
writeObsidianRegistry(join(userDataDir, "obsidian.json"));
writeFileSync(join(vaultDir, ".obsidian", "app.json"), `${JSON.stringify({
  safeMode: false,
  promptDelete: false,
  attachmentFolderPath: "PDF Fixtures"
}, null, 2)}\n`);
writeFileSync(join(pluginDir, "data.json"), `${JSON.stringify({
  annotationsRoot: "PDF Notes",
  profileNotePath: "Agent Profile.md",
  defaultGamma: 0.3,
  provider: {
    providerId: "openai-compatible",
    endpoint: "https://api.openai.com/v1/responses",
    model: "gpt-5.1",
    timeoutMs: 120000,
    maxRetries: 2
  }
}, null, 2)}\n`);

writeFileSync(join(vaultDir, "Agent Profile.md"), "# Agent Profile\n\nUse concise deterministic smoke-test explanations.\n");
writeFileSync(join(vaultDir, "SMOKE-MARKER.md"), [
  "# PDF Agent Smoke Marker",
  "",
  "Vault: disposable generated smoke vault.",
  "Plugin ID: pdf-contextual-annotation-agent",
  "Command ID: pdf-contextual-annotation-agent:open-pdf-research-workbench",
  "View type: pdf-contextual-annotation-agent-workbench",
  "",
  "DOM hooks after the workbench opens:",
  "- [data-testid='pdf-agent-workbench']",
  "- [data-testid='pdf-agent-surface']",
  "- [data-testid='pdf-agent-status']",
  "- [data-testid='pdf-agent-page']",
  "- [data-testid='pdf-agent-page-canvas']",
  "- [data-testid='pdf-agent-text-layer']",
  "",
  "Fixture PDF to open first: PDF Fixtures/mixed-text-region.pdf",
  "Live smoke result: SMOKE-RESULT.json",
  "",
  "Expected result schema:",
  "- schemaVersion: 1",
  "- pluginOnloadReached: boolean",
  "- command.registered: boolean",
  "- command.executable: boolean",
  "- workbench.attempted: boolean",
  "- workbench.activated: boolean",
  "- workbench.fixtureOpened: boolean",
  "- domHooks: selector-to-boolean map",
  "- errors: sanitized string array",
  ""
].join("\n"));

console.log(JSON.stringify({
  vaultDir,
  userDataDir,
  tempDir,
  pluginDir,
  pluginId,
  smokeVaultId,
  commandId: `${pluginId}:open-pdf-research-workbench`,
  viewType: "pdf-contextual-annotation-agent-workbench",
  fixturePdf: join(vaultDir, "PDF Fixtures", "mixed-text-region.pdf"),
  smokeResultPath
}, null, 2));

function writeObsidianRegistry(path) {
  writeFileSync(path, `${JSON.stringify({
    vaults: {
      [smokeVaultId]: {
        path: vaultDir,
        ts: 1786464000000,
        open: true
      }
    },
    cli: true
  }, null, 2)}\n`);
}

function resolveUserDataDir() {
  const flagValue = readFlagValue("--user-data-dir");
  const requested = flagValue || process.env.SMOKE_USER_DATA_DIR;
  if (!requested) {
    return join(scriptDir, "user-data");
  }
  const resolved = resolve(repoRoot, requested);
  const allowedRoot = resolve(scriptDir);
  if (resolved !== allowedRoot && !resolved.startsWith(`${allowedRoot}\\`) && !resolved.startsWith(`${allowedRoot}/`)) {
    throw new Error(`SMOKE_USER_DATA_DIR must stay under tests/fixtures/obsidian-vault: ${resolved}`);
  }
  return resolved;
}

function readFlagValue(name) {
  const index = process.argv.indexOf(name);
  if (index >= 0) {
    return process.argv[index + 1];
  }
  const prefix = `${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

function writeSmokeLoader(loaderPath) {
  writeFileSync(loaderPath, `"use strict";
/* PDF_CONTEXTUAL_ANNOTATION_AGENT_SMOKE_LOADER_START */
const fs = require("fs");
const path = require("path");
const pluginId = "pdf-contextual-annotation-agent";
const commandId = "pdf-contextual-annotation-agent:open-pdf-research-workbench";
const viewType = "pdf-contextual-annotation-agent-workbench";
const fixturePdf = "PDF Fixtures/mixed-text-region.pdf";
const resultPath = ${JSON.stringify(smokeResultPath)};
const requiredDomHooks = [
  "[data-testid='pdf-agent-workbench']",
  "[data-testid='pdf-agent-surface']",
  "[data-testid='pdf-agent-status']",
  "[data-testid='pdf-agent-page']",
  "[data-testid='pdf-agent-page-canvas']",
  "[data-testid='pdf-agent-text-layer']"
];
const result = {
  schemaVersion: 1,
  pluginId,
  commandId,
  viewType,
  fixturePdf,
  generatedProbe: true,
  loaderReached: true,
  pluginOnloadReached: false,
  require: {
    obsidian: false,
    productionMain: false,
    productionDefaultExport: false
  },
  constructor: {
    reached: false
  },
  command: {
    registered: false,
    executable: false
  },
  workbench: {
    attempted: false,
    activated: false,
    fixtureOpened: false
  },
  domHooks: Object.fromEntries(requiredDomHooks.map((selector) => [selector, false])),
  errors: []
};
function sanitizeError(error) {
  return String(error && error.stack || error && error.message || error)
    .replace(/[A-Z]:\\\\[^\\n\\r"]+/g, "[PATH]")
    .replace(/Bearer\\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [REDACTED]")
    .replace(/sk-[A-Za-z0-9._-]{8,}/g, "[REDACTED]");
}
function recordError(stage, error) {
  result.errors.push({ stage, message: sanitizeError(error) });
}
function writeResult() {
  try {
    fs.mkdirSync(path.dirname(resultPath), { recursive: true });
    fs.writeFileSync(resultPath, JSON.stringify({
      ...result,
      completedAt: new Date().toISOString()
    }, null, 2));
  } catch (error) {
    console.warn("[pdf-agent-smoke] unable to write smoke result", sanitizeError(error));
  }
}
let obsidian;
try {
  obsidian = require("obsidian");
  result.require.obsidian = true;
} catch (error) {
  recordError("require:obsidian", error);
  writeResult();
  throw error;
}
let productionModule;
try {
  productionModule = require("./production-main.js");
  result.require.productionMain = true;
} catch (error) {
  recordError("require:production-main", error);
  writeResult();
  throw error;
}
const ProductionPlugin = productionModule && (productionModule.default || productionModule);
if (typeof ProductionPlugin !== "function") {
  const error = new Error("production-main.js did not export a plugin class");
  recordError("require:production-default-export", error);
  writeResult();
  throw error;
}
result.require.productionDefaultExport = true;
class SmokeInstrumentedPlugin extends ProductionPlugin {
  constructor(...args) {
    try {
      super(...args);
      result.constructor.reached = true;
    } catch (error) {
      recordError("constructor", error);
      writeResult();
      throw error;
    }
  }
  async onload(...args) {
    try {
      result.pluginOnloadReached = true;
      await super.onload(...args);
      recordCommand(this);
      await activateWorkbenchProbe(this);
      await waitForLayoutReady();
      recordDomHooks();
      writeResult();
    } catch (error) {
      recordError("onload", error);
      writeResult();
      if (!result.command.registered) {
        throw error;
      }
    }
  }
  async activateWorkbench(...args) {
    try {
      return await super.activateWorkbench(...args);
    } catch (error) {
      recordError("activateWorkbench", error);
      writeResult();
      throw error;
    }
  }
}
function recordCommand(plugin) {
  const registeredCommand = plugin.app.commands && plugin.app.commands.commands
    ? plugin.app.commands.commands[commandId]
    : undefined;
  result.command.registered = Boolean(registeredCommand);
  result.command.executable = Boolean(registeredCommand && (typeof registeredCommand.callback === "function" || typeof registeredCommand.checkCallback === "function"));
}
async function activateWorkbenchProbe(plugin) {
  result.workbench.attempted = true;
  const file = plugin.app.vault.getAbstractFileByPath(fixturePdf);
  if (!file) {
    throw new Error("fixture PDF not found in disposable smoke vault");
  }
  const view = await withTimeout(Promise.resolve(plugin.activateWorkbench(file)), 7000, "workbench activation timed out");
  result.workbench.activated = Boolean(view);
  result.workbench.fixtureOpened = Boolean(view);
}
function recordDomHooks() {
  if (typeof document === "undefined") {
    return;
  }
  for (const selector of requiredDomHooks) {
    result.domHooks[selector] = Boolean(document.querySelector(selector));
  }
}
function withTimeout(promise, timeoutMs, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
async function waitForLayoutReady() {
  await new Promise((resolve) => setTimeout(resolve, 250));
  if (typeof requestAnimationFrame === "function") {
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
}
module.exports = {
  ...productionModule,
  default: SmokeInstrumentedPlugin
};
/* PDF_CONTEXTUAL_ANNOTATION_AGENT_SMOKE_LOADER_END */
`);
}
