import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import { DEFAULT_SETTINGS, deleteProviderProfile, loadSettings, normalizeSettings, ObsidianSecretStore, rememberProvider, saveSettings, selectProvider } from "../../src/settings/plugin-settings";
import { workbenchHotkeyFromEvent } from "../../src/settings/workbench-hotkeys";

describe("plugin settings", () => {
  it("defaults old settings and validates persisted token limits", async () => {
    let data: unknown = { provider: { providerId: "deepseek" } };
    const plugin = {
      loadData: async () => data,
      saveData: async (settings: unknown) => { data = JSON.parse(JSON.stringify(settings)); }
    } as Plugin;
    const settings = await loadSettings(plugin);
    expect(settings.analysisMode).toBe("api");
    expect(settings.harness).toEqual(DEFAULT_SETTINGS.harness);
    expect(settings.openPdfFromFileExplorer).toBe(false);
    expect(settings.searchFullDocumentByDefault).toBe(false);
    expect(settings.contextBudget.minimumTokens).toBe(0);
    expect(settings.contextBudget.maximumTokens).toBeUndefined();
    expect(settings.provider.deepSeekMaxOutputTokens).toBeUndefined();
    const configured = {
      ...settings,
      openPdfFromFileExplorer: true,
      searchFullDocumentByDefault: true,
      analysisMode: "harness" as const,
      harness: { ...settings.harness, kind: "claude" as const, model: "sonnet", useImages: false },
      provider: { ...settings.provider, deepSeekMaxOutputTokens: 8192 },
      contextBudget: { minimumTokens: 300, maximumTokens: 900 }
    };
    await saveSettings(plugin, configured);
    expect(await loadSettings(plugin)).toMatchObject(configured);
    expect(() => normalizeSettings({ ...configured, contextBudget: { minimumTokens: 901, maximumTokens: 900 } }))
      .toThrow("maximum at least the minimum");
    expect(() => normalizeSettings({ ...configured, provider: { ...configured.provider, deepSeekMaxOutputTokens: 393217 } }))
      .toThrow("DeepSeek output limit");
  });

  it("keeps secrets out of persisted settings", () => {
    const settings = normalizeSettings(DEFAULT_SETTINGS);

    expect(JSON.stringify(settings)).not.toContain("apiKey");
    expect(JSON.stringify(settings)).not.toContain("password");
  });

  it("loads settings created with the old gamma control", async () => {
    const plugin = { loadData: async () => ({ defaultGamma: 0.8 }) } as Plugin;
    await expect(loadSettings(plugin)).resolves.not.toHaveProperty("defaultGamma");
  });

  it("fills missing hotkeys in old settings and keeps custom bindings after saving", async () => {
    let data: unknown = { hotkeys: { underline: "Alt+U", sidebar: "Tab" } };
    const plugin = {
      loadData: async () => data,
      saveData: async (settings: unknown) => { data = JSON.parse(JSON.stringify(settings)); }
    } as Plugin;
    const settings = await loadSettings(plugin);
    expect(settings.hotkeys).toMatchObject({ region: "R", underline: "Alt+U", sidebar: "T", zoomIn: "Ctrl++", cursor: "C" });

    await saveSettings(plugin, { ...settings, hotkeys: { ...settings.hotkeys, sidebar: "Shift+T" } });
    expect((await loadSettings(plugin)).hotkeys).toEqual({ ...DEFAULT_SETTINGS.hotkeys, underline: "Alt+U", sidebar: "Shift+T" });
  });

  it("preserves custom bindings when an older configuration already uses C", async () => {
    const plugin = { loadData: async () => ({ hotkeys: { pan: "C", underline: "Alt+U" } }) } as Plugin;
    const settings = await loadSettings(plugin);
    expect(settings.hotkeys).toMatchObject({ pan: "C", underline: "Alt+U", cursor: "Shift+C" });
  });

  it("matches both plus and equals for Ctrl++ and respects modifier and composition state", () => {
    const pressed = (key: string, modifiers: KeyboardEventInit = {}) => workbenchHotkeyFromEvent({
      key, altKey: false, ctrlKey: false, shiftKey: false, metaKey: false, isComposing: false,
      ...modifiers, getModifierState: () => false
    });

    expect(pressed("u")).toBe("U");
    expect(pressed("U", { shiftKey: true, altKey: true })).toBe("Alt+Shift+U");
    expect(pressed("-", { ctrlKey: true })).toBe("Ctrl+-");
    expect(pressed("=", { ctrlKey: true })).toBe("Ctrl++");
    expect(pressed("+", { ctrlKey: true, shiftKey: true })).toBe("Ctrl++");
    expect(pressed("u", { isComposing: true })).toBeUndefined();
    expect(pressed("Tab")).toBeUndefined();
  });

  it("chooses official endpoints and restores each provider's settings when switching", () => {
    const custom = normalizeSettings({
      ...DEFAULT_SETTINGS,
      provider: { ...DEFAULT_SETTINGS.provider, providerId: "openai-compatible", endpoint: "http://localhost/chat/completions", model: "local" }
    });
    const miniMax = selectProvider(custom, "minimax-token-plan");
    expect(miniMax.provider).toMatchObject({
      apiFormat: "anthropic", endpoint: "https://api.minimax.cn/anthropic/v1/messages", model: "MiniMax-M3"
    });
    const international = normalizeSettings({
      ...miniMax,
      provider: { ...miniMax.provider, region: "global", apiFormat: "openai", model: "MiniMax-M3.1-Flash" }
    });
    const deepSeek = selectProvider(international, "deepseek");
    expect(deepSeek.provider).toMatchObject({
      apiFormat: "anthropic", endpoint: "https://api.deepseek.com/anthropic/v1/messages", model: "deepseek-flash"
    });
    expect(selectProvider(deepSeek, "minimax-token-plan").provider).toMatchObject({
      apiFormat: "openai", endpoint: "https://api.minimax.io/v1/chat/completions", model: "MiniMax-M3.1-Flash"
    });
    expect(selectProvider(deepSeek, "custom").provider).toEqual(custom.provider);
  });

  it("keeps MiniMax, DeepSeek, and the legacy custom provider credentials separate", async () => {
    const saved = new Map<string, string>();
    const store = new ObsidianSecretStore({ secretStorage: {
      getSecret: (id: string) => saved.get(id) ?? null,
      setSecret: (id: string, value: string) => saved.set(id, value)
    } } as unknown as App);

    await store.setProviderApiKey("legacy");
    expect(await store.getProviderApiKey("minimax-token-plan")).toBeNull();
    await store.setProviderApiKey("minimax", "minimax-token-plan");
    await store.setProviderApiKey("deepseek", "deepseek");
    await store.deleteProviderApiKey("minimax-token-plan");

    expect(await store.getProviderApiKey("minimax-token-plan")).toBeNull();
    expect(await store.getProviderApiKey("deepseek")).toBe("deepseek");
    expect(await store.getProviderApiKey("openai-compatible")).toBe("legacy");
  });

  it("saves the active connection immediately and restores it after reloading and switching", async () => {
    let disk = "";
    const plugin = {
      saveData: async (settings: unknown) => { disk = JSON.stringify(settings); },
      loadData: async () => JSON.parse(disk)
    } as Plugin;
    const selected = selectProvider(DEFAULT_SETTINGS, "deepseek");
    const openai = normalizeSettings({
      ...selected,
      provider: { ...selected.provider, apiFormat: "openai", model: "deepseek-v4-pro" }
    });
    await saveSettings(plugin, rememberProvider(openai));

    const reloaded = await loadSettings(plugin);
    expect(reloaded.providerProfiles.deepseek).toMatchObject({
      apiFormat: "openai", model: "deepseek-v4-pro", endpoint: "https://api.deepseek.com/chat/completions"
    });
    const miniMax = selectProvider(reloaded, "minimax-token-plan");
    expect(selectProvider(miniMax, "deepseek").provider).toEqual(reloaded.provider);
  });

  it("deletes an inactive connection until it is explicitly saved again", async () => {
    const miniMax = rememberProvider(selectProvider(DEFAULT_SETTINGS, "minimax-token-plan"));
    const deepSeek = rememberProvider(selectProvider(miniMax, "deepseek"));
    expect(deleteProviderProfile(deepSeek, "deepseek")).toBe(deepSeek);

    const deleted = deleteProviderProfile(deepSeek, "minimax-token-plan");
    const plugin = { loadData: async () => JSON.parse(JSON.stringify(deleted)) } as Plugin;
    const reloaded = await loadSettings(plugin);
    expect(reloaded.provider).toEqual(deepSeek.provider);
    expect(reloaded.providerProfiles.deepseek).toEqual(deepSeek.providerProfiles.deepseek);
    expect(reloaded.providerProfiles["minimax-token-plan"]).toBeNull();

    const selected = selectProvider(reloaded, "minimax-token-plan");
    expect(selectProvider(selected, "deepseek").providerProfiles["minimax-token-plan"]).toBeNull();
    expect(rememberProvider(selected).providerProfiles["minimax-token-plan"]?.model).toBe("MiniMax-M3");
  });
});
