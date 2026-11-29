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
