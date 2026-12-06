interface AnnotationMarkerLayout {
  readonly offset: number;
  readonly index: number;
  readonly count: number;
}

export function sectionMarkerPosition(page: number, withinPage: number, range: { start: number; end: number }): number | undefined {
  if (page < range.start || page > range.end) return;
  return 100 * (page - range.start + Math.max(0, Math.min(1, withinPage))) / (range.end - range.start + 1);
}

export function annotationMarkerLayout(positions: readonly number[], span: number): readonly AnnotationMarkerLayout[] {
  const layout: AnnotationMarkerLayout[] = positions.map(() => ({ offset: 0, index: 1, count: 1 }));
  if (span <= 0) return layout;
  const ordered = positions.map((percent, index) => ({ percent, index })).sort((a, b) => a.percent - b.percent);
  const groups: typeof ordered[] = [];
  for (const position of ordered) {
    const group = groups.at(-1);
    if (group && (position.percent - group.at(-1)!.percent) * span / 100 <= 3) group.push(position);
    else groups.push([position]);
  }
  for (const group of groups) {
    for (const [index, position] of group.entries()) {
      layout[position.index] = {
        offset: group.length > 1 ? -3 + 6 * index / (group.length - 1) : 0,
        index: index + 1,
        count: group.length
      };
    }
  }
  return layout;
}
