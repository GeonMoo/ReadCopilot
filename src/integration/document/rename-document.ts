import { normalizePath, type App, type TFile } from "obsidian";
import { loadObsidianPdfJs } from "../pdf/owned-pdf-view";
import { decodeDocument, isWordDocument } from "./formats";
import { htmlNamingEvidence } from "./html-preview";
import { loadRemoteDocument, SHORTCUT_EXTENSION } from "./remote-document";
import { renderWordPreview } from "./word-preview";

interface NamingDetails {
  readonly title?: string;
  readonly year?: string;
  readonly author?: string;
}

type InferDetails = (openingText: string) => Promise<unknown>;

export async function renameDocument(
  app: App,
  file: TFile,
  inferDetails: InferDetails,
  loadPdf = loadObsidianPdfJs
): Promise<string> {
  const details: NamingDetails = await readDocumentDetails(app, file, inferDetails, loadPdf).catch(() => ({}));
  const existing = /^(.*?)_([12]\d{3}|UnknownYear)_([^_]+?)(?: \(\d+\))?$/.exec(file.basename);
  const title = details.title ?? namePart(existing?.[1] ?? file.basename, 150) ?? "Untitled";
  const year = details.year ?? existing?.[2] ?? "UnknownYear";
  const author = details.author ?? authorPart(existing?.[3]) ?? "UnknownAuthor";
  const folder = file.path.slice(0, file.path.lastIndexOf("/") + 1);
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? "" : " (" + index + ")";
    const path = normalizePath(folder + title + "_" + year + "_" + author + suffix + "." + file.extension);
    if (path === file.path) return file.name;
    const sibling = file.parent?.children.find((entry) => entry.path.toLowerCase() === path.toLowerCase());
    if (sibling === file) return file.name;
    if (sibling || await app.vault.adapter.exists(path)) continue;
    try {
      await app.fileManager.renameFile(file, path);
      return file.name;
    } catch (error) {
      if (file.path === path || !await app.vault.adapter.exists(path)) throw error;
    }
  }
}

async function readDocumentDetails(app: App, file: TFile, inferDetails: InferDetails, loadPdf: typeof loadObsidianPdfJs) {
  const extension = file.extension.toLowerCase();
  if (extension === "md") {
    const cache = app.metadataCache.getFileCache(file);
    const properties: Readonly<Record<string, unknown>> | undefined = cache?.frontmatter;
    const details = {
      title: namePart(properties?.title, 150) ?? namePart(cache?.headings?.find(({ level }) => level === 1)?.heading, 150),
      author: authorPart(properties?.authors) ?? authorPart(properties?.author),
      year: yearPart([properties?.year, properties?.published, properties?.date])
    };
    return inferMissing(details, async () => {
      const text = await app.vault.cachedRead(file);
      return text.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
    }, inferDetails);
  }
  const word = isWordDocument(extension);
  const remote = extension === SHORTCUT_EXTENSION ? await loadRemoteDocument(await app.vault.cachedRead(file)) : undefined;
  const format = remote?.extension ?? extension;
  if (word || format === "pdf") {
    const bytes = word
      ? await renderWordPreview(app.vault, file, new AbortController().signal)
      : remote?.bytes ?? await app.vault.readBinary(file);
    return readPdfDetails(bytes, inferDetails, loadPdf, !word);
  }

  const html = format === "html" || format === "htm";
  const text = decodeDocument(remote?.bytes ?? await app.vault.readBinary(file), html);
  if (!html) return inferMissing({}, () => text, inferDetails);
  const evidence = htmlNamingEvidence(app.workspace.containerEl.ownerDocument, text);
  return inferMissing({
    title: namePart(evidence.title, 150),
    author: authorPart(evidence.author),
    year: yearPart(evidence.dates)
  }, () => evidence.text, inferDetails);
}

async function readPdfDetails(
  bytes: ArrayBuffer,
  inferDetails: InferDetails,
  loadPdf: typeof loadObsidianPdfJs,
  usePdfDates: boolean
): Promise<NamingDetails> {
  const pdfjs = await loadPdf();
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes) });
  try {
    const pdf = await task.promise;
    const metadata = await pdf.getMetadata?.().catch(() => undefined);
    const xmp = (key: string) => metadata?.metadata?.get(key);
    const info = metadata?.info;
    const title = namePart(xmp("dc:title"), 150) ?? namePart(info?.Title, 150);
    // Word's temporary PDF may record the export time as its creation date.
    const year = usePdfDates ? yearPart([xmp("prism:publicationdate"), xmp("dc:date"), xmp("xmp:createdate"), info?.CreationDate]) : undefined;
    const author = authorPart(xmp("dc:creator")) ?? authorPart(info?.Author);
    return await inferMissing({ title, year, author }, () => pdf.getPage(1)
      .then((page) => page.getTextContent())
      .then(({ items }) => items.map(({ str, hasEOL }) => (str ?? "") + (hasEOL ? "\n" : " ")).join("")), inferDetails);
  } finally {
    await task.destroy?.().catch(() => undefined);
  }
}

async function inferMissing(
  details: NamingDetails,
  getText: () => Promise<string> | string,
  inferDetails: InferDetails
): Promise<NamingDetails> {
  const { title, year, author } = details;
  if (title && year && author) return details;
  const text = await Promise.resolve().then(getText).catch(() => "");
  const excerpt = text.trim().slice(0, 6000);
  if (!excerpt) return details;
  const inferred = await inferDetails(excerpt).catch(() => undefined);
  const fields = inferred && typeof inferred === "object" ? inferred as Readonly<Record<string, unknown>> : {};
  return { title: title ?? namePart(fields.title, 150), year: year ?? yearPart(fields.year), author: author ?? authorPart(fields.author) };
}

function authorPart(value: unknown): string | undefined {
  const listSeparator = /[;；、\r\n]+/;
  const authors = Array.isArray(value) ? value
    : typeof value === "string" ? value.split(listSeparator.test(value) ? listSeparator : /[,，]|\s+(?:and|&)\s+/i)
    : [];
  const names = authors.filter((name): name is string => typeof name === "string" && Boolean(name.trim()));
  const first = names[0]?.trim();
  if (!first) return;
  const abbreviated = /\s+et al\.?$/i.exec(first);
  if (names.length === 1 && !abbreviated) return namePart(first, 75);
  const lead = namePart(abbreviated ? first.slice(0, abbreviated.index) : first, 150);
  if (!lead) return;
  const familyName = /[,，]/.test(lead) ? lead.split(/[,，]/, 1)[0] : lead.split(" ").at(-1);
  const safeFamilyName = namePart(familyName, 69);
  return safeFamilyName ? safeFamilyName + " et al" : undefined;
}

function namePart(value: unknown, byteLimit: number): string | undefined {
  if (Array.isArray(value)) value = value.filter((item): item is string => typeof item === "string").join(", ");
  if (typeof value !== "string") return;
  const clean = value.normalize("NFC").replace(/[<>:"/\\|?*[\]#^_\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  if (!clean || /^(?:untitled(?: document)?|unknown(?: author)?|anonymous|n ?a|none|null|administrator|microsoft (?:word|office)(?:\b.*)?|adobe acrobat(?:\b.*)?)$/i.test(clean)) return;
  const encoder = new TextEncoder();
  let result = "";
  let bytes = 0;
  for (const character of clean) {
    bytes += encoder.encode(character).length;
    if (bytes > byteLimit) break;
    result += character;
  }
  return result.replace(/[. ]+$/g, "");
}

function yearPart(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.map(yearPart).find((year) => year !== undefined);
  if (typeof value !== "number" && typeof value !== "string") return;
  return /^(?:D:)?([12]\d{3})(?:$|[-/T]|\d{2})/.exec(String(value).trim())?.[1];
}
