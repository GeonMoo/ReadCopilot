import { StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { nodeProperty, nodeVersionId } from "../knowledge/knowledge-node";

const nodeId = new RegExp(`^${nodeProperty}:[ \\t]+[a-f0-9-]{36}[ \\t]*$`, "m");
const marker = /^<!-- readcopilot:(?:node [a-f0-9]{64}|findings|(?:begin|end) f[a-f0-9]+) -->$/;
const hiddenMarker = Decoration.replace({ inclusive: false });

function buildDecorations(state: EditorState): DecorationSet {
  if (!state.field(editorLivePreviewField, false) || state.doc.line(1).text !== "---") return Decoration.none;
  const markdown = state.doc.toString();
  const frontmatter = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(markdown)?.[1];
  if (!frontmatter || !nodeId.test(frontmatter) || !nodeVersionId(markdown)) return Decoration.none;

  const decorations = [];
  let fence = "";
  for (let number = 1; number <= state.doc.lines; number++) {
    const line = state.doc.line(number);
    const ticks = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
    if (fence) {
      if (ticks?.[1].startsWith(fence) && !ticks[2].trim()) fence = "";
      continue;
    }
    if (ticks) fence = ticks[1];
    if (marker.test(line.text) && !state.selection.ranges.some(({ from, to }) => from <= line.to && to >= line.from)) {
      decorations.push(hiddenMarker.range(line.from, Math.min(line.to + 1, state.doc.length)));
    }
  }
  return Decoration.set(decorations);
}

export const knowledgeNodePreview = StateField.define<DecorationSet>({
  create: buildDecorations,
  update(decorations, transaction) {
    return transaction.docChanged || transaction.selection ||
      transaction.startState.field(editorLivePreviewField, false) !== transaction.state.field(editorLivePreviewField, false)
      ? buildDecorations(transaction.state)
      : decorations;
  },
  provide: (field) => EditorView.decorations.from(field)
});
