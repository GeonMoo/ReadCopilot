import { SHORTCUT_EXTENSION } from "./remote-document";

export const READING_EXTENSIONS = ["txt", "html", "htm", "doc", "docx", SHORTCUT_EXTENSION];

export function isWordDocument(extension: string): boolean {
  return extension === "doc" || extension === "docx";
}

export function isReadingDocument(extension: string): boolean {
  return ["pdf", "md", ...READING_EXTENSIONS].includes(extension.toLowerCase());
}

export function readingDocumentKey(extension: string, digest: string, remote: boolean): string {
  return remote ? `url-${extension}-${digest}` : extension === "pdf" ? digest : `${extension}-${digest}`;
}

export function decodeDocument(bytes: ArrayBuffer, html: boolean): string {
  const prefix = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024));
  if (prefix[0] === 0xff && prefix[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (prefix[0] === 0xfe && prefix[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf) return new TextDecoder().decode(bytes);

  const charset = html && new TextDecoder().decode(prefix).match(/<meta\b[^>]*\bcharset\s*=\s*['"]?([\w-]+)/i)?.[1];
  if (charset) {
    try { return new TextDecoder(charset).decode(bytes); } catch (error) { if (!(error instanceof RangeError)) throw error; }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return new TextDecoder("gb18030").decode(bytes);
  }
}
