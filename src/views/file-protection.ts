import { Notice, type Menu, type MetadataCache } from "obsidian";
import { knowledgeMapsFolder, nodeProperty } from "../knowledge/knowledge-node";
import { normalizeVaultPath } from "../storage/vault-paths";

const risks = {
  managed: {
    label: "Managed",
    warning: "ReadCopilot manages this path. Editing, moving, renaming or deleting it can break annotations, conclusions and references."
  },
  knowledge: {
    label: "Knowledge",
    warning: "Keep ReadCopilot’s version and finding markers when editing node text. Moving, renaming or deleting this path can affect knowledge links and updates."
  },
  linked: {
    label: "Linked",
    warning: "ReadCopilot uses this file or content in this folder. Editing a cited passage or moving, renaming or deleting the path can break source locations."
  }
} as const;

export type FileRisk = keyof typeof risks;

export class FileProtection {
  private root = "";
  private readonly linked = new Set<string>();

  constructor(private readonly metadata: Pick<MetadataCache, "resolvedLinks" | "getCache">) {}

  refresh(annotationsRoot: string, profilePath: string): void {
    this.root = normalizeVaultPath(annotationsRoot);
    this.linked.clear();
    this.addLinkedPath(this.root);
    this.addLinkedPath(profilePath);
    for (const [source, targets] of Object.entries(this.metadata.resolvedLinks)) {
      const risk = this.managedRisk(source);
      if (!risk) continue;
      if (risk === "knowledge") this.addLinkedPath(source);
      for (const destination of Object.keys(targets)) this.addLinkedPath(destination);
    }
  }

  risk(path: string): FileRisk | undefined {
    return this.managedRisk(path) ?? (this.linked.has(path) ? "linked" : undefined);
  }

  private managedRisk(path: string): FileRisk | undefined {
    if (this.root && (path === this.root || path.startsWith(this.root + "/"))) return "managed";
    if (path === knowledgeMapsFolder || this.metadata.getCache(path)?.frontmatter?.[nodeProperty]) return "knowledge";
  }

  private addLinkedPath(path: string): void {
    while (path && !this.linked.has(path)) {
      this.linked.add(path);
      const slash = path.lastIndexOf("/");
      path = slash < 0 ? "" : path.slice(0, slash);
    }
  }
}

export function renderFileRisk(row: HTMLElement, risk: FileRisk | undefined): void {
  const badge = row.querySelector<HTMLElement>(":scope > .pdf-agent-file-risk");
  if (!risk || risk === "linked") {
    badge?.remove();
    return;
  }
  if (badge?.dataset.risk === risk) return;
  badge?.remove();
  const { label, warning } = risks[risk];
  row.createSpan({ cls: "pdf-agent-file-risk", text: label,
    attr: { "data-risk": risk, title: warning, "aria-label": label + ". " + warning } });
}

export function addFileRiskMenu(menu: Menu, risksInSelection: readonly FileRisk[]): void {
  for (const risk of new Set(risksInSelection)) {
    menu.addItem((item) => item.setTitle(`ReadCopilot · ${risks[risk].label}: review change risks`)
      .setIcon("shield-alert").onClick(() => showFileRisk(risk)));
  }
}

export function showFileRisk(risk: FileRisk): void {
  new Notice(risks[risk].warning, 9000);
}
