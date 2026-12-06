import type { Component } from "obsidian";
import { analyzeSections, pageRangeLabel, sectionDepthLimit, sectionLayout, type DocumentSection, type SectionCompletion } from "../analysis/document-sections";
import type { PdfBookmark } from "../integration/pdf/owned-pdf-view";

interface SectionSource {
  readonly pageCount: number;
  readonly textAt: (page: number) => string;
  readonly bookmarks?: (signal: AbortSignal) => Promise<readonly PdfBookmark[]>;
  readonly navigate: (page: number) => Promise<void>;
  readonly complete: SectionCompletion;
  readonly signal: AbortSignal;
}

interface SectionLevel {
  readonly depth: number;
  readonly prefix: string;
  readonly parent?: { readonly level: SectionLevel; readonly index: number };
  readonly children: Map<number, SectionLevel>;
  sections: DocumentSection[];
  locked: boolean;
  settled: boolean;
}

export class DocumentSectionStrip {
  private readonly root: HTMLElement;
  private readonly track: HTMLElement;
  private readonly scale: HTMLElement;
  private readonly preview: HTMLElement;
  private source?: SectionSource;
  private level?: SectionLevel;
  private hovered?: HTMLElement;
  private focused?: HTMLElement;
  private lastWheel = -Infinity;
  private wheelDirection = 0;
  private zoomMotion?: Animation;
  private navigation = 0;
  private maxDepth = 2;

  get visibleRange(): { start: number; end: number } | undefined {
    const first = this.level?.sections[0];
    const last = this.level?.sections.at(-1);
    if (first && last) return { start: first.start, end: last.end };
  }

  constructor(container: HTMLElement, owner: Component, annotations: HTMLElement, private readonly onRangeChange: () => void) {
    this.root = container.createDiv({ cls: "pdf-agent-sections", attr: { hidden: "", "data-testid": "pdf-agent-sections" } });
    const ruler = this.root.createDiv("pdf-agent-section-ruler");
    this.scale = ruler.createDiv("pdf-agent-section-scale");
    this.track = this.scale.createDiv({ cls: "pdf-agent-section-track", attr: { role: "group", "aria-label": "文档分块" } });
    this.scale.append(annotations);
    this.preview = this.root.createDiv({ cls: "pdf-agent-section-preview", attr: { hidden: "", role: "tooltip", id: `pdf-agent-section-preview-${crypto.randomUUID()}` } });
    owner.registerDomEvent(this.track, "mouseover", (event) => {
      this.hovered = this.buttonAt(event.target);
      this.renderPreview();
    });
    owner.registerDomEvent(this.track, "mouseout", (event) => {
      this.hovered = this.buttonAt(event.relatedTarget);
      this.renderPreview();
    });
    owner.registerDomEvent(this.track, "focusin", (event) => {
      this.focused = this.buttonAt(event.target);
      this.renderPreview();
    });
    owner.registerDomEvent(this.track, "focusout", (event) => {
      this.focused = this.buttonAt(event.relatedTarget);
      this.renderPreview();
    });
    owner.registerDomEvent(this.track, "click", (event) => {
      const index = this.buttonAt(event.target)?.dataset.sectionIndex;
      const section = index === undefined ? undefined : this.level?.sections[Number(index)];
      if (section) void this.source?.navigate(section.start).catch(() => undefined);
    });
    owner.registerDomEvent(this.track, "keydown", (event) => {
      const index = this.buttonAt(event.target)?.dataset.sectionIndex;
      if (index === undefined) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (!event.repeat) void this.expand(Number(index), true);
      } else if (event.key === "ArrowUp" || event.key === "Escape") {
        event.preventDefault();
        this.goBack(true);
      }
    });
    owner.registerDomEvent(ruler, "wheel", (event) => {
      if (event.shiftKey || event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.deltaY === 0) return;
      let index = Number(this.buttonAt(event.target)?.dataset.sectionIndex);
      if (Number.isNaN(index)) {
        index = Array.from(this.track.children).findIndex((button) => {
          const { left, right } = button.getBoundingClientRect();
          return event.clientX >= left && event.clientX < right;
        });
      }
      if (index < 0) return;
      event.preventDefault();
      const direction = Math.sign(event.deltaY);
      const newGesture = direction !== this.wheelDirection || event.timeStamp - this.lastWheel > 170;
      this.lastWheel = event.timeStamp;
      this.wheelDirection = direction;
      if (!newGesture) return;
      if (direction < 0) void this.expand(index, false);
      else this.goBack(false);
    }, { passive: false });
  }

  async open(source: SectionSource): Promise<void> {
    this.source = source;
    this.maxDepth = sectionDepthLimit(source.pageCount);
    const bookmarks = await source.bookmarks?.(source.signal).catch(() => []);
    if (source.signal.aborted || source !== this.source) return;
    const sections = sectionLayout({ start: 1, end: source.pageCount }, bookmarks ?? [], 1);
    const level = { depth: 1, prefix: "", children: new Map(), sections, locked: false, settled: false };
    this.show(level);
    void this.analyze(level, source);
  }

  clear(): void {
    this.source = undefined;
    this.level = undefined;
    this.hovered = this.focused = undefined;
    this.lastWheel = -Infinity;
    this.zoomMotion?.cancel();
    this.zoomMotion = undefined;
    this.root.hidden = true;
    this.preview.hidden = true;
    this.track.replaceChildren();
  }

  private async expand(index: number, focus: boolean): Promise<void> {
    const source = this.source;
    const level = this.level;
    const section = level?.sections[index];
    if (!source || !level || !section || level.depth >= this.maxDepth || section.start === section.end) return;
    const navigation = ++this.navigation;
    level.locked = true;
    let child = level.children.get(index);
    if (!child) {
      const bookmarks = await section.bookmark?.children().catch(() => []);
      if (source.signal.aborted || source !== this.source || this.navigation !== navigation || level !== this.level) return;
      const depth = level.depth + 1;
      child = {
        depth, prefix: this.number(level, index), parent: { level, index }, children: new Map(),
        sections: sectionLayout(section, bookmarks ?? [], depth), locked: false, settled: false
      };
      level.children.set(index, child);
      void this.analyze(child, source);
    }
    this.show(child, focus ? 0 : undefined);
    this.animateZoom(level, section, true);
  }

  private goBack(focus: boolean): void {
    this.navigation += 1;
    const parent = this.level?.parent;
    if (!parent) return;
    this.show(parent.level, focus ? parent.index : undefined);
    this.animateZoom(parent.level, parent.level.sections[parent.index], false);
  }

  private animateZoom(level: SectionLevel, section: DocumentSection, entering: boolean): void {
    this.zoomMotion?.cancel();
    const view = this.scale.ownerDocument?.defaultView;
    if (view?.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const start = level.sections[0].start;
    const end = level.sections[level.sections.length - 1].end;
    const span = end - start + 1;
    const ratio = (section.end - section.start + 1) / span;
    const rtl = view?.getComputedStyle(this.scale).direction === "rtl";
    const offset = 100 * (rtl ? end - section.end : section.start - start) / span;
    const x = entering ? offset : -offset / ratio;
    const width = entering ? ratio : 1 / ratio;
    this.zoomMotion = this.scale.animate([
      { transform: `translateX(${x}%) scaleX(${width})`, opacity: 0.72 },
      { transform: "none", opacity: 1 }
    ], { duration: 180, easing: "cubic-bezier(.2,.75,.25,1)" });
  }

  private async analyze(level: SectionLevel, source: SectionSource): Promise<void> {
    try {
      const fixed = level.sections.some((section) => section.bookmark);
      let sections = await analyzeSections(level.sections, fixed, source.textAt, source.complete, source.signal);
      if (!fixed && level.locked && sections.some((section, i) => section.end !== level.sections[i].end)) {
        sections = await analyzeSections(level.sections, true, source.textAt, source.complete, source.signal);
      }
      if (source.signal.aborted || source !== this.source) return;
      const changed = sections.some((section, i) => section.end !== level.sections[i].end);
      level.sections = sections;
      if (level === this.level && changed) {
        const index = this.focused?.dataset.sectionIndex;
        this.show(level, index === undefined ? undefined : Number(index));
      }
    } catch {
      // Page ranges and local excerpts remain available when analysis fails.
    } finally {
      level.settled = true;
      if (level === this.level) this.updateLabels(level);
    }
  }

  private show(level: SectionLevel, focus?: number): void {
    this.level = level;
    this.hovered = this.focused = undefined;
    this.track.replaceChildren();
    this.track.style.gridTemplateColumns = level.sections.map(({ start, end }) => `minmax(0, ${end - start + 1}fr)`).join(" ");
    for (const [index, section] of level.sections.entries()) {
      const expandable = level.depth < this.maxDepth && section.start < section.end;
      this.track.createEl("button", {
        cls: "pdf-agent-section-block",
        attr: { type: "button", "data-section-index": String(index), "aria-keyshortcuts": expandable ? "ArrowDown ArrowUp" : "ArrowUp" }
      });
    }
    this.root.hidden = false;
    this.updateLabels(level);
    this.onRangeChange();
    if (focus !== undefined) this.track.querySelector<HTMLButtonElement>(`[data-section-index="${focus}"]`)?.focus();
  }

  private updateLabels(level: SectionLevel): void {
    for (const [index, button] of Array.from(this.track.children).entries()) {
      const section = level.sections[index];
      const pages = pageRangeLabel(section);
      const title = section.title === pages ? "" : `，${section.title}`;
      button.setAttribute("aria-label", `分块 ${this.number(level, index)}，${pages}${title}`);
    }
    this.renderPreview();
  }

  private renderPreview(): void {
    const button = this.hovered ?? this.focused;
    const level = this.level;
    const index = Number(button?.dataset.sectionIndex);
    const section = level?.sections[index];
    for (const item of Array.from(this.track.children)) item.removeAttribute("aria-describedby");
    this.preview.hidden = !section;
    if (!button || !level || !section) return;
    button.setAttribute("aria-describedby", this.preview.id);
    this.preview.replaceChildren();
    const pages = pageRangeLabel(section);
    this.preview.createEl("strong", { text: section.title === pages ? pages : `${section.title} · ${pages}` });
    const excerpt = level.settled && !section.summary ? this.source?.textAt(section.start).trim().slice(0, 165) : undefined;
    this.preview.createDiv({ text: section.summary ?? (level.settled
      ? (excerpt ? `原文摘录 · ${excerpt}` : "此分块没有可用的文本简介。") : "正在生成简介…") });
  }

  private buttonAt(target: EventTarget | null): HTMLElement | undefined {
    if (!(target as Node | null)?.instanceOf?.(Element)) return;
    const button = (target as Element).closest<HTMLElement>("[data-section-index]");
    return button?.parentElement === this.track ? button : undefined;
  }

  private number(level: SectionLevel, index: number): string {
    return level.prefix ? `${level.prefix}.${index + 1}` : String(index + 1);
  }
}
