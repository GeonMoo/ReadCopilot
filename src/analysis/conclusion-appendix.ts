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

export function appendConclusionEntry(markdown: string, entry: string): string {
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const prefix = markdown && !markdown.endsWith(newline + newline)
    ? markdown + (markdown.endsWith(newline) ? newline : newline + newline)
    : markdown;
  const section = splitConclusion(markdown).appendix ? "" : heading + newline + newline;
  const quotedEntry = entry.trim().split(/\r?\n/).map((line) => line ? "> " + line : ">").join(newline);
  return prefix + section + quotedEntry + newline;
}
