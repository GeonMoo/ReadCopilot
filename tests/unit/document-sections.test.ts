import { describe, expect, it, vi } from "vitest";
import { analyzeSections, sectionDepthLimit, sectionLayout } from "../../src/analysis/document-sections";

describe("document sections", () => {
  it("uses the base-10 page-count depth at each boundary", () => {
    expect([1, 10, 99, 100, 999, 1000].map(sectionDepthLimit)).toEqual([2, 2, 2, 3, 3, 4]);
  });

  it("covers the entire document in at most ten root sections and keeps subdivisions inside their parent", () => {
    const root = sectionLayout({ start: 1, end: 101 }, [], 1);
    expect(root).toHaveLength(10);
    expect(root[0].start).toBe(1);
    expect(root.at(-1)?.end).toBe(101);
    expect(root.slice(1).every((section, i) => section.start === root[i].end + 1)).toBe(true);
    const children = sectionLayout(root[1], [], 2);
    expect(children[0].start).toBe(root[1].start);
    expect(children.at(-1)?.end).toBe(root[1].end);
  });

  it("preserves sorted bookmark ranges and makes room for pages before the first bookmark", () => {
    const children = async () => [];
    const result = sectionLayout({ start: 1, end: 20 }, [
      { page: 9, title: "Results", children }, { page: 3, title: "Methods", children },
      { page: 21, title: "Invalid", children }
    ], 1);
    expect(result.map(({ start, end, title }) => [start, end, title])).toEqual([
      [1, 2, "第 1–2 页"], [3, 8, "Methods"], [9, 20, "Results"]
    ]);
  });

  it("splits multi-page ranges even when all bookmarks start on the first page", () => {
    const children = async () => [];
    const rootBookmark = { page: 1, title: "Document", children };
    const root = sectionLayout({ start: 1, end: 4 }, [rootBookmark], 1);
    expect(root.map(({ start, end }) => [start, end])).toEqual([[1, 2], [3, 4]]);
    expect(root[0].bookmark).toBe(rootBookmark);

    const childBookmark = { page: 3, title: "Subsection", children };
    const subsections = sectionLayout(root[1], [childBookmark, { ...childBookmark, title: "Same page" }], 2);
    expect(subsections.map(({ start, end }) => [start, end])).toEqual([[3, 3], [4, 4]]);
    expect(subsections[0].bookmark).toBe(childBookmark);
    expect(sectionLayout(subsections[0], [childBookmark], 3)).toHaveLength(1);
  });

  it("allows evidence-based boundaries while rejecting gaps and changes to bookmark boundaries", async () => {
    const children = async () => [];
    const fallback = sectionLayout({ start: 1, end: 10 }, [{ page: 6, title: "Results", children }], 1);
    const answer = [
      { start: 1, end: 4, title: "Overview", summary: "Scope of the paper" },
      { start: 5, end: 10, title: "Experiments", summary: "Measurement results" }
    ];
    const complete = vi.fn(async () => JSON.stringify(answer));
    const textAt = (page: number) => `Source text on page ${page}`;
    const signal = new AbortController().signal;
    const unbookmarked = sectionLayout({ start: 1, end: 10 }, [], 1);
    const analyzed = await analyzeSections(unbookmarked, false, textAt, complete, signal);
    expect(analyzed.map(({ start, end }) => [start, end])).toEqual([[1, 4], [5, 10]]);
    await expect(analyzeSections(fallback, true, textAt, complete, signal)).rejects.toThrow("Invalid document outline");
    answer[0].end = 5;
    answer[1].start = 6;
    const fixed = await analyzeSections(fallback, true, textAt, complete, signal);
    expect(fixed[1]).toMatchObject({ title: "Results", summary: "Measurement results" });
    answer[0].end = 4;
    await expect(analyzeSections(unbookmarked, false, textAt, complete, signal)).rejects.toThrow("Invalid document outline");
    await expect(analyzeSections(unbookmarked, false, textAt, complete, AbortSignal.abort())).rejects.toThrow();
    expect(complete).toHaveBeenCalledTimes(4);
  });
});
