import { Component, MarkdownRenderer, Modal, type App } from "obsidian";
import type { AnnotationChatTurn } from "../analysis/provider/analysis-provider";
import { normalizeConclusionMath } from "./conclusion-markdown";

export interface AnnotationConversation {
  readonly id: string;
  readonly turns: AnnotationChatTurn[];
  savedTurns: number;
  saving?: Promise<void>;
}

export function createAnnotationChatModal(
  app: App,
  owner: Component,
  details: { page: number; selectedText?: string; sourcePath: string; useReadingTrail: boolean; searchFullDocumentByDefault: boolean },
  conversation: AnnotationConversation,
  ask: (question: string, searchWholePdf: boolean, useReadingTrail: boolean, signal: AbortSignal, onDelta: (delta: string) => void) => Promise<string>,
  save: (entry: string) => Promise<void>
): Modal {
  const { turns } = conversation;
  const modal = new Modal(app).setTitle("Chat with this");
  const component = owner.addChild(new Component());
  const lifetime = new AbortController();
  modal.modalEl.addClass("pdf-agent-chat-modal");
  modal.contentEl.addClass("pdf-agent-annotation-modal");
  modal.contentEl.createEl("p", {
    cls: "pdf-agent-chat-context",
    text: `Page ${details.page} · ${details.selectedText?.slice(0, 180) ?? "Region annotation"}`
  });
  const transcript = modal.contentEl.createDiv({ cls: "pdf-agent-chat-transcript", attr: { role: "log", "aria-label": "Conversation" } });
  const form = modal.contentEl.createEl("form");
  const input = form.createEl("textarea", {
    cls: "pdf-agent-conclusion-editor",
    attr: { rows: 3, required: true, "aria-label": "Question about this annotation", placeholder: "Ask about this annotation…" }
  });
  const status = form.createEl("p", { cls: "pdf-agent-chat-status", attr: { role: "status" } });
  const actions = form.createDiv("modal-button-container");
  const searchLabel = actions.createEl("label", { cls: "pdf-agent-chat-search-option" });
  const search = searchLabel.createEl("input", { attr: { type: "checkbox" } });
  search.checked = details.searchFullDocumentByDefault;
  searchLabel.createSpan({ text: "Search full document" });
  const trailLabel = actions.createEl("label", { cls: "pdf-agent-chat-search-option" });
  const trail = trailLabel.createEl("input", { attr: { type: "checkbox" } });
  trail.checked = details.useReadingTrail;
  trailLabel.createSpan({ text: "Use reading trail" });
  const askButton = actions.createEl("button", { text: "Ask", cls: "mod-cta", attr: { type: "submit" } });
  const saveActions = modal.contentEl.createDiv("pdf-agent-chat-save");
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
    const entry = turns.map(({ question, answer }) => `**Question:** ${question}\n\n**Answer**\n\n${answer}`).join("\n\n---\n\n");
    conversation.saving = save(entry).then(() => {
      conversation.savedTurns = count;
    }).finally(() => {
      conversation.saving = undefined;
    });
    void showSaveStatus(conversation.saving);
  });
  updateSave();
  if (conversation.saving) void showSaveStatus(conversation.saving);

  const addTurn = (question: string) => {
    const article = transcript.createEl("article", { cls: "pdf-agent-chat-turn" });
    article.createEl("p", { text: question, cls: "pdf-agent-chat-question" });
    return { article, answer: article.createDiv() };
  };
  const scrollToEnd = () => { transcript.scrollTop = transcript.scrollHeight; };
  const isNearEnd = () => transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= 24;
  const showTurn = (turn: AnnotationChatTurn, { answer } = addTurn(turn.question), follow = true) => {
    answer.empty();
    answer.removeClass("pdf-agent-chat-draft");
    answer.addClass("markdown-rendered");
    void MarkdownRenderer.render(app, normalizeConclusionMath(turn.answer), answer, details.sourcePath, component)
      .catch(() => { answer.setText(turn.answer); })
      .finally(() => { if (follow) scrollToEnd(); });
    if (follow) scrollToEnd();
  };
  turns.forEach((turn) => showTurn(turn));
  let failedTurn: HTMLElement | undefined;
  component.registerDomEvent(input, "keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat && !askButton.disabled) form.requestSubmit();
  });
  component.registerDomEvent(form, "submit", (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || askButton.disabled) return;
    failedTurn?.remove();
    failedTurn = undefined;
    const draft = addTurn(question);
    draft.answer.addClass("pdf-agent-chat-draft");
    const text = draft.answer.ownerDocument.createTextNode("");
    draft.answer.append(text);
    askButton.disabled = true;
    input.readOnly = true;
    search.disabled = true;
    trail.disabled = true;
    status.setText(search.checked ? "Checking the PDF for relevant passages…" : "Waiting for an answer…");
    scrollToEnd();
    void ask(question, search.checked, trail.checked, lifetime.signal, (delta) => {
      if (lifetime.signal.aborted) return;
      const follow = isNearEnd();
      if (!text.length) status.setText("Answering…");
      text.appendData(delta);
      if (follow) scrollToEnd();
    }).then((answer) => {
      if (lifetime.signal.aborted) return;
      const turn = { question, answer };
      const follow = isNearEnd();
      turns.push(turn);
      updateSave();
      input.value = "";
      status.setText("");
      showTurn(turn, draft, follow);
    }).catch((reason: unknown) => {
      if (lifetime.signal.aborted) return;
      if (text.length) failedTurn = draft.article;
      else draft.article.remove();
      status.setText(errorMessage(reason));
    }).finally(() => {
      if (lifetime.signal.aborted) return;
      input.readOnly = false;
      search.disabled = false;
      trail.disabled = false;
      askButton.disabled = false;
      input.focus();
    });
  });
  modal.onOpen = () => {
    scrollToEnd();
    input.focus();
  };
  modal.onClose = () => {
    lifetime.abort();
    owner.removeChild(component);
  };
  return modal;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
