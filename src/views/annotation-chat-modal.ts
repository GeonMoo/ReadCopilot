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
  ask: (question: string, signal: AbortSignal) => Promise<string>,
  save: (entry: string) => Promise<void>
): Modal {
  const modal = new Modal(app).setTitle("Chat with this");
  const component = owner.addChild(new Component());
  const lifetime = new AbortController();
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
  const askButton = actions.createEl("button", { text: "Ask", cls: "mod-cta", attr: { type: "submit" } });

  const showTurn = (turn: ChatTurn) => {
    const article = transcript.createEl("article", { cls: "pdf-agent-chat-turn" });
    article.createEl("p", { text: turn.question, cls: "pdf-agent-chat-question" });
    const answer = article.createDiv("markdown-rendered");
    void MarkdownRenderer.render(app, normalizeConclusionMath(turn.answer), answer, details.sourcePath, component)
      .catch(() => { answer.setText(turn.answer); });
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
    transcript.scrollTop = transcript.scrollHeight;
  };
  turns.forEach(showTurn);
  component.registerDomEvent(form, "submit", (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || askButton.disabled) return;
    askButton.disabled = true;
    input.readOnly = true;
    status.setText("Waiting for an answer…");
    void ask(question, lifetime.signal).then((answer) => {
      if (lifetime.signal.aborted) return;
      const turn = { question, answer };
      turns.push(turn);
      showTurn(turn);
      input.value = "";
      status.setText("");
    }).catch((reason: unknown) => {
      if (!lifetime.signal.aborted) status.setText(errorMessage(reason));
    }).finally(() => {
      if (lifetime.signal.aborted) return;
      input.readOnly = false;
      askButton.disabled = false;
      input.focus();
    });
  });
  modal.onOpen = () => {
    transcript.scrollTop = transcript.scrollHeight;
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
