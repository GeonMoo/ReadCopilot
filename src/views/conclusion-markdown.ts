import { splitConclusion } from "../analysis/conclusion-appendix";

// Match Markdown code and native math first so their LaTeX stays intact.
const tokens = new RegExp([
  String.raw`^ {0,3}(?<fence>(?<marker>\x60|~)\k<marker>{2,})[^\r\n]*(?:\r?\n|$)[\s\S]*?(?:^ {0,3}\k<fence>\k<marker>*[ \t]*$|(?![\s\S]))`,
  String.raw`^(?: {4}|\t)[^\r\n]*`,
  String.raw`(?<ticks>\x60+)(?!\x60)[\s\S]*?[^\x60]\k<ticks>(?!\x60)|\x60+`,
  String.raw`\\[\\$\x60]`,
  String.raw`\$\$(?:\\[\s\S]|[^\\])*?\$\$`,
  String.raw`\$(?![\s$])(?:\\[^\r\n]|[^\\$\r\n])+?\$(?!\d)`,
  String.raw`\\\((?<inline>(?:\\[^)\r\n]|[^\\\r\n])+)\\\)`,
  String.raw`\\\[(?<block>(?:\\[^\]]|[^\\])+)\\\]`
].join("|"), "gm");

export function normalizeConclusionMath(markdown: string): string {
  return markdown.replace(tokens, (match, ...args: unknown[]) => {
    const { inline, block } = args.at(-1) as { inline?: string; block?: string };
    if (inline?.trim()) {
      return `$${inline.trim()}$`;
    }
    if (block?.trim()) {
      return `$$${block}$$`;
    }
    return match;
  });
}
const sentences = new Intl.Segmenter("zh", { granularity: "sentence" });
const summaryLine = /^\*\*一句话摘要[：:]\*\*[ \t]*(\S[^\r\n]*)/u;

export function annotationSummary(markdown?: string): string | undefined {
  if (!markdown?.trim()) return;
  const explicit = summaryLine.exec(markdown.trimStart())?.[1];
  // shortcut: older analyses use their opening takeaway until regenerated with a dedicated summary.
  const lines = explicit ? [explicit] : conclusionLines(markdown);
  const opening = explicit ?? lines.find((line) => !/^[“"]/u.test(line));
  const takeaway = opening?.startsWith("- ")
    ? lines.find((line) => /^-\s+\*\*主句直解(?:\*\*)?[：:]/u.test(line)) ?? opening
    : opening;
  const text = takeaway && plainConclusionLine(takeaway);
  if (text) return sentences.segment(text)[Symbol.iterator]().next().value?.segment.trim();
}

export function conclusionExcerpt(markdown: string): string {
  const body = markdown.trimStart().replace(summaryLine, "");
  const text = conclusionLines(body).map(plainConclusionLine).join(" ").replace(/\s+/gu, " ").trim();
  const characters = [...text];
  return characters.length > 200 ? characters.slice(0, 200).join("").trimEnd() + "…" : text;
}

function conclusionLines(markdown: string): string[] {
  const [body] = splitConclusion(markdown).conclusion.split(/^## Source annotations\s*$/im, 1);
  return body.replace(tokens, (match) => /^(?: {0,3}(?:`{3}|~{3})|\$\$)/u.test(match) ? "" : match)
    .split(/\r?\n/).map((line) => line.trim().replace(/^(?:>\s*)+/u, ""))
    .filter((line) => line && !/^(?:#|\[!|[-*_]{3,}$)/u.test(line));
}

function plainConclusionLine(line: string): string {
  return line.replace(/^[-*+]\s+|^\d+[.)]\s+/u, "")
    .replace(/^(?:\*\*)?(?:一句话摘要|核心结论|主要结论|主句直解)(?:\*\*)?[：:](?:\*\*)?\s*/u, "")
    .replace(/(\*\*|__|`)(.*?)\1/gu, "$2")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1").trim();
}
