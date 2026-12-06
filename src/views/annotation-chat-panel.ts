import { Component, MarkdownRenderer, setIcon, type App } from "obsidian";
import type { AnnotationChatTurn, PdfChatSearchHit } from "../analysis/provider/analysis-provider";
import { normalizeConclusionMath } from "./conclusion-markdown";

const waitingLabels = ["Thinking…", "Connecting the dots…", "Weighing the evidence…", "Doodling in the margins…"];
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

function excerptSentences(text: string, limit: number): string[] {
  const normalized = text.replace(/\s+/gu, " ").trim();
  const excerpts: string[] = [];
  for (const { segment, index } of sentences.segment(normalized)) {
    if (index === 0 && normalized.startsWith("…")) continue;
    const sentence = segment.trim();
    if (sentence.length < 20 || !/\p{L}/u.test(sentence)) continue;
    excerpts.push(sentence.length > 180 ? `${sentence.slice(0, 180).trimEnd()}…` : sentence);
    if (excerpts.length === limit) break;
  }
  return excerpts;
}

export interface AnnotationConversation {
  readonly id: string;
  readonly turns: AnnotationChatTurn[];
  savedTurns: number;
  saving?: Promise<void>;
}

export interface AnnotationChatOptions {
  useReadingTrail: boolean;
  searchFullDocumentByDefault: boolean;
}

export function mountAnnotationChat(
  app: App,
  owner: Component,
  panel: HTMLElement,
  close: () => void,
  startNew: (options: AnnotationChatOptions) => void,
  details: AnnotationChatOptions & { page: number; pageText: string; selectedText?: string; summary?: string; sourcePath: string },
  conversation: AnnotationConversation,
  ask: (question: string, searchWholePdf: boolean, useReadingTrail: boolean, signal: AbortSignal,
    onDelta: (delta: string) => void, onSearchResults: (hits: readonly PdfChatSearchHit[]) => void, reference?: string) => Promise<string>,
  save: (entry: string) => Promise<void>
): { focus(): void; dispose(): void } {
  const { turns } = conversation;
  const component = owner.addChild(new Component());
  const doc = panel.ownerDocument;
  const lifetime = new AbortController();
  let stopWaiting: (() => void) | undefined;
  component.register(() => {
    stopWaiting?.();
    lifetime.abort();
    panel.replaceChildren();
  });
  const header = panel.createDiv("pdf-agent-chat-header");
  const back = header.createEl("button", {
    cls: "pdf-agent-tool", attr: { type: "button", "aria-label": "Back to annotations", title: "Back to annotations" }
  });
  setIcon(back, "arrow-left");
  component.registerDomEvent(back, "click", close);
  header.createEl("p", {
    cls: "pdf-agent-chat-context",
    text: `Page ${details.page} · ${details.selectedText?.slice(0, 180) ?? "Region annotation"}`
  });
  const navigation = header.createEl("details", { cls: "pdf-agent-chat-navigation", attr: { hidden: "" } });
  const toggle = navigation.createEl("summary", { attr: { "aria-label": "Jump to a question" } });
  setIcon(toggle, "ellipsis");
  const questions = navigation.createEl("nav", { cls: "pdf-agent-chat-questions", attr: { "aria-label": "Conversation questions" } });
  component.registerDomEvent(doc, "pointerdown", (event) => {
    if (navigation.open && !navigation.contains(event.targetNode)) navigation.open = false;
  });
  const transcript = panel.createDiv({ cls: "pdf-agent-chat-transcript", attr: { role: "log", "aria-label": "Conversation", tabindex: "0" } });
  const askSelection = panel.createEl("button", {
    text: "Ask ReadCopilot", cls: "pdf-agent-chat-ask-selection", attr: { type: "button", hidden: "" }
  });
  const form = panel.createEl("form", { cls: "pdf-agent-chat-composer" });
  const referenceCard = form.createDiv({ cls: "pdf-agent-chat-reference", attr: { hidden: "" } });
  const referencePreview = referenceCard.createEl("blockquote", { cls: "pdf-agent-chat-reference-text", attr: { "aria-label": "Quoted answer" } });
  const removeReference = referenceCard.createEl("button", {
    cls: "clickable-icon", attr: { type: "button", "aria-label": "Remove reference" }
  });
  setIcon(removeReference, "x");
  const input = form.createEl("textarea", {
    cls: "pdf-agent-conclusion-editor",
    attr: { rows: 3, required: true, "aria-label": "Question about this annotation", placeholder: "Ask a question or enter /new" }
  });
  const status = form.createEl("p", { cls: "pdf-agent-chat-status", attr: { role: "status" } });
  const actions = form.createDiv("pdf-agent-chat-actions");
  const searchLabel = actions.createEl("label", { cls: "pdf-agent-chat-search-option" });
  const search = searchLabel.createEl("input", { attr: { type: "checkbox" } });
  search.checked = details.searchFullDocumentByDefault;
  searchLabel.createSpan({ text: "Search full document" });
  const trailLabel = actions.createEl("label", { cls: "pdf-agent-chat-search-option" });
  const trail = trailLabel.createEl("input", { attr: { type: "checkbox" } });
  trail.checked = details.useReadingTrail;
  trailLabel.createSpan({ text: "Use reading trail" });
  const askButton = actions.createEl("button", { text: "Ask", cls: "mod-cta", attr: { type: "submit" } });
  let reference: string | undefined;
  const setReference = (value?: string) => {
    reference = value;
    referencePreview.setText(value ?? "");
    referenceCard.hidden = !value;
  };
  let offeredReference = "";
  let selecting = false;
  const clearSelectionAction = () => {
    offeredReference = "";
    askSelection.hidden = true;
  };
  const updateSelectionAction = () => {
    if (doc.activeElement === askSelection && !askSelection.hidden) return;
    const selection = doc.getSelection();
    const range = !selecting && !askButton.disabled && selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    const node = range?.commonAncestorContainer;
    const answer = (node?.instanceOf(Element) ? node : node?.parentElement)?.closest(".pdf-agent-chat-answer");
    const text = answer && transcript.contains(answer) ? selection?.toString().trim() : undefined;
    if (!range || !text) return clearSelectionAction();
    const view = transcript.getBoundingClientRect();
    const visibleTop = Math.max(view.top, answer?.previousElementSibling?.getBoundingClientRect().bottom ?? view.top);
    const selected = Array.from(range.getClientRects()).find(({ left, right, top, bottom }) =>
      right > view.left && left < view.right && bottom > visibleTop && top < view.bottom && right > left && bottom > top);
    if (!selected) return clearSelectionAction();

    offeredReference = text;
    askSelection.hidden = false;
    const bounds = panel.getBoundingClientRect();
    const { width, height } = askSelection.getBoundingClientRect();
    const gap = 6;
    const left = Math.max(view.left + gap, Math.min(selected.left, view.right - width - gap));
    const above = selected.top - height - gap;
    const top = above >= visibleTop ? above : Math.min(selected.bottom + gap, view.bottom - height - gap);
    askSelection.setCssProps({
      "--pdf-agent-selection-left": `${left - bounds.left + panel.scrollLeft}px`,
      "--pdf-agent-selection-top": `${Math.max(view.top, top) - bounds.top + panel.scrollTop}px`
    });
  };
  component.registerDomEvent(transcript, "pointerdown", (event) => {
    if (event.button !== 0) return;
    selecting = true;
    clearSelectionAction();
  });
  const finishSelection = () => {
    if (!selecting) return;
    selecting = false;
    updateSelectionAction();
  };
  component.registerDomEvent(doc, "pointerup", finishSelection);
  component.registerDomEvent(doc, "pointercancel", finishSelection);
  component.registerDomEvent(doc, "selectionchange", updateSelectionAction);
  component.registerDomEvent(panel, "scroll", updateSelectionAction, { capture: true, passive: true });
  component.registerDomEvent(askSelection, "mousedown", (event) => { event.preventDefault(); });
  component.registerDomEvent(askSelection, "click", () => {
    if (!offeredReference || askButton.disabled) return;
    setReference(offeredReference);
    clearSelectionAction();
    doc.getSelection()?.removeAllRanges();
    input.focus({ preventScroll: true });
  });
  component.registerDomEvent(removeReference, "click", () => {
    setReference();
    input.focus({ preventScroll: true });
  });
  component.registerDomEvent(panel, "keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.stopPropagation();
    if (navigation.open) {
      navigation.open = false;
      toggle.focus();
    } else if (!askSelection.hidden) {
      clearSelectionAction();
      doc.getSelection()?.removeAllRanges();
      transcript.focus({ preventScroll: true });
    } else {
      close();
    }
  });
  const saveActions = form.createDiv("pdf-agent-chat-save");
  const saveError = saveActions.createSpan({ attr: { role: "status" } });
  const add = saveActions.createEl("button", { attr: { type: "button" } });
  const updateSave = () => {
    const saved = turns.length === conversation.savedTurns;
    saveActions.hidden = !turns.length;
    add.disabled = saved || Boolean(conversation.saving);
    add.setText(conversation.saving ? "Adding to conclusion…" : saved ? "Added to conclusion" : "Add to conclusion");
  };
  const showSaveStatus = async (pending: Promise<void>) => {
    saveError.setText("");
    updateSave();
    try {
      await pending;
    } catch (reason) {
      saveError.setText(errorMessage(reason));
    } finally {
      updateSave();
    }
  };
  component.registerDomEvent(add, "click", () => {
    if (conversation.saving || turns.length === conversation.savedTurns) return;
    const count = turns.length;
    const entry = turns.map(({ question, reference, answer }) => {
      const quote = reference ? `**Reference from answer**\n\n${reference.split(/\r?\n/).map((line) => `> ${line}`).join("\n")}\n\n` : "";
      return `${quote}**Question:** ${question}\n\n**Answer**\n\n${answer}`;
    }).join("\n\n---\n\n");
    conversation.saving = save(entry).then(() => {
      conversation.savedTurns = count;
    }).finally(() => {
      conversation.saving = undefined;
    });
    void showSaveStatus(conversation.saving);
  });
  updateSave();
  if (conversation.saving) void showSaveStatus(conversation.saving);

  const destinations = new WeakMap<HTMLButtonElement, { article: HTMLElement; heading: HTMLElement }>();
  let jumps = 0;
  component.registerDomEvent(questions, "click", (event) => {
    const target = event.targetNode;
    const button = target?.instanceOf(Element) ? target.closest("button") : null;
    const destination = button && destinations.get(button);
    if (!destination) return;
    jumps++;
    navigation.open = false;
    const { article, heading } = destination;
    transcript.scrollTop += article.getBoundingClientRect().top - transcript.getBoundingClientRect().top;
    heading.focus({ preventScroll: true });
  });

  const addTurn = (question: string, reference?: string) => {
    const article = transcript.createEl("article", { cls: "pdf-agent-chat-turn" });
    const sticky = article.createDiv("pdf-agent-chat-sticky-question");
    const heading = sticky.createDiv({ cls: "pdf-agent-chat-question", attr: { tabindex: "0" } });
    if (reference) heading.createDiv({ text: reference, cls: "pdf-agent-chat-turn-reference", attr: { title: reference } });
    heading.createSpan({ text: question });
    const entry = questions.createEl("button", { attr: { type: "button" } });
    entry.createSpan({ text: question });
    destinations.set(entry, { article, heading });
    navigation.hidden = questions.childElementCount < 2;
    return {
      answer: article.createDiv("pdf-agent-chat-answer"),
      remove: () => {
        article.remove();
        entry.remove();
        navigation.hidden = questions.childElementCount < 2;
        if (navigation.hidden) navigation.open = false;
      }
    };
  };
  const scrollToEnd = () => { transcript.scrollTop = transcript.scrollHeight; };
  const isNearEnd = () => transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= 24;
  const showTurn = (turn: AnnotationChatTurn, { answer } = addTurn(turn.question, turn.reference), follow = true) => {
    const renderJump = jumps;
    answer.empty();
    answer.removeClass("pdf-agent-chat-draft");
    answer.addClass("markdown-rendered");
    void MarkdownRenderer.render(app, normalizeConclusionMath(turn.answer), answer, details.sourcePath, component)
      .catch(() => { answer.setText(turn.answer); })
      .finally(() => { if (follow && renderJump === jumps) scrollToEnd(); });
    if (follow) scrollToEnd();
  };
  turns.forEach((turn) => showTurn(turn));
  let removeFailedTurn: (() => void) | undefined;
  component.registerDomEvent(input, "keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat && !askButton.disabled) form.requestSubmit();
  });
  component.registerDomEvent(form, "submit", (event) => {
    event.preventDefault();
    const originalInput = input.value;
    const question = originalInput.trim();
    if (!question || askButton.disabled) return;
    if (question === "/new") {
      if (conversation.saving) {
        status.setText("Wait for the conversation to finish saving, then submit /new again.");
        return;
      }
      startNew({ useReadingTrail: trail.checked, searchFullDocumentByDefault: search.checked });
      return;
    }
    removeFailedTurn?.();
    removeFailedTurn = undefined;
    const submittedReference = reference;
    const draft = addTurn(question, submittedReference);
    draft.answer.addClass("pdf-agent-chat-draft");
    const waiting = draft.answer.createDiv({ cls: "pdf-agent-chat-waiting", attr: { "aria-live": "off" } });
    const activity = waiting.createDiv("pdf-agent-chat-activity");
    setIcon(activity.createSpan({ cls: "pdf-agent-chat-spark", attr: { "aria-hidden": "true" } }), "sparkles");
    const label = activity.createSpan();
    const preview = waiting.createDiv("pdf-agent-chat-preview");
    const source = preview.createDiv("pdf-agent-chat-preview-source");
    const sentence = preview.createDiv("pdf-agent-chat-preview-text");
    const excerpts: { text: string; source: string }[] = [];
    const addExcerpts = (texts: readonly string[], source: string) => {
      for (const text of texts) {
        if (!excerpts.some((excerpt) => excerpt.text === text)) excerpts.push({ text, source });
      }
    };
    if (details.summary) addExcerpts([details.summary], `Takeaway · page ${details.page}`);
    const pageSource = `PDF excerpt · page ${details.page}`;
    addExcerpts(excerptSentences(details.selectedText ?? "", 1), pageSource);
    addExcerpts(excerptSentences(details.pageText, 2), pageSource);
    let frame = 0;
    const rotate = () => {
      label.setText(waitingLabels[frame % waitingLabels.length]);
      const excerpt = excerpts[frame % excerpts.length];
      preview.hidden = !excerpt;
      if (excerpt) {
        source.setText(excerpt.source);
        sentence.setText(excerpt.text);
      }
      frame++;
    };
    rotate();
    const timer = window.setInterval(rotate, 4500);
    stopWaiting = () => {
      window.clearInterval(timer);
      waiting.remove();
      status.setText("");
      status.removeClass("pdf-agent-chat-status-waiting");
      stopWaiting = undefined;
    };
    const text = draft.answer.ownerDocument.createTextNode("");
    draft.answer.append(text);
    askButton.disabled = true;
    input.readOnly = true;
    input.value = "";
    clearSelectionAction();
    setReference();
    search.disabled = true;
    trail.disabled = true;
    status.addClass("pdf-agent-chat-status-waiting");
    status.setText("Preparing an answer…");
    scrollToEnd();
    void ask(question, search.checked, trail.checked, lifetime.signal, (delta) => {
      if (lifetime.signal.aborted || !delta) return;
      const follow = isNearEnd();
      if (delta.trim()) stopWaiting?.();
      text.appendData(delta);
      if (follow) scrollToEnd();
    }, (hits) => {
      if (!stopWaiting) return;
      for (const { page, excerpt } of hits.slice(0, 4)) {
        addExcerpts(excerptSentences(excerpt, 1), `PDF excerpt · page ${page}`);
      }
    }, submittedReference).then((answer) => {
      if (lifetime.signal.aborted) return;
      stopWaiting?.();
      const turn = { question, answer, ...(submittedReference ? { reference: submittedReference } : {}) };
      const follow = isNearEnd();
      turns.push(turn);
      updateSave();
      showTurn(turn, draft, follow);
    }).catch((reason: unknown) => {
      if (lifetime.signal.aborted) return;
      stopWaiting?.();
      if (text.length) removeFailedTurn = draft.remove;
      else draft.remove();
      input.value = originalInput;
      setReference(submittedReference);
      status.setText(errorMessage(reason));
    }).finally(() => {
      if (lifetime.signal.aborted) return;
      input.readOnly = false;
      search.disabled = false;
      trail.disabled = false;
      askButton.disabled = false;
    });
  });
  scrollToEnd();
  return {
    focus: () => input.focus({ preventScroll: true }),
    dispose: () => owner.removeChild(component)
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
