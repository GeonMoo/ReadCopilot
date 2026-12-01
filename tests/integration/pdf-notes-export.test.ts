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
