import { describe, expect, it } from "vitest";
import { createPdfHash, PDF_SYNC_MARKER, sha256Hex } from "../../src/domain/annotation";
import { pdfSyncRect } from "../../src/integration/pdf/pdf-annotation-sync";

describe("PDF annotation sync", () => {
  it("keeps the original identity across incremental revisions and checks the original bytes", async () => {
    const original = "%PDF-1.7\noriginal\n%%EOF\n";
    const hash = await sha256Hex(original);
    const appended = `${PDF_SYNC_MARKER}${hash}\nannotation revision\n%%EOF\nexternal revision\n%%EOF\n`;
    const encode = (text: string) => new TextEncoder().encode(text);

    expect(await createPdfHash(encode(original + appended))).toBe(hash);
    const changed = encode(original.replace("original", "modified") + appended);
    expect(await createPdfHash(changed)).toBe(await sha256Hex(changed));
  });

  it("maps a normalized mark to the unrotated page without dropping the crop origin", () => {
    expect(pdfSyncRect({ left: 0.1, top: 0.1, width: 0.1, height: 0.2 }, {
      zoom: 2, rotationDegrees: 90,
      pageBox: { width: 200, height: 300 }, cropBox: { left: 20, top: 30, width: 200, height: 300 }
    })).toEqual({ left: 0.2, top: 0.2, width: 0.1, height: 0.2 });
  });
});
