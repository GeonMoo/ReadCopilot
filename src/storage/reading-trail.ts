import type { AnnotationSource } from "../domain/annotation";
import type { VaultFileSystem } from "./write-plan";

export interface TrailSource {
  readonly document: string;
  readonly page?: number;
  readonly paragraph?: number;
  readonly textOffset?: number;
}

export type ReadingPosition = Omit<TrailSource, "document"> & { readonly excerpt?: string };

export type TrailEvent = { readonly id: string; readonly source: TrailSource } & (
  | { readonly kind: "visit"; readonly excerpt?: string }
  | { readonly kind: "annotation"; readonly annotationId: string; readonly excerpt?: string }
  | { readonly kind: "question"; readonly question: string; readonly excerpt?: string; readonly sources?: readonly TrailSource[] }
  | { readonly kind: "reread"; readonly annotationId: string; readonly excerpt?: string; readonly analysisRunId?: string }
);

export interface TrailEvidence {
  readonly kind: TrailEvent["kind"];
  readonly source: TrailSource;
  readonly excerpt?: string;
  readonly question?: string;
  readonly sources?: readonly TrailSource[];
  readonly annotationId?: string;
  readonly analysisRunId?: string;
}

export interface TrailStart {
  readonly id: string;
  readonly prior: readonly TrailEvent[];
}

export class ReadingTrail {
  private pending = Promise.resolve();
  private visit?: { id: string; document: string; owner: object };

  constructor(
    private readonly fs: VaultFileSystem,
    private readonly path: string,
    private readonly limit: () => number,
    private readonly onError: (error: unknown) => void
  ) {}

  snapshot(): Promise<readonly TrailEvent[]> {
    return this.serialize(async () => await this.fs.exists(this.path)
      ? this.parse(await this.fs.readText(this.path)).slice(-this.limit()) : [], []);
  }

  trim(limit = this.limit()): Promise<void> {
    return this.change((events) => events.slice(-limit));
  }

  read(owner: object, document: string, position?: ReadingPosition): void {
    const { excerpt: visible, ...location } = position ?? {};
    const excerpt = shortExcerpt(visible);
    const source = { document, ...location };
    if (this.visit?.document === document) {
      this.visit.owner = owner;
      if (position) void this.update(this.visit.id, (event) => ({ ...event, source, excerpt }));
    } else {
      const id = crypto.randomUUID();
      this.visit = { id, document, owner };
      void this.add({ id, kind: "visit", source, excerpt });
    }
  }

  endVisit(owner: object): void {
    if (this.visit?.owner === owner) this.visit = undefined;
  }

  async mark(annotationId: string, source: AnnotationSource): Promise<void> {
    await this.add({
      id: crypto.randomUUID(), kind: "annotation", annotationId, source: annotationTrailSource(source),
      excerpt: shortExcerpt(source.selectedText)
    });
  }

  async question(source: TrailSource, question: string): Promise<TrailStart> {
    const id = crypto.randomUUID();
    return { id, prior: await this.add({ id, kind: "question", source, question }) };
  }

  answer(id: string, answer: string, sources: readonly TrailSource[]): Promise<void> {
    return this.update(id, (event) => event.kind === "question" ? {
      ...event, excerpt: shortExcerpt(answer), sources
    } : event);
  }

  async reread(annotationId: string, source: AnnotationSource): Promise<TrailStart> {
    const id = crypto.randomUUID();
    return { id, prior: await this.add({ id, kind: "reread", annotationId, source: annotationTrailSource(source) }) };
  }

  explain(id: string, analysisRunId: string, markdown: string): Promise<void> {
    return this.update(id, (event) => event.kind === "reread" ? {
      ...event, analysisRunId, excerpt: shortExcerpt(markdown)
    } : event);
  }

  private async add(event: TrailEvent): Promise<readonly TrailEvent[]> {
    let prior: TrailEvent[] = [];
    await this.change((events) => {
      prior = events.slice(-this.limit());
      return [...prior, event];
    });
    return prior;
  }

  private update(id: string, update: (event: TrailEvent) => TrailEvent): Promise<void> {
    return this.change((events) => events.map((event) => event.id === id ? update(event) : event));
  }

  private change(update: (events: TrailEvent[]) => TrailEvent[]): Promise<void> {
    return this.serialize(async () => {
      if (await this.fs.exists(this.path)) {
        await this.fs.processText(this.path, (content) => {
          const next = JSON.stringify(update(this.parse(content)).slice(-this.limit()));
          return next === content ? content : next;
        });
      } else {
        const events = update([]);
        if (events.length) await this.fs.writeText(this.path, JSON.stringify(events.slice(-this.limit())));
      }
    }, undefined);
  }

  private parse(content: string): TrailEvent[] {
    const entries: unknown = JSON.parse(content);
    if (!Array.isArray(entries) || !entries.every(isTrailEvent)) throw new Error("Invalid reading trail.");
    return entries;
  }

  private serialize<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
    const result = this.pending.then(operation).catch((error: unknown) => {
      this.onError(error);
      return fallback;
    });
    this.pending = result.then(() => {});
    return result;
  }
}

function isTrailEvent(event: unknown): event is TrailEvent {
  if (typeof event !== "object" || event === null) return false;
  const { id, source, kind, excerpt, ...fields } = event as Partial<TrailEvent> & {
    question?: unknown; sources?: unknown; annotationId?: unknown; analysisRunId?: unknown;
  };
  if (typeof id !== "string" || !isTrailSource(source) || (excerpt !== undefined && typeof excerpt !== "string")) return false;
  if (kind === "visit") return true;
  if (kind === "question") return typeof fields.question === "string"
    && (fields.sources === undefined || (Array.isArray(fields.sources) && fields.sources.every(isTrailSource)));
  return (kind === "annotation" || kind === "reread") && typeof fields.annotationId === "string"
    && (fields.analysisRunId === undefined || typeof fields.analysisRunId === "string");
}

function isTrailSource(value: unknown): value is TrailSource {
  if (typeof value !== "object" || value === null) return false;
  const { document, page, paragraph, textOffset } = value as Partial<TrailSource>;
  return typeof document === "string" && document.length > 0 &&
    [page, paragraph, textOffset].every((position) => position === undefined || (Number.isSafeInteger(position) && position >= 0));
}

export function annotationTrailSource(source: AnnotationSource): TrailSource {
  return source.textAnchor
    ? { document: source.pdfPath, textOffset: source.textAnchor.start }
    : { document: source.pdfPath, page: source.page };
}

export function shortExcerpt(text?: string): string | undefined {
  return text?.replace(/\s+/g, " ").trim().slice(0, 360) || undefined;
}
