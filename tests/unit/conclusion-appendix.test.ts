import { describe, expect, it } from "vitest";
import { appendConclusionEntry, splitConclusion } from "../../src/analysis/conclusion-appendix";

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
});
