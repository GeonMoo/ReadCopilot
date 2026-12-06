import { expect, it, vi } from "vitest";
import type { Command } from "obsidian";
import type PdfContextualAnnotationPlugin from "../../src/main";
import { registerRecentReading } from "../../src/views/recent-reading-view";

vi.mock("obsidian", async (importOriginal) => ({
  ...await importOriginal<typeof import("obsidian")>(),
  setIcon: vi.fn(),
  setTooltip: vi.fn()
}));

const viewType = "readcopilot-recent-reading";

it("keeps the first Recently read pane when the saved layout contains duplicates", async () => {
  const { panes, addPane, restoreLayout, openCommand, workspace } = registerSidebar();
  const first = addPane(viewType);
  const explorer = addPane("file-explorer");
  addPane(viewType);

  restoreLayout();
  await vi.waitFor(() => expect(panes).toEqual([first, explorer]));
  openCommand();
  await vi.waitFor(() => expect(workspace.revealLeaf).toHaveBeenCalledWith(first));
  expect(workspace.getLeftLeaf).not.toHaveBeenCalled();
});

it("shares a pane between startup and a command while the view is opening", async () => {
  const { panes, restoreLayout, openCommand, workspace } = registerSidebar();

  restoreLayout();
  openCommand();

  await vi.waitFor(() => expect(workspace.revealLeaf).toHaveBeenCalledOnce());
  expect(panes).toHaveLength(1);
  expect(workspace.getLeftLeaf).toHaveBeenCalledOnce();

  panes[0].detach();
  openCommand();
  await vi.waitFor(() => expect(workspace.revealLeaf).toHaveBeenCalledTimes(2));
  expect(panes).toHaveLength(1);
  expect(workspace.getLeftLeaf).toHaveBeenCalledTimes(2);
});

function registerSidebar() {
  const panes: { type: string; detach(): void }[] = [];
  const commands: Command[] = [];
  let restoreLayout!: () => void;

  function addPane(type = "empty") {
    const pane = {
      type,
      getRoot: () => workspace.leftSplit,
      setViewState: async (state: { type: string }) => {
        await Promise.resolve();
        pane.type = state.type;
      },
      detach: () => { panes.splice(panes.indexOf(pane), 1); }
    };
    panes.push(pane);
    return pane;
  }

  const workspace = {
    leftSplit: {},
    onLayoutReady: (callback: () => void) => { restoreLayout = callback; },
    getLeavesOfType: (type: string) => panes.filter((pane) => pane.type === type),
    getLeftLeaf: vi.fn(() => addPane()),
    revealLeaf: vi.fn(async () => {}),
    getActiveFile: () => null,
    on: vi.fn(),
    containerEl: {
      ownerDocument: { createElement: () => ({ setAttribute() {} }) },
      querySelector: () => null
    }
  };
  registerRecentReading({
    app: { workspace, vault: { on: vi.fn() } },
    registerView: vi.fn(),
    addCommand: (command: Command) => commands.push(command),
    registerEvent: vi.fn(),
    registerDomEvent: vi.fn(),
    register: vi.fn()
  } as unknown as PdfContextualAnnotationPlugin);

  return { panes, addPane, restoreLayout, workspace, openCommand: commands.find(({ id }) => id === "show-recent-reading")!.callback! };
}
