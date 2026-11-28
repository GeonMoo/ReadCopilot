import { describe, expect, it } from "vitest";
import { createProviderConfig } from "../../src/analysis/provider/provider-config";
import { DEFAULT_PROVIDER_PAYLOAD_SCOPE } from "../../src/analysis/provider/provider-policy";
import { DEFAULT_SETTINGS } from "../../src/settings/plugin-settings";

describe("provider config and policy", () => {
  it("keeps non-secret provider knobs explicit and excludes provider lifecycle state", () => {
    const config = createProviderConfig({
      ...DEFAULT_SETTINGS,
      provider: {
        ...DEFAULT_SETTINGS.provider,
        providerId: "openai-compatible",
        model: "analysis-model",
        endpoint: "https://example.invalid/v1",
        timeoutMs: 30000,
        maxRetries: 3,
        backoffMs: 250,
        concurrency: 2,
        redactionEnabled: false
      }
    });

    expect(config).toMatchObject({
      providerId: "openai-compatible",
      model: "analysis-model",
      endpoint: "https://example.invalid/v1",
      timeoutMs: 30000,
      maxRetries: 3,
      backoffMs: 250,
      concurrency: 2,
      redactionEnabled: false
    });
    expect(config.policy).toMatchObject({
      redactionEnabled: false,
      timeoutMs: 30000,
      maxRetries: 3,
      backoffMs: 250,
      concurrency: 2,
      includeWholeVaultContext: false,
      includeCrossPdfContext: false,
      logRawPromptBodies: false
    });
    expect(config.policy.payloadScope).toEqual(DEFAULT_PROVIDER_PAYLOAD_SCOPE);
    expect(JSON.stringify(config)).not.toContain("apiKey");
    expect(JSON.stringify(config)).not.toContain("secret");
    expect(JSON.stringify(config)).not.toContain("AbortController");
  });
});
