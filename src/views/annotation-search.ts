import { DEFAULT_TEXT_MARK } from "../domain/annotation";
import type { WorkbenchAnnotationViewModel } from "./pdf-workbench-controller";

export function annotationColor(annotation: WorkbenchAnnotationViewModel): string {
  return annotation.colorOverride ?? annotation.textMark?.color ?? DEFAULT_TEXT_MARK.color;
}

export function matchingAnnotations(annotations: readonly WorkbenchAnnotationViewModel[], query: string, filter = ""): readonly WorkbenchAnnotationViewModel[] {
  const filtered = filter.startsWith("#")
    ? annotations.filter((annotation) => annotationColor(annotation) === filter)
    : filter
      ? annotations.filter((annotation) => (annotation.type === "region" ? "capture" : (annotation.textMark ?? DEFAULT_TEXT_MARK).style) === filter)
      : annotations;
  const pattern = annotationSearchPattern(query);
  if (!pattern) {
    return filtered;
  }
  return filtered.filter(({ selectedText, analysisMarkdown, appendixMarkdown }) =>
    pattern.test(selectedText ?? "") || matchesConclusion(analysisMarkdown ?? "", pattern) || matchesConclusion(appendixMarkdown ?? "", pattern)
  );
}

export function annotationSearchPattern(query: string): RegExp | null {
  const term = query.trim();
  return term ? new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "iu") : null;
}

export function matchesConclusion(markdown: string, pattern: RegExp): boolean {
  return pattern.test(markdown.replace(/(\*\*|__|`)(.*?)\1/g, "$2"));
}

export function highlightSearchMatches(container: HTMLElement, pattern: RegExp | null): void {
  for (const mark of Array.from(container.querySelectorAll("mark.pdf-agent-search-hit"))) {
    const parent = mark.parentNode;
    mark.replaceWith(...Array.from(mark.childNodes));
    parent?.normalize();
  }
  if (!pattern) {
    return;
  }

  const document = container.ownerDocument;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const runs: Array<{ node: Text; start: number; end: number }> = [];
  let text = "";
  let previousBlock: Element | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!node.data || node.parentElement?.closest("script, style, svg, [hidden]")) {
      continue;
    }
    const block = node.parentElement?.closest("p, li, td, th, pre, h1, h2, h3, h4, h5, h6") ?? null;
    if (runs.length && block !== previousBlock) {
      text += "\n";
    }
    const start = text.length;
    text += node.data;
    runs.push({ node, start, end: text.length });
    previousBlock = block;
  }

  let index = runs.length - 1;
  const matches = Array.from(text.matchAll(new RegExp(pattern.source, pattern.flags + "g")));
  for (const match of matches.reverse()) {
    const start = match.index;
    const end = start + match[0].length;
    while (index >= 0 && runs[index].start >= end) {
      index--;
    }
    for (let i = index; i >= 0 && runs[i].end > start; i--) {
      const run = runs[i];
      const from = Math.max(start - run.start, 0);
      const to = Math.min(end, run.end) - run.start;
      const fragment = run.node.splitText(from);
      fragment.splitText(to - from);
      const mark = document.createElement("mark");
      mark.className = "pdf-agent-search-hit";
      fragment.replaceWith(mark);
      mark.append(fragment);
    }
  }
}

