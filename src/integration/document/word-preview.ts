import { FileSystemAdapter, Platform, type TFile, type Vault } from "obsidian";

let pendingConversion = Promise.resolve();

export function renderWordPreview(vault: Vault, file: TFile, signal: AbortSignal): Promise<ArrayBuffer> {
  const adapter = vault.adapter;
  if (!Platform.isDesktopApp || !Platform.isWin || !(adapter instanceof FileSystemAdapter)) {
    return Promise.reject(new Error("Word preview requires Obsidian for Windows and Microsoft Word."));
  }
  // Word's automation options are shared between conversions.
  const conversion = pendingConversion.then(() => exportPdf(adapter.getBasePath(), file.path, signal));
  pendingConversion = conversion.then(() => undefined, () => undefined);
  return conversion;
}

async function exportPdf(basePath: string, path: string, signal: AbortSignal): Promise<ArrayBuffer> {
  signal.throwIfAborted();
  const { execFile } = require("child_process") as typeof import("child_process");
  const { mkdtemp, readFile, rm, rmdir } = require("fs/promises") as typeof import("fs/promises");
  const { tmpdir } = require("os") as typeof import("os");
  const { join } = require("path") as typeof import("path");
  const { promisify } = require("util") as typeof import("util");
  const folder = await mkdtemp(join(tmpdir(), "readcopilot-word-"));
  const preview = join(folder, "preview.pdf");
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = Buffer.from(WORD_EXPORT, "utf16le").toString("base64");
  try {
    await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
      windowsHide: true,
      timeout: 90000,
      env: { ...process.env, READCOPILOT_WORD_SOURCE: join(basePath, path), READCOPILOT_WORD_PREVIEW: preview }
    });
    signal.throwIfAborted();
    const pdf = await readFile(preview);
    return new Uint8Array(pdf).buffer;
  } catch (error) {
    signal.throwIfAborted();
    throw new Error("Word preview could not be created. Check that Microsoft Word is installed and can open this file.", { cause: error });
  } finally {
    await rm(preview, { force: true }).catch(() => undefined);
    await rmdir(folder).catch(() => undefined);
  }
}

const WORD_EXPORT = String.raw`
$ErrorActionPreference = 'Stop'
$word = New-Object -ComObject Word.Application
$source = $null
$security = $word.AutomationSecurity
$links = $word.Options.UpdateLinksAtOpen
$printLinks = $word.Options.UpdateLinksAtPrint
$printFields = $word.Options.UpdateFieldsAtPrint
try {
  $word.AutomationSecurity = 3
  $word.DisplayAlerts = 0
  $word.Options.UpdateLinksAtOpen = $false
  $word.Options.UpdateLinksAtPrint = $false
  $word.Options.UpdateFieldsAtPrint = $false
  $source = $word.Documents.Open($env:READCOPILOT_WORD_SOURCE, $false, $true, $false)
  # Include the document properties alongside the rendered pages.
  $source.ExportAsFixedFormat($env:READCOPILOT_WORD_PREVIEW, 17, $false, 0, 0, 1, 1, 0, $true)
} finally {
  try { if ($source) { $source.Close([ref]0) } } finally {
    $word.AutomationSecurity = $security
    $word.Options.UpdateLinksAtOpen = $links
    $word.Options.UpdateLinksAtPrint = $printLinks
    $word.Options.UpdateFieldsAtPrint = $printFields
    $word.Quit([ref]0)
  }
}
`;
