const SECRET_VALUE_MIN_LENGTH = 8;

export function redactSecrets(value: unknown, explicitSecrets: readonly (string | null | undefined)[] = []): unknown {
  if (typeof value === "string") {
    return redactString(value, explicitSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactSecrets(entry, explicitSecrets));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
      if (isSecretKey(key)) {
        return [key, "[REDACTED]"];
      }
      return [key, redactSecrets(entry, explicitSecrets)];
    }));
  }
  return value;
}

export function redactString(value: string, explicitSecrets: readonly (string | null | undefined)[] = []): string {
  let redacted = value;
  for (const secret of explicitSecrets) {
    if (secret && secret.length >= SECRET_VALUE_MIN_LENGTH) {
      redacted = redacted.split(secret).join("[REDACTED]");
    }
  }
  return redacted
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [REDACTED]")
    .replace(/sk-[A-Za-z0-9._-]{8,}/g, "[REDACTED]");
}

function isSecretKey(key: string): boolean {
  return /api[_-]?key|secret|token|authorization|password/i.test(key);
}
