import type { Component } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocumentSectionStrip } from "../../src/views/document-section-strip";

class SectionElement {
  readonly children: SectionElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  readonly events: Record<string, (event: object) => void> = {};
  readonly animations: Keyframe[][] = [];
  parentElement?: SectionElement;
  hidden = false;
  id = "";
  text = "";

  createEl(_tag: string, options?: { text?: string; attr?: Record<string, string> }): SectionElement {
    const child = new SectionElement();
    child.parentElement = this;
    child.text = options?.text ?? "";
    Object.assign(child.attributes, options?.attr);
    child.id = child.attributes.id ?? "";
    if ("data-section-index" in child.attributes) child.dataset.sectionIndex = child.attributes["data-section-index"];
    this.children.push(child);
    return child;
  }

  createDiv(options?: { text?: string; attr?: Record<string, string> }): SectionElement { return this.createEl("div", options); }
  append(child: SectionElement): void { child.parentElement = this; this.children.push(child); }
  replaceChildren(): void { this.children.length = 0; }
  setAttribute(name: string, value: string): void { this.attributes[name] = value; }
  removeAttribute(name: string): void { delete this.attributes[name]; }
  instanceOf(element: typeof SectionElement): boolean { return this instanceof element; }
  closest(): SectionElement | undefined { return this.dataset.sectionIndex === undefined ? undefined : this; }
  getBoundingClientRect(): { left: number; right: number } {
    const index = Number(this.dataset.sectionIndex);
    return { left: index * 10, right: (index + 1) * 10 };
  }
  animate(keyframes: Keyframe[]): Animation {
    this.animations.push(keyframes);
    return { cancel() {} } as Animation;
  }
}

describe("document section strip", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows an async preview and analyzes only the branches opened by the wheel", async () => {
    vi.stubGlobal("Element", SectionElement);
    const host = new SectionElement();
    const owner = {
      registerDomEvent(element: SectionElement, type: string, listener: (event: object) => void) {
        element.events[type] = listener;
      }
    };
    const annotations = new SectionElement();
    const onRangeChange = vi.fn();
    const strip = new DocumentSectionStrip(host as unknown as HTMLElement, owner as unknown as Component,
      annotations as unknown as HTMLElement, onRangeChange);
    const [ruler, tooltip] = host.children[0].children;
    const [scale] = ruler.children;
    const [track, glance] = scale.children;
    const controller = new AbortController();
    const complete = vi.fn(async (_system: string, text: string) => {
      const { sections } = JSON.parse(text) as { sections: { start: number; end: number }[] };
      return JSON.stringify(sections.map((section) => ({ ...section, title: "Methods", summary: "Summary of the evidence." })));
    });
    await strip.open({
      pageCount: 100, complete, signal: controller.signal,
      textAt: () => "Evidence", navigate: async () => {}
    });
    expect(track.children).toHaveLength(10);
    expect(track.children.every((button) => !button.text)).toBe(true);
    expect(glance).toBe(annotations);
    expect(strip.visibleRange).toEqual({ start: 1, end: 100 });
    expect(track.style.gridTemplateColumns).toBe(Array.from({ length: 10 }, () => "minmax(0, 10fr)").join(" "));
    expect(complete).toHaveBeenCalledTimes(1);
    track.events.mouseover({ target: track.children[1] });
    await vi.waitFor(() => expect(tooltip.children[1]?.text).toBe("Summary of the evidence."));

    const wheel = (index: number, deltaY: number, timeStamp: number, target = track.children[index]) => ruler.events.wheel({
      target, clientX: index * 10 + 5, deltaY, deltaX: 0, timeStamp, preventDefault() {}
    });
    const tick = glance.createEl("button");
    wheel(1, -80, 500, tick);
    await vi.waitFor(() => expect(track.children[0]?.attributes["aria-label"]).toMatch(/^分块 2\.1，/));
    expect(strip.visibleRange).toEqual({ start: 11, end: 20 });
    expect(scale.animations[0][0].transform).toBe("translateX(10%) scaleX(0.1)");
    expect(JSON.parse(complete.mock.calls[1][1]).range).toEqual({ start: 11, end: 20 });
    wheel(0, -80, 520);
    expect(complete).toHaveBeenCalledTimes(2);
    wheel(0, -80, 800);
    await vi.waitFor(() => expect(track.children[0]?.attributes["aria-label"]).toMatch(/^分块 2\.1\.1，/));
    wheel(0, -80, 1100);
    expect(track.children[0]?.attributes["aria-label"]).toMatch(/^分块 2\.1\.1，/);
    expect(complete).toHaveBeenCalledTimes(3);

    wheel(0, 80, 1400);
    expect(strip.visibleRange).toEqual({ start: 11, end: 20 });
    expect(scale.animations).toHaveLength(3);
    wheel(0, -80, 1700);
    expect(track.children[0]?.attributes["aria-label"]).toMatch(/^分块 2\.1\.1，/);
    expect(complete).toHaveBeenCalledTimes(3);
    expect(onRangeChange).toHaveBeenCalledTimes(5);
    controller.abort();
    strip.clear();
    expect(track.children).toHaveLength(0);
  });
});
