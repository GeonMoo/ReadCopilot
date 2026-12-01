import type { PdfChatSearchHit } from "./provider/analysis-provider";

export function searchPdfText(
  pages: readonly { page: number; text: string }[], terms: readonly string[]
): PdfChatSearchHit[] {
  const normalizedPages = pages.map(({ page, text }) => ({ page, text: normalizePdfText(text) }));
  const matches: { page: number; start: number; end: number; excerpt: string }[] = [];
  for (const term of terms) {
    const query = normalizePdfText(term);
    if (!query) continue;
    const pattern = new RegExp(query.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&"), "iu");
    let hits = 0;
    for (const { page, text } of normalizedPages) {
      const match = pattern.exec(text);
      if (!match) continue;
      const start = Math.max(0, match.index - 180);
      const end = Math.min(text.length, match.index + match[0].length + 320);
      if (matches.some((hit) => hit.page === page && match.index >= hit.start && match.index < hit.end)) continue;
      const excerpt = (start ? "…" : "") + text.slice(start, end).trim() + (end < text.length ? "…" : "");
      matches.push({ page, start, end, excerpt });
      if (++hits === 4) break;
    }
  }
  return matches.map(({ page, excerpt }) => ({ page, excerpt }));
}

function normalizePdfText(text: string): string {
  return text.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s*-\s*/g, "-").replace(/\s+/g, " ").trim();
}
