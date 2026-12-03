import { requestUrl } from "obsidian";

export const SHORTCUT_EXTENSION = "readlink";

export type RemoteDocument = {
  readonly url: string;
  readonly extension: "html" | "pdf";
  readonly bytes: ArrayBuffer;
};

export function normalizeDocumentUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Enter a valid document URL.");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new Error("Document URLs must use HTTP or HTTPS without embedded credentials.");
  }
  url.hash = "";
  return url.href;
}

export async function loadRemoteDocument(shortcutContents: string): Promise<RemoteDocument> {
  const url = normalizeDocumentUrl(shortcutContents);
  const response = await requestUrl({ url, method: "GET", throw: false });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Unable to load document (HTTP ${response.status}).`);
  }
  if (response.arrayBuffer.byteLength === 0) throw new Error("The document response was empty.");

  const extension = detectExtension(response.arrayBuffer, response.headers);
  if (!extension) throw new Error("The URL did not return an HTML or PDF document.");
  return { url, extension, bytes: response.arrayBuffer };
}

function detectExtension(bytes: ArrayBuffer, headers: Record<string, string>): "html" | "pdf" | undefined {
  const prefix = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 512));
  if (new TextDecoder("latin1").decode(prefix.slice(0, 5)) === "%PDF-") return "pdf";

  const text = new TextDecoder().decode(prefix).trimStart();
  if (/^<(?:!doctype\s+html|html|head|body)(?:\s|>)/i.test(text)) return "html";

  const contentType = Object.entries(headers).find(([name]) => name.toLowerCase() === "content-type")?.[1];
  const mime = contentType?.split(";", 1)[0].trim().toLowerCase();
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/html" || mime === "application/xhtml+xml") return "html";
}
