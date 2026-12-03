import { describe, expect, it, vi } from "vitest";
import { decorateGraph, evidenceAppearance } from "../../src/views/knowledge-graph";
import type { PositionIndexEntry } from "../../src/storage/position-index";

describe("knowledge graph appearance", () => {
  it("labels evidence in place, honors native color groups and restores the renderer on unload", () => {
    const id = "ann-" + "a".repeat(24);
    const root = "PDF Notes";
    const directory = root + "/pdf-hash/annotations/" + id + "/analysis/";
    const row: PositionIndexEntry = {
      annotationId: id, pdfHash: "pdf-hash", pdfPath: "Papers/Hybrid Agent.pdf", page: 16, rects: [],
      selectedText: "HybridLink maps hidden states."
    };
    const analysis = directory + "analysis.md";
    const reference = directory + "references.md";
    const userColor = { a: 1, rgb: 123 };
    const node = { id: analysis, color: userColor as typeof userColor | null, text: { text: "analysis" }, getDisplayText: () => "analysis" };
    const setData = vi.fn(() => { node.color = null; });
    const renderer = { nodes: [node], setData, changed: vi.fn() };
    const describe = (path: string) => evidenceAppearance(path, root, { [id]: row });
    const graph = decorateGraph(renderer, describe);
    expect(node.id).toBe(analysis);
    expect(node.text.text).toBe("解读 · HybridLink maps hidden states.");
    expect(node.color).toBe(userColor);
    expect(describe(reference)?.color).not.toEqual(describe(analysis)?.color);
    expect(evidenceAppearance(reference, root, { [id]: { ...row, selectedText: undefined } })?.title)
      .toBe("参考 · p.16 · Hybrid Agent");
    expect(describe("Unrelated/analysis.md")).toBeUndefined();
    renderer.setData();
    expect(node.color).toEqual(describe(analysis)?.color);
    graph.stop();
    expect(renderer.setData).toBe(setData);
    expect(node.text.text).toBe("analysis");
    expect(node.color).toBeNull();
  });
});
