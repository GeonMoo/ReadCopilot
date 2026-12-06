import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { writePdfNotes } from "../../src/views/pdf-notes-export";
import type { WorkbenchAnnotationViewModel } from "../../src/views/pdf-workbench-controller";

it("exports annotations in reading order with their conclusions and portable region images", async () => {
  const parent = await mkdtemp(join(tmpdir(), "pdf-notes-test-"));
  try {
    const annotation = (id: string, page: number, top: number, patch: Partial<WorkbenchAnnotationViewModel> = {}): WorkbenchAnnotationViewModel => ({
      annotationId: id, page, rects: [{ left: 0, top, width: 0.1, height: 0.1 }], type: "text",
      annotationCreatedAt: "2026-11-30", status: "PERSISTED", freshnessDepth: 0, ...patch
    });
    const entries = [
      annotation("last", 2, 0, { selectedText: "Waiting for analysis" }),
      annotation("region", 1, 0.5, { type: "region", analysisMarkdown: "The plot **supports** the result." }),
      annotation("text", 1, 0.1, { selectedText: "原文 [Figure 2]", analysisMarkdown: "Read the footnote.\n\n## appendix\n\n> My follow-up" })
    ];
    const png = Uint8Array.from([137, 80, 78, 71]);
    const readCapture = vi.fn(async () => png.buffer);
    const path = await writePdfNotes(parent, "论文 [Draft].pdf", entries, readCapture);
    expect(await readFile(path, "utf8")).toBe([
      "# 论文 \\[Draft\\]", "Source PDF: 论文 \\[Draft\\].pdf", "## Page 1", "### Text annotation 1",
      "> 原文 \\[Figure 2\\]", "**Conclusion**", "> Read the footnote.\n>\n> ## appendix\n>\n> > My follow-up",
      "### Region capture 2", "![Region capture on page 1](captures/page-1-2.png)", "**Conclusion**",
      "> The plot **supports** the result.", "## Page 2", "### Text annotation 3", "> Waiting for analysis",
      "**Conclusion**", "_No conclusion yet._"
    ].join("\n\n") + "\n");
    expect(await readFile(join(dirname(path), "captures", "page-1-2.png"))).toEqual(Buffer.from(png));
    expect(readCapture.mock.calls).toEqual([["region"]]);
    expect(await writePdfNotes(parent, "论文 [Draft].pdf", entries, readCapture)).not.toBe(path);
    const completed = await readdir(parent);
    await expect(writePdfNotes(parent, "论文 [Draft].pdf", entries, async () => { throw new Error("Capture missing"); }))
      .rejects.toThrow("Capture missing");
    expect(await readdir(parent)).toEqual(completed);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

it("exports an analysis article with verifiable citations and rejects ungrounded output", async () => {
  const parent = await mkdtemp(join(tmpdir(), "pdf-article-test-"));
  try {
    const entry = { rects: [], annotationCreatedAt: "2026-11-30", status: "PERSISTED", freshnessDepth: 0 } as const;
    const entries: WorkbenchAnnotationViewModel[] = [
      { ...entry, annotationId: "figure", page: 5, type: "region", analysisMarkdown: "Compare the two curves." },
      { ...entry, annotationId: "quote", page: 2, type: "text", selectedText: "The [source] claim." }
    ];
    const png = Uint8Array.from([137, 80, 78, 71]);
    const readCapture = vi.fn(async () => png.buffer);
    const generateArticle = vi.fn(async (_system: string, _evidence: string) =>
      "```markdown\n# 为什么要改变这个假设？\n\n核心假设 [[A1]]。对照见 [[A2]]。再次核对 [[A1]]。\n```");
    const path = await writePdfNotes(parent, "Paper.pdf", entries, readCapture, generateArticle);
    expect(path).toMatch(/analysis-article\.md$/);
    expect(generateArticle.mock.calls[0]?.[0]).toContain("局限");
    expect(JSON.parse(generateArticle.mock.calls[0]![1])).toEqual({
      document: "Paper.pdf",
      evidence: [
        { id: "A1", location: "第 2 页", excerpt: "The [source] claim." },
        { id: "A2", location: "第 5 页", conclusion: "Compare the two curves.", capture: "captures/page-5-2.png" }
      ]
    });
    const markdown = await readFile(path, "utf8");
    expect(markdown).toContain("核心假设 [A1 · 第 2 页](#a1)。对照见 [A2 · 第 5 页](#a2)。");
    expect(markdown.match(/^### A1$/gm)).toHaveLength(1);
    expect(markdown).toContain("> The \\[source\\] claim.");
    expect(markdown).toContain("![第 5 页框选截图](captures/page-5-2.png)");
    expect(await readFile(join(dirname(path), "captures", "page-5-2.png"))).toEqual(Buffer.from(png));
    const completed = await readdir(parent);
    await expect(writePdfNotes(parent, "Paper.pdf", entries, readCapture, async () => "# Draft\n\n[[A9]]"))
      .rejects.toThrow("unknown annotation (A9)");
    await expect(writePdfNotes(parent, "Paper.pdf", entries, readCapture, async () => "# Draft"))
      .rejects.toThrow("did not cite any annotations");
    expect(await readdir(parent)).toEqual(completed);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
