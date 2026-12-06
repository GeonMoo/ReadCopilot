import { joinVaultPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";

export const APPENDIX_FILE = "appendix.md";
const heading = "## appendix";
const link = `[Open appendix](./${APPENDIX_FILE})`;

export function splitConclusion(markdown: string): { conclusion: string; appendix?: string } {
  let conclusion = markdown;
  let removed = 0;
  for (const { title, start, end } of sectionHeadings(markdown)) {
    if (title !== "appendix") continue;
    const separator = markdown.startsWith("\r\n", end) ? "\r\n" : "\n";
    const linked = separator + separator + link;
    const linkEnd = end + linked.length;
    if (!markdown.startsWith(linked, end) || (linkEnd < markdown.length && !markdown.startsWith(separator, linkEnd))) {
      return { conclusion: conclusion.slice(0, start - removed), appendix: markdown.slice(start) };
    }
    let after = linkEnd;
    for (let i = 0; i < 2 && markdown.startsWith(separator, after); i++) after += separator.length;
    conclusion = conclusion.slice(0, start - removed) + markdown.slice(after);
    removed += after - start;
  }
  return { conclusion };
}

function* sectionHeadings(markdown: string) {
  let fence = "";
  for (const match of markdown.matchAll(/^ {0,3}(?:(`{3,}|~{3,})([^\r\n]*)|##[ \t]+([^\r\n]+))/gm)) {
    const [, marker, tail, section] = match;
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && !tail.trim()) fence = "";
    } else if (!fence && section) {
      yield { title: section.trim().toLowerCase(), start: match.index, end: match.index + match[0].length };
    }
  }
}

export function linkConclusionAppendix(conclusion: string): string {
  const newline = conclusion.includes("\r\n") ? "\r\n" : "\n";
  const sources = Array.from(sectionHeadings(conclusion)).find(({ title }) => title === "source annotations");
  const index = sources?.start ?? conclusion.length;
  const before = conclusion.slice(0, index);
  const after = conclusion.slice(index);
  const padding = !before || before.endsWith(newline + newline) ? "" : before.endsWith(newline) ? newline : newline + newline;
  return before + padding + heading + newline + newline + link + newline + (after ? newline + after : "");
}

export async function readConclusionAppendix(fs: VaultFileSystem, directory: string, inline?: string): Promise<string | undefined> {
  const path = joinVaultPath(directory, APPENDIX_FILE);
  return await fs.exists(path) ? mergeAppendix(await fs.readText(path), inline) : inline;
}

function mergeAppendix(current: string, inline?: string): string {
  if (!inline || current.includes(inline.trimEnd())) return current;
  if (!current.trim()) return inline;
  const legacy = inline.replace(/^[^\n]*(?:\n|$)(?:[ \t]*\r?\n)*/, "");
  const newline = current.includes("\r\n") ? "\r\n" : "\n";
  const padding = current.endsWith(newline + newline) ? "" : current.endsWith(newline) ? newline : newline + newline;
  return legacy ? current + padding + legacy : current;
}

export async function readConclusionWithAppendix(fs: VaultFileSystem, directory: string): Promise<string | undefined> {
  const path = joinVaultPath(directory, "analysis.md");
  const markdown = await fs.exists(path) ? await fs.readText(path) : undefined;
  const { conclusion, appendix: inline } = splitConclusion(markdown ?? "");
  const appendix = await readConclusionAppendix(fs, directory, inline);
  if (!appendix) return markdown;
  return conclusion.trimEnd() ? conclusion.trimEnd() + "\n\n" + appendix : appendix;
}

export async function saveConclusionEntry(fs: VaultFileSystem, directory: string, entry: string, chatId?: string): Promise<void> {
  const analysisPath = joinVaultPath(directory, "analysis.md");
  const appendixPath = joinVaultPath(directory, APPENDIX_FILE);
  const analysisExists = await fs.exists(analysisPath);
  const markdown = analysisExists ? await fs.readText(analysisPath) : "";
  const { conclusion, appendix: inline } = splitConclusion(markdown);
  if (!(await fs.exists(directory))) await fs.mkdir(directory);
  // Keep the original text until the separate note exists and the link is committed.
  if (!(await fs.exists(appendixPath))) await fs.writeText(appendixPath, inline ?? heading + "\n");
  else if (inline) await fs.processText(appendixPath, (current) => mergeAppendix(current, inline));
  const linked = linkConclusionAppendix(conclusion);
  if (!analysisExists) await fs.writeText(analysisPath, linked);
  else if (linked !== markdown) {
    await fs.processText(analysisPath, (current) => {
      const updated = splitConclusion(current);
      if (updated.appendix !== inline) throw new Error("The appendix changed while it was being moved. Try again.");
      return linkConclusionAppendix(updated.conclusion);
    });
  }
  await fs.processText(appendixPath, (current) => appendConclusionEntry(current, entry, chatId));
}

export function appendConclusionEntry(markdown: string, entry: string, chatId?: string): string {
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const { conclusion, appendix } = splitConclusion(markdown);
  const quotedEntry = entry.trim().split(/\r?\n/).map((line) => line ? "> " + line : ">").join(newline) + newline;
  let block = quotedEntry;
  if (chatId) {
    const opening = `<!-- pdf-agent-chat:${chatId} -->`;
    const closing = `<!-- /pdf-agent-chat:${chatId} -->`;
    block = opening + newline + quotedEntry + closing + newline;
    const start = appendix?.indexOf("\n" + opening) ?? -1;
    if (appendix && start >= 0) {
      const end = appendix.indexOf("\n" + closing, start + opening.length + 1);
      if (end >= 0) {
        const after = appendix.slice(end + closing.length + 1).replace(/^\r?\n/, "");
        return conclusion + appendix.slice(0, start + 1) + block + after;
      }
    }
  }
  const prefix = markdown && !markdown.endsWith(newline + newline)
    ? markdown + (markdown.endsWith(newline) ? newline : newline + newline)
    : markdown;
  const section = appendix ? "" : heading + newline + newline;
  return prefix + section + block;
}
