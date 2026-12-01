import { Component, MarkdownRenderer, Modal, type App } from "obsidian";
import type { AnnotationChatTurn } from "../analysis/provider/analysis-provider";
import { normalizeConclusionMath } from "./conclusion-markdown";

export interface ChatTurn extends AnnotationChatTurn {
  saved?: boolean;
  saving?: Promise<void>;
}

export function createAnnotationChatModal(
  app: App,
  owner: Component,
  details: { page: number; selectedText?: string; sourcePath: string },
  turns: ChatTurn[],
  ask: (question: string, searchWholePdf: boolean, signal: AbortSignal, onDelta: (delta: string) => void) => Promise<string>,
  save: (entry: string) => Promise<void>
): Modal {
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
  searchLabel.createSpan({ text: "Search full document" });
  const askButton = actions.createEl("button", { text: "Ask", cls: "mod-cta", attr: { type: "submit" } });

  const addTurn = (question: string) => {
    const article = transcript.createEl("article", { cls: "pdf-agent-chat-turn" });
    article.createEl("p", { text: question, cls: "pdf-agent-chat-question" });
    return { article, answer: article.createDiv() };
  };
  const scrollToEnd = () => { transcript.scrollTop = transcript.scrollHeight; };
  const isNearEnd = () => transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= 24;
  const showTurn = (turn: ChatTurn, { article, answer } = addTurn(turn.question), follow = true) => {
    answer.empty();
    answer.removeClass("pdf-agent-chat-draft");
    answer.addClass("markdown-rendered");
    void MarkdownRenderer.render(app, normalizeConclusionMath(turn.answer), answer, details.sourcePath, component)
      .catch(() => { answer.setText(turn.answer); })
      .finally(() => { if (follow) scrollToEnd(); });
    const add = article.createEl("button", {
      text: turn.saved ? "Added to conclusion" : "Add to conclusion", attr: { type: "button" }
    });
    add.disabled = Boolean(turn.saved);
    const error = article.createDiv({ attr: { role: "status" } });
    const showSaveStatus = async (pending: Promise<void>) => {
      add.disabled = true;
      error.setText("");
      try {
        await pending;
        add.setText("Added to conclusion");
      } catch (reason) {
        add.disabled = false;
        error.setText(errorMessage(reason));
      }
    };
    if (turn.saving) void showSaveStatus(turn.saving);
    component.registerDomEvent(add, "click", () => {
      if (turn.saved || turn.saving) return;
      turn.saving = save(`**Question:** ${turn.question}\n\n**Answer**\n\n${turn.answer}`).then(() => {
        turn.saved = true;
      }).finally(() => {
        turn.saving = undefined;
      });
      void showSaveStatus(turn.saving);
    });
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
    status.setText(search.checked ? "Checking the PDF for relevant passages…" : "Waiting for an answer…");
    scrollToEnd();
    void ask(question, search.checked, lifetime.signal, (delta) => {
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
