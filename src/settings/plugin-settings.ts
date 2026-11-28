import type { App, Plugin } from "obsidian";
import { DEFAULT_GAMMA, normalizeGamma } from "../domain/analysis";
import { normalizeProfileNotePath } from "../domain/profile";
import { DEFAULT_TEXT_MARK, normalizeTextMark, type TextMark } from "../domain/annotation";

export interface ProviderSettings {
  readonly providerId: string;
  readonly apiFormat: "openai" | "anthropic";
  readonly region: "china" | "global";
  readonly model: string;
  readonly endpoint: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly backoffMs: number;
  readonly concurrency: number;
  readonly redactionEnabled: boolean;
}

export const PROVIDER_NAMES = {
  custom: "Custom",
  "minimax-token-plan": "MiniMax Token Plan",
  deepseek: "DeepSeek API"
};

export type ProviderChoice = keyof typeof PROVIDER_NAMES;
type ProviderConnection = Pick<ProviderSettings, "providerId" | "apiFormat" | "region" | "model" | "endpoint">;

export interface PdfContextualAnnotationSettings {
  readonly annotationsRoot: string;
  readonly profileNotePath: string;
  readonly defaultGamma: number;
  readonly textMark: TextMark;
  readonly provider: ProviderSettings;
  readonly providerProfiles: Readonly<Partial<Record<ProviderChoice, ProviderConnection | null>>>;
}

export const DEFAULT_SETTINGS: PdfContextualAnnotationSettings = {
  annotationsRoot: "PDF Notes",
  profileNotePath: "Agent Profile.md",
  defaultGamma: DEFAULT_GAMMA,
  textMark: DEFAULT_TEXT_MARK,
  providerProfiles: {},
  provider: {
    providerId: "manual",
    apiFormat: "openai",
    region: "china",
    model: "",
    endpoint: "",
    timeoutMs: 60000,
    maxRetries: 2,
    backoffMs: 1000,
    concurrency: 1,
    redactionEnabled: true
  }
};

const API_KEY_SECRET_ID = "pdf-contextual-annotation-agent-provider-api-key";

export interface SecretStore {
  getProviderApiKey(providerId?: string): Promise<string | null>;
  setProviderApiKey(value: string, providerId?: string): Promise<void>;
  deleteProviderApiKey(providerId?: string): Promise<void>;
}

export class ObsidianSecretStore implements SecretStore {
  constructor(private readonly app: App) {}

  getProviderApiKey(providerId?: string): Promise<string | null> {
    const value = this.app.secretStorage.getSecret(secretId(providerId));
    return Promise.resolve(value || null);
  }

  setProviderApiKey(value: string, providerId?: string): Promise<void> {
    this.app.secretStorage.setSecret(secretId(providerId), value);
    return Promise.resolve();
  }

  deleteProviderApiKey(providerId?: string): Promise<void> {
    this.app.secretStorage.setSecret(secretId(providerId), "");
    return Promise.resolve();
  }
}

function secretId(providerId?: string): string {
  const choice = providerChoice(providerId);
  return choice === "custom" ? API_KEY_SECRET_ID : `pdfreadagent-${choice}`;
}

export function providerChoice(providerId?: string): ProviderChoice {
  return providerId === "minimax-token-plan" || providerId === "deepseek" ? providerId : "custom";
}

export function rememberProvider(settings: PdfContextualAnnotationSettings): PdfContextualAnnotationSettings {
  const { providerId, apiFormat, region, endpoint, model } = settings.provider;
  return {
    ...settings,
    providerProfiles: { ...settings.providerProfiles, [providerChoice(providerId)]: { providerId, apiFormat, region, endpoint, model } }
  };
}

export function deleteProviderProfile(settings: PdfContextualAnnotationSettings, choice: ProviderChoice): PdfContextualAnnotationSettings {
  if (choice === providerChoice(settings.provider.providerId) || !settings.providerProfiles[choice]) {
    return settings;
  }
  return { ...settings, providerProfiles: { ...settings.providerProfiles, [choice]: null } };
}

export function selectProvider(settings: PdfContextualAnnotationSettings, choice: ProviderChoice): PdfContextualAnnotationSettings {
  const current = providerChoice(settings.provider.providerId);
  if (choice === current) {
    return settings;
  }
  // A deleted profile stays out of the saved list until explicitly saved again.
  const remembered = settings.providerProfiles[current] === null ? settings : rememberProvider(settings);
  const connection = remembered.providerProfiles[choice] ?? {
    providerId: choice === "custom" ? "manual" : choice,
    apiFormat: choice === "custom" ? "openai" : "anthropic",
    region: "china",
    endpoint: "",
    model: ""
  };
  return { ...remembered, provider: normalizeProvider({ ...settings.provider, ...connection }) };
}

export function normalizeProvider(provider: ProviderSettings): ProviderSettings {
  const providerId = provider.providerId.trim();
  const choice = providerChoice(providerId);
  const apiFormat = provider.apiFormat === "anthropic" ? "anthropic" : "openai";
  const region = provider.region === "global" ? "global" : "china";
  let endpoint = provider.endpoint.trim();
  let model = provider.model.trim();
  if (choice === "minimax-token-plan") {
    const host = region === "china" ? "https://api.minimax.cn" : "https://api.minimax.io";
    endpoint = host + (apiFormat === "anthropic" ? "/anthropic/v1/messages" : "/v1/chat/completions");
    model ||= "MiniMax-M3";
  } else if (choice === "deepseek") {
    endpoint = "https://api.deepseek.com" + (apiFormat === "anthropic" ? "/anthropic/v1/messages" : "/chat/completions");
    model ||= "deepseek-flash";
  }
  return { ...provider, providerId, apiFormat, region, endpoint, model };
}

export async function loadSettings(plugin: Plugin): Promise<PdfContextualAnnotationSettings> {
  const loaded = await plugin.loadData();
  return normalizeSettings({ ...DEFAULT_SETTINGS, ...loaded, provider: { ...DEFAULT_SETTINGS.provider, ...loaded?.provider } });
}

export async function saveSettings(plugin: Plugin, settings: PdfContextualAnnotationSettings): Promise<void> {
  await plugin.saveData(normalizeSettings(settings));
}

export function normalizeSettings(settings: PdfContextualAnnotationSettings): PdfContextualAnnotationSettings {
  const annotationsRoot = settings.annotationsRoot.trim().replace(/\\/g, "/");
  if (!annotationsRoot || annotationsRoot.startsWith("/") || annotationsRoot.includes("..")) {
    throw new Error("annotationsRoot must be a vault-relative directory");
  }
  if (settings.provider.timeoutMs <= 0 || settings.provider.concurrency < 1 || settings.provider.maxRetries < 0 || settings.provider.backoffMs < 0) {
    throw new Error("provider timing, retry, and concurrency settings are invalid");
  }
  return {
    ...settings,
    annotationsRoot,
    profileNotePath: normalizeProfileNotePath(settings.profileNotePath),
    defaultGamma: normalizeGamma(settings.defaultGamma),
    textMark: normalizeTextMark(settings.textMark),
    provider: normalizeProvider(settings.provider)
  };
}
