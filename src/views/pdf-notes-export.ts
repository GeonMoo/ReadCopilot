import type { WorkbenchAnnotationViewModel } from "./pdf-workbench-controller";

export async function writePdfNotes(
  parent: string,
  pdfName: string,
  annotations: readonly WorkbenchAnnotationViewModel[],
  readCapture: (id: string) => Promise<ArrayBuffer>
): Promise<string> {
  const { mkdtemp, mkdir, rm, writeFile } = require("fs/promises") as typeof import("fs/promises");
  const { join } = require("path") as typeof import("path");
  const title = pdfName.replace(/\.[^.]+$/, "");
  const folderPrefix = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").slice(0, 72).trim() || "Document";
  const folder = await mkdtemp(join(parent, `${folderPrefix} - Reading notes - `));
  try {
    const ordered = [...annotations].sort((a, b) => a.page - b.page
      || (a.rects[0]?.top ?? 0) - (b.rects[0]?.top ?? 0)
      || (a.rects[0]?.left ?? 0) - (b.rects[0]?.left ?? 0));
    const kind = /\.pdf$/i.test(pdfName) ? "PDF" : "document";
    const chunks = [`# ${escapeMarkdown(title)}`, `Source ${kind}: ${escapeMarkdown(pdfName)}`];
    if (ordered.some(({ type }) => type === "region")) await mkdir(join(folder, "captures"));
    let page = 0;
    for (const [index, annotation] of ordered.entries()) {
      if (annotation.page !== page) {
        page = annotation.page;
        if (!annotation.textAnchor) chunks.push(`## Page ${page}`);
      }
      const number = index + 1;
      const isRegion = annotation.type === "region";
      chunks.push(`### ${isRegion ? "Region capture" : "Text annotation"} ${number}`);
      if (isRegion) {
        const image = `captures/page-${page}-${number}.png`;
        await writeFile(join(folder, image), new Uint8Array(await readCapture(annotation.annotationId)), { flag: "wx" });
        chunks.push(`![Region capture on page ${page}](${image})`);
      } else if (annotation.selectedText?.trim()) {
        chunks.push(quote(escapeMarkdown(annotation.selectedText.trim())));
      }
      const conclusion = annotation.analysisMarkdown?.trim();
      chunks.push("**Conclusion**", conclusion ? quote(conclusion) : "_No conclusion yet._");
    }
    const markdownPath = join(folder, "reading-notes.md");
    await writeFile(markdownPath, chunks.join("\n\n") + "\n", { flag: "wx" });
    return markdownPath;
  } catch (error) {
    await rm(folder, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

function quote(markdown: string): string {
  return markdown.split(/\r\n?|\n/).map((line) => line ? `> ${line}` : ">").join("\n");
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_\[\]<>#~]/g, "\\$&");
}
