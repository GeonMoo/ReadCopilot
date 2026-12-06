import { describe, expect, it } from "vitest";
import { appendConclusionEntry, linkConclusionAppendix, splitConclusion } from "../../src/analysis/conclusion-appendix";

describe("conclusion appendix", () => {
  it("preserves existing Markdown and ignores an appendix heading inside a code fence", () => {
    const original = "~~~markdown\r\n## appendix\r\n~~~\r\n\r\nSource text  \r\n";
    const first = appendConclusionEntry(original, "An idea\r\n\r\n## appendix");
    expect(first).toBe(original + "\r\n## appendix\r\n\r\n> An idea\r\n>\r\n> ## appendix\r\n");
    const second = appendConclusionEntry(first, "Another idea");
    expect(splitConclusion(second)).toEqual({
      conclusion: original + "\r\n",
      appendix: "## appendix\r\n\r\n> An idea\r\n>\r\n> ## appendix\r\n\r\n> Another idea\r\n"
    });
  });

  it("puts the appendix link before source annotations and leaves the conclusion text intact", () => {
    const body = "~~~markdown\r\n## Source annotations\r\n~~~\r\n\r\nOriginal conclusion.  \r\n\r\n";
    const sources = "## Source annotations\r\n\r\n- [[source]]\r\n";
    const linked = linkConclusionAppendix(body + sources);
    expect(linked).toBe(body + "## appendix\r\n\r\n[Open appendix](./appendix.md)\r\n\r\n" + sources);
    expect(splitConclusion(linked)).toEqual({ conclusion: body + sources });
  });
});
