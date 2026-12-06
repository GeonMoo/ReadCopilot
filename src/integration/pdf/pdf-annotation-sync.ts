import { execFile } from "child_process";
import { existsSync } from "fs";
import { mkdtemp, readFile, realpath, rename, rm, rmdir, stat, writeFile } from "fs/promises";
import { homedir } from "os";
import { dirname, join } from "path";
import { promisify } from "util";
import { createPdfHash, PDF_SYNC_MARKER } from "../../domain/annotation";
import { denormalizeToViewportRect, type NormalizedRect, type ViewportRect, type ViewportTransform } from "../../domain/coordinates";

export const SYNCED_ANNOTATION_AUTHOR = "ReadCopilot";

export interface PdfSyncMark {
  readonly id: string;
  readonly page: number;
  readonly type: "highlight" | "underline" | "region";
  readonly rects: readonly ViewportRect[];
  readonly color: string;
  readonly text?: string;
  readonly legacyText?: string;
}

export function pdfSyncRect(rect: NormalizedRect, transform: ViewportTransform): ViewportRect {
  const { left, top, width, height } = denormalizeToViewportRect(rect, { ...transform, zoom: 1, rotationDegrees: 0 });
  const page = transform.pageBox;
  return { left: left / page.width, top: top / page.height, width: width / page.width, height: height / page.height };
}

export async function syncPdfAnnotations(path: string, hash: string, marks: readonly PdfSyncMark[], deleted: readonly string[]): Promise<{ updated: number; conflicts: number }> {
  if (!marks.length && !deleted.length) return { updated: 0, conflicts: 0 };
  const source = await realpath(path);
  const original = await readFile(source);
  if (await createPdfHash(original) !== hash) throw new Error("The PDF changed on disk. Reopen it before syncing annotations.");

  // Stage beside the target so replacing the complete PDF is atomic, including for linked folders.
  const folder = await mkdtemp(join(dirname(source), ".readcopilot-pdf-"));
  const staged = join(folder, "document.pdf");
  const request = join(folder, "marks.json");
  try {
    const { mode } = await stat(source);
    await writeFile(staged, original, { mode });
    const marker = `${PDF_SYNC_MARKER}${hash}\n`;
    await writeFile(request, JSON.stringify({ marks, deleted, marker, author: SYNCED_ANNOTATION_AUTHOR }));
    const notebook = join(homedir(), "anaconda3", "envs", "notebook", "python.exe");
    const python = process.env.READCOPILOT_PYTHON || (process.platform === "win32"
      ? (existsSync(notebook) ? notebook : "python.exe") : "python3");
    let stdout: string;
    try {
      ({ stdout } = await promisify(execFile)(python, ["-I", "-X", "utf8", "-c", PDF_WRITER, staged, request], {
        windowsHide: true, timeout: 90000
      }));
    } catch (error) {
      const reason = (error as { stderr?: string }).stderr?.trim().split(/\r?\n/).at(-1);
      throw new Error(reason || "PDF sync requires Python with PyMuPDF. Set READCOPILOT_PYTHON to its interpreter if needed.", { cause: error });
    }
    const result = JSON.parse(stdout) as { updated: number; conflicts: number };
    if (![result.updated, result.conflicts].every((count) => Number.isSafeInteger(count) && count >= 0)) {
      throw new Error("PDF sync returned an invalid result.");
    }
    if (result.updated === 0) return result;
    const updated = await readFile(staged);
    if (!updated.subarray(0, original.length).equals(original) || await createPdfHash(updated) !== hash) {
      throw new Error("PDF sync could not preserve the original revision.");
    }
    if (!(await readFile(source)).equals(original)) throw new Error("The PDF was edited while annotations were syncing. Try again.");
    try {
      await rename(staged, source);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
        throw new Error("The original PDF is in use or write-protected. Annotation changes are still saved in ReadCopilot.", { cause: error });
      }
      throw error;
    }
    return result;
  } finally {
    await Promise.all([staged, request].map((file) => rm(file, { force: true }).catch(() => undefined)));
    await rmdir(folder).catch(() => undefined);
  }
}

const PDF_WRITER = String.raw`
import hashlib, json, re, sys
from pathlib import Path

try:
    import pymupdf
except ImportError:
    sys.exit("PDF sync requires PyMuPDF in the selected Python environment.")

source, request = map(Path, sys.argv[1:])
data = json.loads(request.read_text(encoding="utf-8"))
marker = data["marker"].encode("ascii")
if marker not in source.read_bytes():
    with source.open("ab") as file:
        file.write(marker)

def mark_digest(mark):
    return hashlib.sha256(json.dumps(mark, sort_keys=True).encode()).hexdigest()

def native_digest(pdf, xref):
    keys = ("Subtype", "Rect", "QuadPoints", "C", "Contents", "RC", "T", "Subj", "F", "CA", "BS", "Border")
    return mark_digest([pdf.xref_get_key(xref, key) for key in keys])

def add_mark(page, mark):
    visible = page.rect * page.derotation_matrix
    width, height = visible.width, visible.height
    rects = [pymupdf.Rect(r["left"] * width, r["top"] * height,
                         (r["left"] + r["width"]) * width, (r["top"] + r["height"]) * height)
             for r in mark["rects"]]
    if not rects or any(rect.is_empty or rect.is_infinite for rect in rects):
        raise ValueError("Invalid PDF annotation coordinates.")
    if mark["type"] == "region":
        annotation = page.add_rect_annot(rects[0])
    elif mark["type"] == "highlight":
        annotation = page.add_highlight_annot(rects)
    elif mark["type"] == "underline":
        annotation = page.add_underline_annot(rects)
    else:
        raise ValueError("Invalid PDF annotation type.")
    color = tuple(bytes.fromhex(mark["color"][1:]))
    annotation.set_colors(stroke=tuple(value / 255 for value in color))
    annotation.set_info(title=data["author"], content=mark.get("text", ""))
    annotation.update(opacity=0.38 if mark["type"] == "highlight" else 1)
    return annotation

with pymupdf.open(source) as pdf:
    if not pdf.is_pdf or pdf.is_encrypted or pdf.metadata.get("encryption") or pdf.get_sigflags() > 0 or not pdf.can_save_incrementally():
        sys.exit("This PDF cannot be safely updated incrementally. It may be signed, encrypted, or damaged.")
    catalog = pdf.pdf_catalog()
    state_type, state = pdf.xref_get_key(catalog, "ReadCopilotSync")
    checkpoints = {} if state_type == "null" else json.loads(state)
    if not isinstance(checkpoints, dict) or any(
        not isinstance(entry, list) or len(entry) != 2 or
        any(not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest) for digest in entry)
        for entry in checkpoints.values()
    ):
        sys.exit("The PDF's annotation sync history could not be verified.")
    pending = {}
    for mark in data["marks"]:
        page = mark["page"]
        if not re.fullmatch(r"ann-[a-f0-9]{24}", mark["id"]) or not 1 <= page <= len(pdf):
            raise ValueError("Invalid PDF annotation ID or page.")
        name = "readcopilot-" + mark["id"]
        appearance = {key: value for key, value in mark.items() if key not in ("text", "legacyText")}
        pending.setdefault(page, {})[name] = (mark, appearance, mark_digest(appearance))
    deleted = {"readcopilot-" + key for key in data["deleted"]}
    updated = conflicts = 0
    for page in pdf:
        remaining = pending.get(page.number + 1, {})
        annotations = page.annot_xrefs()
        replies = {pdf.xref_get_key(xref, "IRT")[1] for xref, _, _ in annotations}
        for xref, _, name in annotations:
            if name not in deleted and name not in remaining:
                continue
            last = checkpoints.get(name)
            has_reply = f"{xref} 0 R" in replies
            if name in deleted:
                # Legacy marks lack a fingerprint of the PDF state before an external edit.
                if has_reply or not last or last[1] != native_digest(pdf, xref):
                    conflicts += 1
                    continue
                page.delete_annot(page.load_annot(xref))
                checkpoints.pop(name, None)
                updated += 1
                continue

            mark, appearance, digest = remaining.pop(name)
            text = mark.get("text", "")
            desired = mark_digest({**appearance, "text": text})
            if last and last[0] == desired:
                continue
            native = native_digest(pdf, xref)
            if last and last[1] != native:
                conflicts += 1
                continue
            annotation = page.load_annot(xref)
            previous = annotation.info["content"]
            stored = pdf.xref_get_key(xref, "ReadCopilotMark")[1]
            # Verify the excerpt on PDFs written before the one-sentence summaries.
            if not last and previous not in (text, mark.get("legacyText", "")):
                conflicts += 1
                continue
            if stored != digest and stored != mark_digest({**appearance, "text": previous}):
                old_color = annotation.colors.get("stroke")
                if old_color is None or len(old_color) != 3:
                    conflicts += 1
                    continue
                old_style = {**appearance, "color": "#" + bytes(round(value * 255) for value in old_color).hex()}
                if stored not in (mark_digest(old_style), mark_digest({**old_style, "text": previous})):
                    conflicts += 1
                    continue
                color = tuple(value / 255 for value in bytes.fromhex(mark["color"][1:]))
                annotation.set_colors(stroke=color)
                annotation.update()
            if previous != text or stored != digest:
                pdf.xref_set_key(xref, "Contents", pymupdf.get_pdf_str(text))
                pdf.xref_set_key(xref, "ReadCopilotMark", pymupdf.get_pdf_str(digest))
                updated += 1
            checkpoints[name] = [desired, native_digest(pdf, xref)]

        for name, (mark, appearance, digest) in remaining.items():
            desired = mark_digest({**appearance, "text": mark.get("text", "")})
            last = checkpoints.get(name)
            if last:
                # Absence of a previously synced annotation is an external deletion.
                conflicts += int(last[0] != desired)
                continue
            annotation = add_mark(page, mark)
            pdf.xref_set_key(annotation.xref, "NM", pymupdf.get_pdf_str(name))
            pdf.xref_set_key(annotation.xref, "ReadCopilotMark", pymupdf.get_pdf_str(digest))
            checkpoints[name] = [desired, native_digest(pdf, annotation.xref)]
            updated += 1
    if updated:
        pdf.xref_set_key(catalog, "ReadCopilotSync", pymupdf.get_pdf_str(json.dumps(checkpoints)))
        pdf.saveIncr()
print(json.dumps({"updated": updated, "conflicts": conflicts}))
`;
