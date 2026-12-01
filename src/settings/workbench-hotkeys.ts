export const WORKBENCH_HOTKEYS = {
  region: { label: "Region capture", key: "R" },
  underline: { label: "Underline", key: "U" },
  highlight: { label: "Highlight", key: "H" },
  amber: { label: "Amber", key: "1" },
  coral: { label: "Coral", key: "2" },
  green: { label: "Green", key: "3" },
  blue: { label: "Blue", key: "4" },
  violet: { label: "Violet", key: "5" },
  zoomOut: { label: "Zoom out", key: "Ctrl+-" },
  zoomIn: { label: "Zoom in", key: "Ctrl++" },
  pan: { label: "Drag to pan", key: "D" },
  sidebar: { label: "Toggle PDF annotations", key: "T" }
} as const;

export type WorkbenchAction = keyof typeof WORKBENCH_HOTKEYS;
export const WORKBENCH_ACTIONS = Object.keys(WORKBENCH_HOTKEYS) as WorkbenchAction[];
export type WorkbenchHotkeys = Readonly<Record<WorkbenchAction, string>>;

const KEY = /^(?:[A-Z0-9+=-]|F(?:[1-9]|1[0-2]))$/;
const BINDING = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:Meta\+)?(?:[A-Z0-9+=-]|F(?:[1-9]|1[0-2]))$/;

const DEFAULT_HOTKEYS = Object.fromEntries(WORKBENCH_ACTIONS.map((action) => [action, WORKBENCH_HOTKEYS[action].key])) as WorkbenchHotkeys;

export function normalizeWorkbenchHotkeys(saved: unknown): WorkbenchHotkeys {
  if (!saved || typeof saved !== "object") {
    return DEFAULT_HOTKEYS;
  }
  const bindings = { ...DEFAULT_HOTKEYS };
  for (const action of WORKBENCH_ACTIONS) {
    const key = (saved as Record<string, unknown>)[action];
    if (typeof key === "string" && BINDING.test(key)) {
      bindings[action] = key;
    }
  }
  return new Set(Object.values(bindings)).size === WORKBENCH_ACTIONS.length ? bindings : DEFAULT_HOTKEYS;
}

export function workbenchHotkeyFromEvent(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "isComposing" | "getModifierState">): string | undefined {
  if (event.isComposing || event.getModifierState("AltGraph")) {
    return;
  }
  const key = event.key === "=" && event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey ? "+" : event.key.toUpperCase();
  if (!KEY.test(key)) {
    return;
  }
  const modifiers = [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && key !== "+" && "Shift",
    event.metaKey && "Meta"
  ];
  return [...modifiers.filter(Boolean), key].join("+");
}
