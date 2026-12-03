export type MaterialKind = "annotation" | "conclusion" | "node" | "note";

export interface Citation {
  readonly key: string;
  readonly path: string;
  readonly kind: MaterialKind;
  readonly label: string;
  readonly digest: string;
}

export interface Finding {
  readonly id: string;
  readonly kind: "finding" | "association" | "hypothesis";
  readonly text: string;
  readonly missing?: string;
  readonly citations: readonly Citation[];
}

export interface NodeVersion {
  readonly id: string;
  readonly question: string;
  readonly createdAt: string;
  readonly path: string;
  readonly previous?: string;
  readonly markdown: string;
  readonly findings: readonly Finding[];
}

export interface FindingChange {
  readonly id: string;
  readonly before?: string;
  readonly after?: Finding;
  readonly reason: string;
  readonly conflict: boolean;
}

const nodeMarker = /^<!-- readcopilot:node ([a-f0-9]{64}) -->\r?$/m;
export const nodeProperty = "readcopilot-knowledge-node";
export const knowledgeMapsFolder = "Knowledge Maps";
const insertionPoint = "<!-- readcopilot:findings -->";
export const pendingVersion = "0".repeat(64);

export function nodeVersionId(markdown: string): string | undefined {
  return nodeMarker.exec(markdown)?.[1];
}

export function stampNode(markdown: string, version: string): string {
  if (!nodeVersionId(markdown)) throw new Error("This note has lost its knowledge node marker.");
  return markdown.replace(nodeMarker, (_line, _old) => marker(version) + (_line.endsWith("\r") ? "\r" : ""));
}

export function createNode(id: string, title: string, findings: readonly Finding[]): string {
  return ["---", nodeProperty + ": " + id, "---", "", marker(pendingVersion), "", "# " + safeText(title), "",
    insertionPoint, findings.map(block).join("\n\n"), ""].join("\n");
}

export function findingBody(finding: Finding): string {
  const citations = finding.citations.map(compactCitation).join(" · ");
  return separatedFindingBody(finding, citations ? "*来源* · " + citations : "");
}

function separatedFindingBody(finding: Finding, citations: string): string {
  const { label, missing } = findingParts(finding);
  return [label, knowledgeMarkdown(finding.text), missing, citations].filter(Boolean).join("\n\n");
}

function findingParts(finding: Finding) {
  return {
    label: { finding: "", association: "**推荐关联**", hypothesis: "**待验证关联**" }[finding.kind],
    missing: finding.missing ? "缺少的证据：" + safeText(finding.missing) : ""
  };
}

function matchesGeneratedBody(finding: Finding, body: string): boolean {
  const citations = finding.citations.map((citation) => citationLink(citation)).join(" · ");
  const { label, missing } = findingParts(finding);
  const legacy = (label ? label + " " : "") + safeText(finding.text) + (missing ? " " + missing : "") + " " + citations;
  return body === findingBody(finding) || body === separatedFindingBody(finding, citations) || body === legacy;
}

function compactCitation(citation: Citation): string {
  const pdf = /^(.*?)(?:_\d{4}_[^_]+)?\.pdf( · p\. \d+)? · (历史解读|原始标注)$/i.exec(citation.label);
  return pdf ? citationLink(citation, pdf[1] + (pdf[2] ?? "")) + "（" + pdf[3] + "）" : citationLink(citation);
}

function citationLink(citation: Citation, display = citation.label): string {
  const label = display.replace(/[\[\]|\r\n]/g, " ");
  if (!/[#[\]|]/.test(citation.path)) {
    return "[[" + citation.path.replace(/\.md$/i, "") + "|" + label + "]]";
  }
  const target = citation.path.split("/").map(encodeURIComponent).join("/").replace(/[()]/g, (char) => char === "(" ? "%28" : "%29");
  return "[" + label + "](" + target + ")";
}

export function sameFinding(a: Finding, b: Finding): boolean {
  return findingBody(a) === findingBody(b) &&
    a.citations.every(({ digest }, index) => digest === b.citations[index]?.digest) &&
    a.citations.length === b.citations.length;
}

export function proposedChanges(current: string, previous: NodeVersion, proposed: readonly Finding[],
  reasons: ReadonlyMap<string, string>): FindingChange[] {
  const old = new Map(previous.findings.map((finding) => [finding.id, finding]));
  const next = new Map(proposed.map((finding) => [finding.id, finding]));
  return [...new Set([...old.keys(), ...next.keys()])].flatMap((id) => {
    const prior = old.get(id);
    const after = next.get(id);
    const before = findBlock(current, id)?.body;
    const baseline = prior && findBlock(previous.markdown, id)?.body;
    if (prior && after && sameFinding(prior, after)) return [];
    return [{ id, before, after, reason: reasons.get(id) ?? "", conflict: Boolean(prior && (before !== baseline ||
      (baseline !== undefined && !matchesGeneratedBody(prior, baseline)))) }];
  });
}

export function applyChanges(current: string, previous: NodeVersion, changes: readonly FindingChange[]) {
  const findings = new Map(previous.findings.map((finding) => [finding.id, finding]));
  const additions: string[] = [];
  let markdown = current;
  for (const change of changes) {
    const existing = findBlock(markdown, change.id);
    if (change.after) {
      findings.set(change.id, change.after);
      if (!existing) additions.push(block(change.after));
    } else {
      findings.delete(change.id);
    }
    if (existing) {
      markdown = markdown.slice(0, existing.index) + (change.after ? block(change.after) + existing.eol : "") +
        markdown.slice(existing.index + existing.length);
    }
  }
  if (additions.length) {
    const anchor = markdown.indexOf(insertionPoint);
    if (anchor < 0) throw new Error("Restore the knowledge node findings marker before adding findings.");
    const end = anchor + insertionPoint.length;
    markdown = markdown.slice(0, end) + "\n\n" + additions.join("\n\n") + markdown.slice(end);
  }
  return { markdown, findings: [...findings.values()] };
}

export function knowledgeNodeTitle(value: string): string {
  const stem = value.replace(/\.md\s*$/i, "").replace(/[<>:"/\\|?*#[\]\u0000-\u001f]/g, " ").trim().replace(/\s+/g, " ").slice(0, 90)
    .replace(/^[. ]+|[. ]+$/g, "");
  return stem && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem) ? stem : "Knowledge node";
}

export function knowledgeMarkdown(markdown: string): string {
  // Keep generated text from introducing node markers, HTML or extra citation links.
  return markdown.replace(/^<!-- readcopilot:/gm, "&lt;!-- readcopilot:")
    .replace(/^ {0,3}(?<fence>(?<marker>`|~)\k<marker>{2,})[^\n]*(?:\n|$)[\s\S]*?(?:(?<close>^ {0,3}\k<fence>\k<marker>*[ \t]*(?=\r?$))|(?![\s\S]))|(?<ticks>`+)[^\n]*?\k<ticks>|\\\[[\s\S]*?\\\]|<|\\*\[/gm,
      (match: string, fence: string | undefined, _marker: string | undefined, close: string | undefined) => {
        if (fence) return close === undefined ? match.trimEnd() + "\n" + fence : match;
        if (match === "<") return "&lt;";
        return match.endsWith("[") ? "\\[" : match;
      });
}

function safeText(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/</g, "&lt;").replace(/\\*\[/g, "\\[").trim();
}

function marker(version: string): string {
  return "<!-- readcopilot:node " + version + " -->";
}

function block(finding: Finding): string {
  return "<!-- readcopilot:begin " + finding.id + " -->\n" + findingBody(finding) + "\n<!-- readcopilot:end " + finding.id + " -->";
}

function findBlock(markdown: string, id: string) {
  if (!/^f[a-f0-9]+$/.test(id)) throw new Error("Invalid knowledge finding ID.");
  const pattern = new RegExp("^<!-- readcopilot:begin " + id + " -->\\r?\\n([\\s\\S]*?)\\r?\\n<!-- readcopilot:end " + id + " -->(\\r?\\n|$)", "m");
  const match = pattern.exec(markdown);
  return match && { body: match[1], eol: match[2], index: match.index, length: match[0].length };
}
