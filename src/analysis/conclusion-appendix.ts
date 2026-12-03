const heading = "## appendix";

export function splitConclusion(markdown: string): { conclusion: string; appendix?: string } {
  let fence = "";
  for (const match of markdown.matchAll(/^ {0,3}(?:(`{3,}|~{3,})([^\r\n]*)|(##[ \t]+appendix)[ \t]*\r?$)/gim)) {
    const [, marker, tail, appendixHeading] = match;
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && !tail.trim()) fence = "";
    } else if (!fence && appendixHeading) {
      const start = match.index;
      return { conclusion: markdown.slice(0, start), appendix: markdown.slice(start) };
    }
  }
  return { conclusion: markdown };
}

export function appendConclusionEntry(markdown: string, entry: string, chatId?: string): string {
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const { conclusion, appendix } = splitConclusion(markdown);
  const quotedEntry = entry.trim().split(/\r?\n/).map((line) => line ? "> " + line : ">").join(newline) + newline;
  let block = quotedEntry;
  if (chatId) {
    const opening = `<!-- pdf-agent-chat:${chatId} -->`;
    const closing = `<!-- /pdf-agent-chat:${chatId} -->`;
    block = opening + newline + quotedEntry + closing + newline;
    const start = appendix?.indexOf("\n" + opening) ?? -1;
    if (appendix && start >= 0) {
      const end = appendix.indexOf("\n" + closing, start + opening.length + 1);
      if (end >= 0) {
        const after = appendix.slice(end + closing.length + 1).replace(/^\r?\n/, "");
        return conclusion + appendix.slice(0, start + 1) + block + after;
      }
    }
  }
  const prefix = markdown && !markdown.endsWith(newline + newline)
    ? markdown + (markdown.endsWith(newline) ? newline : newline + newline)
    : markdown;
  const section = appendix ? "" : heading + newline + newline;
  return prefix + section + block;
}
