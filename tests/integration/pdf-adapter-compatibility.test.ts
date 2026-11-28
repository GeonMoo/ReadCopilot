import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DisabledNativePdfAdapter } from "../../src/integration/pdf/native-pdf-adapter";
import { OwnedPdfSurfaceAdapter } from "../../src/integration/pdf/owned-pdf-view";

describe("PDF adapter compatibility decision", () => {
  it("keeps native disabled and owned fallback enabled according to the compatibility artifact", async () => {
    const artifact = readFileSync(".omx/artifacts/native-pdf-compatibility.md", "utf8");
    const native = new DisabledNativePdfAdapter();
    const owned = new OwnedPdfSurfaceAdapter({
      loadPdfLibrary: async () => ({
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 0,
            getPage: () => Promise.reject(new Error("no fixture pages"))
          })
        })
      }),
      createElement: (tag) => ({ tagName: tag, replaceChildren() {} }) as unknown as HTMLElementTagNameMap[typeof tag]
    });

    expect(artifact).toContain("Shipped v1 baseline: plugin-owned PDF surface.");
    expect(artifact).toContain("Native enablement: BLOCK.");
    expect(artifact).toContain("The plugin-owned PDF surface is the only approved shipped baseline for v1.");
    expect(native.kind).toBe("native");
    expect(native.nativeEnabled).toBe(false);
    expect(() => native.normalizeSelection({
      type: "text",
      page: 1,
      selectedText: "blocked",
      rects: [{ left: 1, top: 1, width: 1, height: 1 }]
    })).toThrow("disabled");
    await expect(native.navigateTo()).rejects.toThrow("disabled");
    expect(owned.kind).toBe("owned");
    expect(owned.nativeEnabled).toBe(false);
  });
});
