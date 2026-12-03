import { beforeEach, describe, expect, it, vi } from "vitest";

const requestUrl = vi.hoisted(() => vi.fn());
vi.mock("obsidian", async (importOriginal) => ({
  ...await importOriginal<typeof import("obsidian")>(),
  requestUrl
}));

import { loadRemoteDocument, normalizeDocumentUrl, SHORTCUT_EXTENSION } from "../../src/integration/document/remote-document";

function response(body: string, contentType = "application/octet-stream", status = 200) {
  const bytes = new TextEncoder().encode(body).buffer;
  return { status, headers: { "Content-Type": contentType }, arrayBuffer: bytes, text: body, json: undefined };
}

describe("remote documents", () => {
  beforeEach(() => requestUrl.mockReset());

  it("normalizes safe web URLs used by shortcut files", () => {
    expect(SHORTCUT_EXTENSION).toBe("readlink");
    expect(normalizeDocumentUrl(" https://example.com/paper.pdf#page=2\n")).toBe("https://example.com/paper.pdf");
    expect(() => normalizeDocumentUrl("file:///paper.pdf")).toThrow(/HTTP or HTTPS/);
    expect(() => normalizeDocumentUrl("https://user:secret@example.com/paper.pdf")).toThrow(/credentials/);
    expect(() => normalizeDocumentUrl("not a URL")).toThrow(/valid document URL/);
  });

  it("loads and identifies PDF content by its signature", async () => {
    requestUrl.mockResolvedValue(response("%PDF-1.7 body", "text/plain"));

    const document = await loadRemoteDocument("https://arxiv.org/pdf/2503.06867");

    expect(document.extension).toBe("pdf");
    expect(document.url).toBe("https://arxiv.org/pdf/2503.06867");
    expect(requestUrl).toHaveBeenCalledWith({ url: document.url, method: "GET", throw: false });
  });

  it("identifies HTML from markup or MIME type", async () => {
    requestUrl.mockResolvedValueOnce(response("  <!doctype html><title>Paper</title>"));
    await expect(loadRemoteDocument("https://example.com/read")).resolves.toMatchObject({ extension: "html" });

    requestUrl.mockResolvedValueOnce(response("article text", "text/html; charset=utf-8"));
    await expect(loadRemoteDocument("https://example.com/read")).resolves.toMatchObject({ extension: "html" });

  });

  it("rejects failed, empty, and unsupported responses", async () => {
    requestUrl.mockResolvedValueOnce(response("missing", "text/plain", 404));
    await expect(loadRemoteDocument("https://example.com/missing")).rejects.toThrow(/HTTP 404/);

    requestUrl.mockResolvedValueOnce(response(""));
    await expect(loadRemoteDocument("https://example.com/empty")).rejects.toThrow(/empty/);

    requestUrl.mockResolvedValueOnce(response("plain text"));
    await expect(loadRemoteDocument("https://example.com/data.html")).rejects.toThrow(/HTML or PDF/);
  });
});
