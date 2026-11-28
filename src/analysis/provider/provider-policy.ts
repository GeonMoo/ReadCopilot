export interface ProviderPolicy {
  readonly redactionEnabled: boolean;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly backoffMs: number;
  readonly concurrency: number;
  readonly payloadScope: readonly ProviderPayloadScope[];
  readonly includeWholeVaultContext: false;
  readonly includeCrossPdfContext: false;
  readonly logRawPromptBodies: false;
}

export type ProviderPayloadScope =
  | "current-annotation"
  | "current-pdf-context"
  | "explicit-profile-note"
  | "previous-analysis-weighted-by-gamma";

export const DEFAULT_PROVIDER_PAYLOAD_SCOPE: readonly ProviderPayloadScope[] = [
  "current-annotation",
  "current-pdf-context",
  "explicit-profile-note",
  "previous-analysis-weighted-by-gamma"
];

export const DEFAULT_PROVIDER_POLICY: ProviderPolicy = {
  redactionEnabled: true,
  timeoutMs: 60000,
  maxRetries: 2,
  backoffMs: 1000,
  concurrency: 1,
  payloadScope: DEFAULT_PROVIDER_PAYLOAD_SCOPE,
  includeWholeVaultContext: false,
  includeCrossPdfContext: false,
  logRawPromptBodies: false
};
