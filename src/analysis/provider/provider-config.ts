import type { HarnessSettings, PdfContextualAnnotationSettings, ProviderSettings } from "../../settings/plugin-settings";
import { DEFAULT_PROVIDER_POLICY, type ProviderPolicy } from "./provider-policy";

export interface ProviderConfig extends ProviderSettings {
  readonly policy: ProviderPolicy;
  readonly harness?: HarnessSettings;
}

export function supportsVision(provider: Pick<ProviderSettings, "providerId" | "model">): boolean {
  return provider.providerId === "deepseek" && ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"].includes(provider.model);
}

export function acceptsCapture(config: ProviderConfig): boolean {
  return config.harness?.useImages ?? supportsVision(config);
}

export function createProviderConfig(settings: PdfContextualAnnotationSettings): ProviderConfig {
  const harness = settings.analysisMode === "harness" ? settings.harness : undefined;
  return {
    ...settings.provider,
    model: harness?.model ?? settings.provider.model,
    harness,
    policy: {
      ...DEFAULT_PROVIDER_POLICY,
      redactionEnabled: settings.provider.redactionEnabled,
      timeoutMs: settings.provider.timeoutMs,
      maxRetries: settings.provider.maxRetries,
      backoffMs: settings.provider.backoffMs,
      concurrency: settings.provider.concurrency
    }
  };
}
