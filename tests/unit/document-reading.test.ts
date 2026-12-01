import { describe, expect, it } from "vitest";
import { decodeDocument } from "../../src/integration/document/formats";
import { locateDocumentQuote } from "../../src/integration/document/text-anchor";

describe("document reading", () => {
  it("decodes UTF-8, UTF-16 and GB18030 text and honors HTML charset", () => {
    expect(decodeDocument(new TextEncoder().encode("划线").buffer, false)).toBe("划线");
    expect(decodeDocument(Uint8Array.of(0xff, 0xfe, 0x12, 0x52, 0xbf, 0x7e).buffer, false)).toBe("划线");
    expect(decodeDocument(Uint8Array.of(0xd6, 0xd0, 0xce, 0xc4).buffer, false)).toBe("中文");
    const head = new TextEncoder().encode("<meta charset=iso-8859-15>");
    expect(decodeDocument(Uint8Array.of(...head, 0xa4).buffer, true)).toMatch(/€$/);
  });

  it("restores a repeated quote by offset and a displaced quote only when it is unique", () => {
    expect(locateDocumentQuote("one one", { start: 4, quote: "one" })).toBe(4);
    expect(locateDocumentQuote("A new one", { start: 0, quote: "one" })).toBe(6);
    expect(locateDocumentQuote("A one one", { start: 0, quote: "one" })).toBe(-1);
    expect(locateDocumentQuote("no match", { start: 0, quote: "one" })).toBe(-1);
  });
});
