import type { AnnotationMetadata } from "../domain/annotation";
import type { ContextDecision, ContextManifest } from "../domain/context-manifest";
import type { ContextBudget } from "../settings/plugin-settings";
import { PositionIndex, type PositionIndexEntry } from "../storage/position-index";
import { AnalysisQueue } from "../queue/analysis-queue";
import { analysisArtifactDirectory, annotationDirectory, joinVaultPath } from "../storage/vault-paths";
import type { VaultFileSystem } from "../storage/write-plan";
import { reconcileAnalysisBundle } from "./analysis-writer";
import { splitConclusion } from "./conclusion-appendix";
import { SEARCH_LIMIT, type AnalysisProviderPayload, type AnalysisContextAnnotation } from "./provider/analysis-provider";
import type { TrailEvidence, TrailEvent } from "../storage/reading-trail";

const INITIAL_LIMIT = 3;
const SUPPLEMENT_LIMIT = 3;
const commonTerms = new Set("about across after also among analysis approach based been before being between both can could each evidence first figure from further have instead into method model more most only other paper part process same should shows some such system than that their them then there these they this those through using used uses very were when where which while will with within would".split(" "));
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

export interface ContextSelectionInput {
  readonly annotationId: string;
  readonly pdfHash: string;
  readonly profileNotePath?: string;
  readonly question?: string;
  readonly contextBudget?: ContextBudget;
  readonly readingTrail?: readonly TrailEvent[];
  readonly trailEventId?: string;
}

export interface ContextSelection {
  readonly payload: AnalysisProviderPayload;
  readonly manifest: ContextManifest;
  readonly prepareContext?: (captureDescription: string) => Promise<void>;
  readonly searchContext?: (query: string) => Promise<boolean>;
}

export class ContextSelector {
  private readonly index: PositionIndex;
  private readonly queue: AnalysisQueue;

  constructor(private readonly fs: VaultFileSystem, private readonly annotationsRoot: string) {
    this.index = new PositionIndex(fs, annotationsRoot);
    this.queue = new AnalysisQueue(fs, annotationsRoot);
  }

  async select(input: ContextSelectionInput): Promise<ContextSelection> {
    const snapshot = await this.index.load();
    const currentEntry = this.index.findAnnotation(snapshot, input.annotationId);
    if (!currentEntry || currentEntry.pdfHash !== input.pdfHash) {
      throw new Error("queue annotation does not match position index");
    }
    const current = await this.readAnnotation(currentEntry);
    const path = input.profileNotePath ?? "";
    const profileNote = { path, markdown: path ? await this.readIfPresent(path) ?? "" : "" };
    const includeContext = input.question !== undefined || await this.queue.withAnnotationMutation(input.annotationId, async () => {
      const directory = analysisArtifactDirectory(this.annotationsRoot, input.pdfHash, input.annotationId);
      await reconcileAnalysisBundle(this.fs, directory);
      const markdown = await this.readIfPresent(joinVaultPath(directory, "analysis.md"));
      return Boolean(markdown && splitConclusion(markdown).conclusion.trim());
    });
    const selected: ContextDecision[] = [decision(current, "当前原始标注", 1, "current")];
    if (profileNote.markdown.trim()) {
      selected.push({
        annotationId: "profile:" + profileNote.path, reason: "用于调整讲解方式", relevance: 1,
        stage: "profile", path: profileNote.path, excerpt: excerpt(profileNote.markdown)
      });
    }
    const rejected = new Map<string, ContextDecision>();
    const adopted = new Set<string>();
    const samePdfAnnotations: AnalysisContextAnnotation[] = [];
    const readingTrail: TrailEvidence[] = [];
    const selection = {
      payload: { currentAnnotation: current, samePdfAnnotations, profileNote, readingTrail: input.readingTrail?.length ? readingTrail : undefined },
      get manifest(): ContextManifest { return { selected, rejected: [...rejected.values()] }; }
    };
    const describeCapture = (description: string) => {
      if (description.trim()) selected[0] = { ...selected[0], excerpt: "框选图提取：" + excerpt(description) };
    };
    const { minimumTokens = 0, maximumTokens = Infinity } = input.contextBudget ?? {};
    if ((!includeContext && !input.readingTrail?.length) || maximumTokens === 0) {
      return { ...selection, prepareContext: async (description) => describeCapture(description) };
    }

    const candidates: AnalysisContextAnnotation[] = [];
    for (const entry of includeContext ? this.index.findPdfAnnotations(snapshot, input.pdfHash) : []) {
      if (entry.annotationId === input.annotationId) continue;
      const candidate = await this.queue.withAnnotationMutation(entry.annotationId, async () =>
        await this.fs.exists(joinVaultPath(annotationDirectory(this.annotationsRoot, entry.pdfHash, entry.annotationId), "metadata.json"))
          ? this.readAnnotation(entry)
          : undefined
      );
      if (candidate) candidates.push(candidate);
    }
    let contextTokens = 0;
    const admit = (candidate: AnalysisContextAnnotation, item: ContextDecision, history?: string): boolean => {
      const annotation: AnalysisContextAnnotation = {
        ...candidate, relevance: item.relevance, reason: item.reason,
        historicalInterpretation: history ? { label: "历史解读", excerpt: history } : undefined
      };
      const size = estimateTokens(JSON.stringify(annotation));
      if (contextTokens + size > maximumTokens) {
        rejected.set(item.annotationId, { ...item, reason: "超出相关标注上下文预算" });
        return false;
      }
      contextTokens += size;
      rejected.delete(item.annotationId);
      adopted.add(item.annotationId);
      selected.push(item);
      samePdfAnnotations.push(annotation);
      return true;
    };
    const rank = (query: string, entries: readonly AnalysisContextAnnotation[], histories?: ReadonlyMap<string, string>) => {
      const queryTerms = terms(query);
      return entries.map((candidate) => {
        const rawMatch = match(queryTerms, candidate.metadata.source.selectedText ?? "", Boolean(histories) || minimumTokens > 0);
        const history = histories?.get(candidate.annotationId);
        const historyMatch = history ? match(queryTerms, history, true) : undefined;
        const useHistory = Boolean(historyMatch?.score && historyMatch.score > rawMatch.score);
        return {
          candidate,
          match: useHistory ? historyMatch! : rawMatch,
          history: useHistory ? excerpt(history!, historyMatch!.terms[0]) : undefined
        };
      }).sort((a, b) =>
        b.match.score - a.match.score
        || Math.abs(a.candidate.metadata.source.page - currentEntry.page) - Math.abs(b.candidate.metadata.source.page - currentEntry.page)
        || a.candidate.annotationId.localeCompare(b.candidate.annotationId)
      );
    };
    let prepared = false;
    const prepareContext = async (captureDescription: string) => {
      if (prepared) return;
      prepared = true;
      describeCapture(captureDescription);
      const query = input.question ?? [current.metadata.source.selectedText, captureDescription].join(" ");
      const primaryTokens = estimateTokens(JSON.stringify({ current, question: input.question, captureDescription }));
      for (const { event, score, reason } of rankTrail(input, query, current.metadata.source.pdfPath)) {
        const { id, ...evidence } = event;
        const tokens = estimateTokens(JSON.stringify(evidence));
        const item: ContextDecision = {
          annotationId: "trail:" + id, reason, relevance: score, stage: "trail",
          path: event.source.document, page: event.source.page, paragraph: event.source.paragraph,
          textOffset: event.source.textOffset,
          excerpt: event.kind === "question" ? [excerpt(event.question), event.excerpt].filter(Boolean).join(" / ") : event.excerpt
        };
        if (Math.max(primaryTokens, contextTokens) + tokens > maximumTokens) {
          rejected.set(item.annotationId, { ...item, reason: "超出阅读轨迹上下文预算" });
          continue;
        }
        contextTokens = Math.max(primaryTokens, contextTokens) + tokens;
        selected.push(item);
        readingTrail.push(evidence);
      }
      for (const { candidate, match: hit } of rank([current.metadata.source.selectedText, captureDescription].join(" "), candidates)) {
        const eligible = hit.score > 0 && (!hit.weak || contextTokens < minimumTokens);
        if (eligible && samePdfAnnotations.length < INITIAL_LIMIT) {
          admit(candidate, decision(candidate, "原始标注命中 " + hit.terms.join("、"), hit.score, "initial", hit.terms[0]));
        } else {
          rejected.set(candidate.annotationId, decision(candidate,
            eligible ? "起始证据已达 3 条" : "与当前标注没有足够的文本匹配",
            hit.score, "initial", hit.terms[0]));
        }
      }
    };

    let searches = 0;
    let added = 0;
    let histories: Map<string, string> | undefined;
    const searchContext = async (query: string) => {
      if (searches >= SEARCH_LIMIT || added >= SUPPLEMENT_LIMIT || contextTokens >= maximumTokens) return false;
      searches += 1;
      const boundedQuery = query.trim().slice(0, 240);
      if (!terms(boundedQuery).length) return searches < SEARCH_LIMIT;
      await prepareContext("");
      if (!histories) {
        histories = new Map();
        for (const candidate of candidates) {
          if (adopted.has(candidate.annotationId)) continue;
          const path = joinVaultPath(analysisArtifactDirectory(this.annotationsRoot, input.pdfHash, candidate.annotationId), "analysis.md");
          const markdown = await this.queue.withAnnotationMutation(candidate.annotationId, () => this.readIfPresent(path));
          if (markdown) histories.set(candidate.annotationId, splitConclusion(markdown).conclusion.split(/\n## Source annotations\s*\r?\n/, 1)[0]);
        }
      }
      for (const { candidate, match: hit, history } of rank(boundedQuery, candidates.filter((item) => !adopted.has(item.annotationId)), histories)) {
        if (!hit.score) continue;
        const reason = (history ? "由历史解读定位，命中 " : "原始标注补充命中 ") + hit.terms.join("、");
        const item = { ...decision(candidate, reason, hit.score, "supplemental", history ? undefined : hit.terms[0]), historicalExcerpt: history };
        if (added >= SUPPLEMENT_LIMIT) {
          rejected.set(candidate.annotationId, { ...item, reason: reason + "，补充证据已达 3 条" });
          continue;
        }
        if (admit(candidate, item, history)) added += 1;
      }
      return searches < SEARCH_LIMIT && added < SUPPLEMENT_LIMIT && contextTokens < maximumTokens;
    };
    if (input.question !== undefined) {
      await prepareContext("");
      await searchContext(input.question);
    }
    return { ...selection, get manifest() { return selection.manifest; }, prepareContext, searchContext };
  }

  private async readAnnotation(entry: PositionIndexEntry): Promise<AnalysisContextAnnotation> {
    const directory = annotationDirectory(this.annotationsRoot, entry.pdfHash, entry.annotationId);
    const { textMark, ...metadata } = JSON.parse(await this.fs.readText(joinVaultPath(directory, "metadata.json"))) as AnnotationMetadata;
    if (metadata.source.pdfHash !== entry.pdfHash || metadata.annotationId !== entry.annotationId) {
      throw new Error("annotation metadata does not match position index");
    }
    return {
      annotationId: entry.annotationId, metadata, relevance: 1, reason: "Original annotation",
      rawMarkdown: await this.fs.readText(joinVaultPath(directory, "annotation.md"))
    };
  }

  private async readIfPresent(path: string): Promise<string | undefined> {
    if (await this.fs.exists(path)) return this.fs.readText(path);
  }
}

function rankTrail(input: ContextSelectionInput, query: string, document: string) {
  const candidates = [...(input.readingTrail ?? [])].reverse().filter((event) =>
    event.id !== input.trailEventId && !(event.kind === "annotation" && event.annotationId === input.annotationId));
  const previousDocument = /上[一个](?:篇|份|文档)|前一[篇份]|上一篇|(?:previous|last|earlier) (?:document|paper)/i.test(query);
  const priorDocument = (candidates.find((event) => event.kind === "visit" && event.source.document !== document)
    ?? candidates.find((event) => event.source.document !== document))?.source.document;
  const references: readonly [TrailEvent["kind"], RegExp][] = [
    ["visit", /刚(?:才)?(?:读|看)(?:过)?的|(?:上(?:一|个)|前一)(?:篇|份|个文档)|(?:previous|last) (?:document|paper|passage)|(?:just|last) read/i],
    ["annotation", /(?:上(?:一|个)|前一)个?标注|刚(?:保存|标|划).*?(?:注|片段)|(?:previous|last|earlier) (?:annotation|highlight)/i],
    ["reread", /(?:上(?:一|个|次)|前一|刚才).*?(?:解释|解读)|(?:previous|last|earlier) (?:explanation|interpretation)/i],
    ["question", /(?:上一|上个|刚才的).*?问题|(?:previous|last|earlier) (?:question|answer)/i]
  ];
  const explicit = new Set<TrailEvent>();
  for (const [kind, pattern] of references) {
    if (!pattern.test(query)) continue;
    const eligible = candidates.filter((event) => event.kind === kind && (kind !== "reread" || event.excerpt));
    const prior = kind === "visit" || previousDocument ? eligible.find((event) => event.source.document === priorDocument) : eligible[0];
    const chosen = prior ?? (previousDocument ? undefined : eligible[0]);
    if (chosen) explicit.add(chosen);
  }
  const queryTerms = terms(query);
  const seen = new Set<string>();
  return candidates.map((event) => {
    const question = event.kind === "question" ? event.question : "";
    const direct = explicit.has(event);
    const hit = match(queryTerms, [event.excerpt, question, event.source.document].join(" "), true);
    return { event, score: direct ? 1 : hit.score, direct,
      reason: direct ? "回应明确的阅读回指" : "阅读轨迹命中 " + hit.terms.join("、") };
  }).filter(({ score }) => score > 0).sort((a, b) => Number(b.direct) - Number(a.direct) || b.score - a.score)
    .filter(({ event }) => {
      const key = event.kind === "annotation" ? event.annotationId
        : JSON.stringify([event.kind, event.source, event.excerpt, event.kind === "question" ? event.question : undefined]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function decision(candidate: AnalysisContextAnnotation, reason: string, relevance: number, stage: ContextDecision["stage"], term?: string): ContextDecision {
  const { source, artifact } = candidate.metadata;
  return {
    annotationId: candidate.annotationId, reason, relevance, stage, page: source.page,
    path: source.type === "region" ? artifact.capture : artifact.rawMarkdown,
    excerpt: source.selectedText ? excerpt(source.selectedText, term) : "框选区域，见来源图像"
  };
}

function excerpt(text: string, term?: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const offset = term ? line.toLowerCase().indexOf(term) : 0;
  const start = Math.max(0, offset - 80);
  return (start ? "…" : "") + line.slice(start, start + 360) + (line.length > start + 360 ? "…" : "");
}

function terms(text: string): readonly string[] {
  return Array.from(segmenter.segment(text.normalize("NFKC")), ({ segment, isWordLike }) => {
    const word = segment.toLowerCase();
    return isWordLike && /\p{L}/u.test(word) && !commonTerms.has(word)
      && (word.length >= 4 || /\p{Script=Han}{2}/u.test(word) || /^[A-Z0-9]{2,}$/.test(segment))
      ? word : "";
  }).filter(Boolean);
}

function estimateTokens(text: string): number {
  // shortcut: estimates from character mix; use a model tokenizer if exact usage is needed.
  const ascii = text.replace(/[^\x00-\x7f]/g, "").length;
  return Math.ceil(ascii * 0.3 + (text.length - ascii) * 0.6);
}

function match(query: readonly string[], text: string, allowWeak: boolean): { score: number; terms: string[]; weak?: boolean } {
  const textTerms = terms(text);
  const words = new Set(textTerms);
  const hits = [...new Set(query.filter((word) => words.has(word)))];
  if (!hits.length) return { score: 0, terms: [] };
  const pairs = new Set(textTerms.slice(1).map((word, index) => textTerms[index] + " " + word));
  const phrase = query.some((word, index) => pairs.has(word + " " + query[index + 1]));
  const longTerm = hits.some((word) => word.length >= 7);
  // shortcut: lexical matching has no synonym expansion; add it only if observed misses justify another signal.
  const score = phrase ? 1 : hits.length >= 3 ? 0.85 : hits.length === 2 ? 0.7 : longTerm ? 0.55 : allowWeak ? 0.4 : 0;
  return { score, terms: hits.slice(0, 5), weak: score === 0.4 };
}
