import type { App } from "obsidian";

export const DWELL_BANDS = 16;

export type DwellEntry = readonly [page: number, band: number, milliseconds: number];

interface StoredDwell {
  readonly version: 1;
  readonly totals: readonly DwellEntry[];
}

export class ReadingDwell {
  private readonly storageKey: string;

  constructor(private readonly app: App, documentKey: string, private readonly onChange?: (milliseconds: number) => void) {
    this.storageKey = `pdf-read-copilot:reading-dwell:${documentKey}`;
  }

  add(page: number, band: number, milliseconds: number): void {
    validatePosition(page, band);
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) throw new RangeError("Dwell time must be positive and finite.");

    const totals = new Map(this.entries().map(([storedPage, storedBand, total]) =>
      [`${storedPage}:${storedBand}`, [storedPage, storedBand, total] as DwellEntry]));
    const key = `${page}:${band}`;
    const current = totals.get(key)?.[2] ?? 0;
    const total = current + milliseconds;
    if (!Number.isFinite(total)) throw new RangeError("Accumulated dwell time is too large.");
    totals.set(key, [page, band, total]);
    this.app.saveLocalStorage(this.storageKey, { version: 1, totals: [...totals.values()] } satisfies StoredDwell);
    this.onChange?.(milliseconds);
  }

  entries(): readonly DwellEntry[] {
    const stored: unknown = this.app.loadLocalStorage(this.storageKey);
    if (!isStoredDwell(stored)) return [];
    return stored.totals.map(([page, band, milliseconds]) => [page, band, milliseconds]);
  }
}

function validatePosition(page: number, band: number): void {
  if (!Number.isSafeInteger(page) || page < 1) throw new RangeError("Page must be a positive integer.");
  if (!Number.isSafeInteger(band) || band < 0 || band >= DWELL_BANDS) throw new RangeError("Dwell band is out of range.");
}

function isStoredDwell(value: unknown): value is StoredDwell {
  if (!value || typeof value !== "object") return false;
  const stored = value as Partial<StoredDwell>;
  return stored.version === 1 && Array.isArray(stored.totals) && stored.totals.every((entry: unknown) => {
    if (!Array.isArray(entry) || entry.length !== 3) return false;
    const [page, band, milliseconds] = entry;
    return Number.isSafeInteger(page) && page >= 1
      && Number.isSafeInteger(band) && band >= 0 && band < DWELL_BANDS
      && Number.isFinite(milliseconds) && milliseconds > 0;
  });
}
