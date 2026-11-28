import type { ContextInspectorViewModel } from "./pdf-workbench-controller";

export function contextInspectorCounts(model: ContextInspectorViewModel): { readonly selected: number; readonly rejected: number } {
  return {
    selected: model.selected.length,
    rejected: model.rejected.length
  };
}
