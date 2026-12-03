import type PdfContextualAnnotationPlugin from "../main";
import { nodeProperty } from "../knowledge/knowledge-node";
import { PositionIndex, type PositionIndexSnapshot } from "../storage/position-index";

const colors = {
  analysis: { a: 1, rgb: 0x739df1 },
  references: { a: 1, rgb: 0xc59a6d },
  knowledge: { a: 1, rgb: 0x54bca0 }
};
const defaultColors = new Set(Object.values(colors));

type GraphColor = { a: number; rgb: number };

interface GraphNode {
  id: string;
  color: GraphColor | null;
  text?: { text: string } | null;
  getDisplayText(): string;
}

interface GraphRenderer {
  nodes: GraphNode[];
  setData(data: unknown): void;
  changed(): void;
}

type Appearance = { title?: string; color?: GraphColor };

export function registerKnowledgeGraph(plugin: PdfContextualAnnotationPlugin): void {
  const { workspace, metadataCache } = plugin.app;
  const attached = new Map<GraphRenderer, ReturnType<typeof decorateGraph>>();
  let index: PositionIndexSnapshot["byAnnotationId"] = {};
  let request = 0;
  let active = true;
  const describe = (path: string) => {
    const evidence = evidenceAppearance(path, plugin.settings.annotationsRoot, index);
    if (evidence) return evidence;
    if (metadataCache.getCache(path)?.frontmatter?.[nodeProperty]) return { color: colors.knowledge };
  };
  const refresh = async () => {
    if (!attached.size) return;
    const revision = ++request;
    const result = await new PositionIndex(plugin.vaultFileSystem, plugin.settings.annotationsRoot).load().catch(() => undefined);
    if (!active || revision !== request) return;
    index = result?.byAnnotationId ?? {};
    for (const graph of attached.values()) graph.refresh();
  };
  const watch = () => {
    if (!active) return;
    const visible = new Set([...workspace.getLeavesOfType("graph"), ...workspace.getLeavesOfType("localgraph")]
      .map(({ view }) => (view as { renderer?: unknown }).renderer).filter(isGraphRenderer));
    for (const [renderer, graph] of attached) {
      if (visible.has(renderer)) continue;
      graph.stop();
      attached.delete(renderer);
    }
    let added = false;
    for (const renderer of visible) {
      if (attached.has(renderer)) continue;
      attached.set(renderer, decorateGraph(renderer, describe));
      added = true;
    }
    if (added) void refresh();
  };
  workspace.onLayoutReady(() => {
    if (!active) return;
    watch();
    plugin.registerEvent(workspace.on("layout-change", watch));
    plugin.registerEvent(metadataCache.on("resolved", () => { void refresh(); }));
  });
  plugin.register(() => {
    active = false;
    for (const graph of attached.values()) graph.stop();
    attached.clear();
  });
}

function isGraphRenderer(value: unknown): value is GraphRenderer {
  if (!value || typeof value !== "object") return false;
  const renderer = value as Partial<GraphRenderer>;
  return Array.isArray(renderer.nodes) && typeof renderer.setData === "function" && typeof renderer.changed === "function";
}

export function evidenceAppearance(path: string, root: string, index: PositionIndexSnapshot["byAnnotationId"]): Appearance | undefined {
  if (!path.startsWith(root + "/")) return;
  const match = /^[\w-]+\/annotations\/(ann-[a-f0-9]{24})\/(?:(annotation)\.md|analysis\/(analysis|references)\.md)$/.exec(path.slice(root.length + 1));
  if (!match) return;
  const [, id, annotation, artifact] = match;
  const entry = index[id];
  const excerpt = entry?.selectedText?.replace(/\s+/g, " ").trim();
  const location = entry ? "p." + entry.page + " · " + (entry.pdfPath.split("/").at(-1) ?? "").replace(/\.[^.]+$/, "") : id.slice(-8);
  const topic = excerpt || location;
  const characters = [...topic];
  const title = characters.length > 42 ? characters.slice(0, 42).join("").trimEnd() + "…" : topic;
  const kind = annotation ? "标注" : artifact === "analysis" ? "解读" : "参考";
  return { title: kind + " · " + title, color: artifact === "analysis" ? colors.analysis : artifact === "references" ? colors.references : undefined };
}

// shortcut: the core graph exposes no label API. Keep the guarded renderer adapter here until Obsidian adds one.
export function decorateGraph(renderer: GraphRenderer, describe: (path: string) => Appearance | undefined) {
  const labels = new WeakMap<GraphNode, GraphNode["getDisplayText"]>();
  const originalSetData = renderer.setData;
  const refresh = (restore = false) => {
    let changed = false;
    for (const node of renderer.nodes) {
      if (typeof node?.id !== "string" || typeof node.getDisplayText !== "function") continue;
      const appearance = restore ? undefined : describe(node.id);
      const original = labels.get(node);
      if (appearance?.title && node.getDisplayText() !== appearance.title) {
        if (!original) labels.set(node, node.getDisplayText);
        const title = appearance.title;
        node.getDisplayText = () => title;
        changed = true;
      } else if (!appearance?.title && original) {
        node.getDisplayText = original;
        labels.delete(node);
        changed = true;
      }
      if ((original || appearance?.title) && node.text && typeof node.text.text === "string") {
        const title = node.getDisplayText();
        if (node.text.text !== title) {
          node.text.text = title;
          changed = true;
        }
      }
      const color = node.color && !defaultColors.has(node.color) ? node.color : appearance?.color ?? null;
      if (node.color !== color) {
        node.color = color;
        changed = true;
      }
    }
    if (changed) renderer.changed();
  };
  const setData = (data: unknown) => {
    originalSetData.call(renderer, data);
    refresh();
  };
  renderer.setData = setData;
  refresh();
  return {
    refresh,
    stop: () => {
      if (renderer.setData === setData) renderer.setData = originalSetData;
      refresh(true);
    }
  };
}
