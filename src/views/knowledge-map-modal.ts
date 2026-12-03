import { arrayBufferToBase64, Component, FuzzySuggestModal, MarkdownRenderer, Modal, Notice, TFile, type App } from "obsidian";
import { ProviderClient } from "../analysis/provider/provider-client";
import { acceptsCapture, createProviderConfig } from "../analysis/provider/provider-config";
import type { AnnotationMetadata } from "../domain/annotation";
import { researchKnowledge, type KnowledgeDraft } from "../knowledge/knowledge-agent";
import { applyChanges, createNode, findingBody, knowledgeMarkdown, knowledgeNodeTitle, nodeVersionId, proposedChanges, sameFinding, stampNode, type Citation, type FindingChange, type NodeVersion } from "../knowledge/knowledge-node";
import { KnowledgeVault } from "../knowledge/knowledge-vault";
import { MaterialSnapshots, type Evidence, type MaterialSnapshot } from "../knowledge/material-snapshots";
import type PdfContextualAnnotationPlugin from "../main";
import { PositionIndex } from "../storage/position-index";
import { normalizeConclusionMath } from "./conclusion-markdown";

interface ReviewTarget {
  readonly file: TFile;
  readonly markdown: string;
  readonly disk: string;
  readonly version: NodeVersion;
}

interface HistoryNavigation {
  readonly openVersion: (title: string, id: string) => Promise<void>;
  readonly openOriginal: (material: MaterialSnapshot) => Promise<void>;
}

export function registerKnowledgeMaps(plugin: PdfContextualAnnotationPlugin, directory: string): void {
  const { app, vaultFileSystem: fs } = plugin;
  const snapshots = new MaterialSnapshots(fs, directory + "/knowledge-snapshots");
  const vault = () => new KnowledgeVault(app, fs, plugin.settings.annotationsRoot);
  const openModals = new Set<Modal>();
  const open = (modal: Modal) => {
    openModals.add(modal);
    const onClose = modal.onClose.bind(modal);
    modal.onClose = () => {
      openModals.delete(modal);
      onClose();
    };
    modal.open();
  };
  plugin.register(() => {
    for (const modal of openModals) modal.close();
  });
  const navigation: HistoryNavigation = {
    openVersion: async (title, id) => open(await historyModal(app, snapshots, title, id, navigation)),
    openOriginal: async (material) => {
      if (!material.metadata) return;
      const saved = JSON.parse(material.metadata) as AnnotationMetadata;
      const index = await new PositionIndex(fs, plugin.settings.annotationsRoot).load();
      const current = index.byAnnotationId[saved.annotationId];
      const file = app.vault.getAbstractFileByPath(current?.pdfPath ?? saved.source.pdfPath);
      if (!(file instanceof TFile)) throw new Error("The original document is unavailable.");
      await (await plugin.activateWorkbench(file)).revealSavedLocation(saved.source, saved.annotationId);
    }
  };
  const withNode = async (visit: (file: TFile, markdown: string, id: string, disk: string) => Promise<void>) => {
    const source = vault();
    const active = app.workspace.getActiveFile();
    if (active?.extension === "md") {
      const { markdown, disk } = await source.reviewNote(active);
      const id = nodeVersionId(markdown);
      if (id) return visit(active, markdown, id, disk);
    }
    const choices: TFile[] = [];
    for (const file of source.nodeFiles()) {
      if (nodeVersionId(await source.readNote(file))) choices.push(file);
    }
    if (!choices.length) {
      new Notice("No knowledge nodes yet. Run Create knowledge map.");
      return;
    }
    open(new KnowledgeFilePicker(app, choices, "Choose a knowledge node", (file) => {
      void source.reviewNote(file).then(({ markdown, disk }) => {
        const id = nodeVersionId(markdown);
        if (!id) throw new Error("The selected note is no longer a knowledge node.");
        return visit(file, markdown, id, disk);
      }).catch(notifyFailure);
    }));
  };

  function draftModal(target?: ReviewTarget) {
    const source = vault();
    const modal = new Modal(app).setTitle(target ? "Update knowledge map" : "Create knowledge map");
    modal.modalEl.addClass("pdf-agent-knowledge-modal");
    const life = new Component();
    life.load();
    const cancellation = new AbortController();
    const { signal } = cancellation;
    const notes = new Set<TFile>();
    for (const citation of uniqueCitations(target?.version.findings ?? [])) {
      if (citation.kind !== "note") continue;
      const file = app.vault.getAbstractFileByPath(citation.path);
      if (file instanceof TFile) notes.add(file);
    }
    const chat: string[] = [];
    const transcript = modal.contentEl.createEl("details");
    transcript.createEl("summary", { text: "Conversation" });
    const turns = transcript.createDiv({ attr: { role: "log", "aria-label": "Conversation" } });
    transcript.hidden = true;
    const review = modal.contentEl.createDiv();
    const form = modal.contentEl.createEl("form");
    const label = form.createEl("label");
    const inputTitle = label.createSpan({ text: target ? "Focus for this update (optional)" : "Question" });
    const input = label.createEl("textarea", { attr: { rows: "3", maxlength: "1800" } });
    const selectedNotes = form.createDiv();
    const nameLabel = target ? undefined : form.createEl("label", { cls: "pdf-agent-knowledge-name", attr: { hidden: "" } });
    nameLabel?.createSpan({ text: "Node name" });
    const nameInput = nameLabel?.createEl("input", { attr: { type: "text", maxlength: "90" } });
    const status = form.createEl("p", { attr: { role: "status" } });
    const actions = form.createDiv("modal-button-container");
    const addNote = button(actions, "Add a vault note");
    const send = actions.createEl("button", { cls: "mod-cta", text: target ? "Review evidence" : "Draft knowledge node", attr: { type: "submit" } });
    const accept = button(actions, "Accept draft");
    accept.hidden = true;
    let draft: KnowledgeDraft | undefined;
    let changes: FindingChange[] = [];
    const chosen = new Set<string>();
    let reviewLife = life.addChild(new Component());
    let notesLife = life.addChild(new Component());
    let question = target?.version.question ?? "";
    let focus = "";
    let busy = false;
    let notesChanged = false;
    let nameEdited = false;
    if (target) {
      transcript.before(modal.contentEl.createEl("p", { text: question }));
    }

    const hasSelection = () => target ? chosen.size > 0 : Boolean(draft?.findings.length);
    const refreshButtons = () => {
      accept.hidden = !draft || !hasSelection();
      accept.disabled = busy || notesChanged || Boolean(nameInput && !nameInput.value.trim());
      addNote.disabled = busy;
      send.disabled = busy;
      input.readOnly = busy;
      if (nameInput) nameInput.readOnly = busy;
      review.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((box) => { box.disabled = busy; });
      selectedNotes.querySelectorAll<HTMLButtonElement>("button").forEach((remove) => { remove.disabled = busy; });
    };
    const refreshNotes = () => {
      life.removeChild(notesLife);
      notesLife = life.addChild(new Component());
      selectedNotes.empty();
      for (const file of notes) {
        const remove = button(selectedNotes, "Remove " + file.path);
        notesLife.registerDomEvent(remove, "click", () => {
          notes.delete(file);
          if (draft) notesChanged = true;
          refreshNotes();
          refreshButtons();
        });
      }
      if (notesChanged) status.setText("Generate a revised draft to apply the selected notes.");
    };

    const showReview = (result: KnowledgeDraft, path: string) => {
      life.removeChild(reviewLife);
      reviewLife = life.addChild(new Component());
      review.empty();
      if (result.summary) renderMarkdown(app, review, knowledgeMarkdown(result.summary), path, reviewLife);
      const citationSources = new Map<string, Citation>();
      if (target) {
        const priorChanges = new Map(changes.map((change) => [change.id, change]));
        const priorChoices = new Set(chosen);
        changes = proposedChanges(target.markdown, target.version, result.findings, result.reasons);
        chosen.clear();
        if (!changes.length) review.createEl("p", { text: "No material changes. The node is already up to date." });
        for (const change of changes) {
          const item = review.createEl("article", { cls: "pdf-agent-knowledge-change" });
          const label = item.createEl("label");
          const check = label.createEl("input", { attr: { type: "checkbox" } });
          const priorChange = priorChanges.get(change.id);
          const unchanged = priorChange && (priorChange.after && change.after
            ? sameFinding(priorChange.after, change.after) : priorChange.after === change.after);
          check.checked = unchanged ? priorChoices.has(change.id) : !change.conflict;
          label.appendText(change.conflict ? " Replace manually edited text" : " Include this change");
          if (check.checked) chosen.add(change.id);
          reviewLife.registerDomEvent(check, "change", () => {
            if (check.checked) chosen.add(change.id);
            else chosen.delete(change.id);
            refreshButtons();
          });
          item.createEl("p", { text: change.reason });
          if (change.before !== undefined) {
            item.createEl("strong", { text: "Current text" });
            item.createEl("div", { cls: "pdf-agent-knowledge-verbatim", text: change.before });
          }
          item.createEl("strong", { text: "Proposed text" });
          if (change.after) renderMarkdown(app, item, findingBody(change.after), path, reviewLife);
          else item.createEl("p", { text: "Remove this finding." });
          for (const citation of change.after?.citations ?? []) citationSources.set(citation.digest, citation);
          for (const citation of target.version.findings.find(({ id }) => id === change.id)?.citations ?? []) {
            citationSources.set(citation.digest, citation);
          }
        }
      } else {
        if (!result.findings.length) review.createEl("p", { text: "No finding has enough evidence to create a node yet." });
        for (const finding of result.findings) {
          const item = review.createEl("article", { cls: "pdf-agent-knowledge-change" });
          renderMarkdown(app, item, findingBody(finding), path, reviewLife);
          for (const citation of finding.citations) citationSources.set(citation.digest, citation);
        }
      }
      if (result.leads.length) {
        const leads = review.createEl("details");
        leads.createEl("summary", { text: "Unverified leads" });
        const list = leads.createEl("ul");
        for (const lead of result.leads) list.createEl("li", { text: lead });
      }
      if (citationSources.size) showCitations(review, [...citationSources.values()], result.evidence, snapshots, app, reviewLife, navigation);
      if (!citationSources.size && result.searchMatches.length) {
        showCitations(review, result.searchMatches, result.evidence, snapshots, app, reviewLife, navigation, "Search results");
      }
    };

    if (nameInput) {
      life.registerDomEvent(nameInput, "input", () => {
        nameEdited = true;
        refreshButtons();
      });
      life.registerDomEvent(nameInput, "keydown", (event) => {
        if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (!event.repeat) accept.click();
      });
    }
    life.registerDomEvent(addNote, "click", () => {
      const stored = plugin.settings.annotationsRoot + "/";
      const items = app.vault.getMarkdownFiles().filter((file) =>
        file !== target?.file && !notes.has(file) &&
        !(file.path.startsWith(stored) && /^[\w-]+\/annotations\/(?:\.deleted-)?ann-[a-f0-9]{24}\//.test(file.path.slice(stored.length))));
      open(new KnowledgeFilePicker(app, items, "Choose a vault note", (file) => {
        if (signal.aborted) return;
        notes.add(file);
        if (draft) notesChanged = true;
        refreshNotes();
        refreshButtons();
      }));
    });
    life.registerDomEvent(form, "submit", (event) => {
      event.preventDefault();
      const message = input.value.trim();
      if (busy || (!draft && !target && !message) || (draft && !message && !notesChanged)) return;
      if (!draft) {
        if (target) focus = message;
        else question = message;
      }
      const conversation = draft && message ? [...chat, message] : chat;
      busy = true;
      refreshButtons();
      status.setText("Searching annotations, historical conclusions and knowledge nodes…");
      void (async () => {
        const config = createProviderConfig(plugin.settings);
        const apiKey = config.harness ? null : await plugin.secrets.getProviderApiKey(config.providerId);
        const provider = new ProviderClient({ config, apiKey });
        const catalog = await source.catalog([...notes], target?.file, signal);
        const result = await researchKnowledge({
          question, focus, catalog, source, previous: target?.version, current: target?.markdown, priorDraft: draft, chat: conversation,
          vision: acceptsCapture(config),
          complete: (system, prompt, requestSignal, image) => provider.completeKnowledgePrompt(system, prompt, requestSignal, image),
          onProgress: (message) => status.setText(message)
        }, signal);
        signal.throwIfAborted();
        plugin.readingActivity?.aiCompleted();
        if (draft && message) chat.push(message);
        if (nameLabel && nameInput) {
          nameLabel.hidden = !result.findings.length;
          if (!nameEdited) nameInput.value = knowledgeNodeTitle(result.suggestedTitle || question);
        }
        const path = target?.file.path ?? source.newPath(nameInput?.value || question);
        transcript.hidden = false;
        const turn = turns.createEl("article", { cls: "pdf-agent-knowledge-change" });
        turn.createEl("p", { text: message || (draft ? "Selected notes updated" : question), cls: "pdf-agent-knowledge-verbatim" });
        if (result.summary) renderMarkdown(app, turn, knowledgeMarkdown(result.summary), path, life);
        draft = result;
        notesChanged = false;
        showReview(result, path);
        input.value = "";
        inputTitle.setText("Refine this draft");
        send.setText("Send");
        status.setText("");
      })().catch((error: unknown) => {
        if (!signal.aborted) status.setText(messageOf(error));
      }).finally(() => {
        busy = false;
        if (!signal.aborted) {
          refreshButtons();
          input.focus();
        }
      });
    });
    life.registerDomEvent(accept, "click", () => {
      if (!draft || accept.disabled || busy || notesChanged || !hasSelection()) return;
      const accepted = draft;
      busy = true;
      refreshButtons();
      status.setText("Saving the node and cited material snapshots…");
      void (async () => {
        const id = target?.version.id ?? globalThis.crypto.randomUUID();
        const name = nameInput?.value ?? question;
        const path = target?.file.path ?? source.newPath(name);
        const content = target
          ? applyChanges(target.markdown, target.version, changes.filter((change) => chosen.has(change.id)))
          : { markdown: createNode(id, knowledgeNodeTitle(name), accepted.findings), findings: accepted.findings };
        for (const citation of uniqueCitations(content.findings)) {
          const evidence = accepted.evidence.get(citation.digest);
          if (evidence) await snapshots.saveMaterial(evidence);
          else await snapshots.readMaterial(citation.digest);
        }
        const digest = await snapshots.saveNode({
          id, question, path, createdAt: new Date().toISOString(),
          previous: target && nodeVersionId(target.markdown), ...content
        });
        const file = await source.publish(path, stampNode(content.markdown, digest),
          target && { file: target.file, expected: target.markdown, reviewedDisk: target.disk });
        modal.close();
        new Notice(target ? "Knowledge node updated." : "Knowledge node created.");
        if (app.workspace.getActiveFile() !== file) await app.workspace.getLeaf("tab").openFile(file);
      })().catch((error: unknown) => {
        if (signal.aborted) notifyFailure(error);
        else status.setText(messageOf(error));
      }).finally(() => {
        busy = false;
        if (!signal.aborted) refreshButtons();
      });
    });
    modal.onOpen = () => {
      refreshNotes();
      input.focus();
    };
    modal.onClose = () => {
      cancellation.abort();
      life.unload();
    };
    open(modal);
  }

  plugin.addCommand({ id: "create-knowledge-map", name: "Create knowledge map", callback: () => draftModal() });
  plugin.addCommand({
    id: "update-knowledge-map", name: "Update knowledge map", callback: () => {
      void withNode(async (file, markdown, id, disk) => draftModal({ file, markdown, disk, version: await snapshots.readNode(id) })).catch(notifyFailure);
    }
  });
  plugin.addCommand({
    id: "knowledge-map-history", name: "View knowledge map history", callback: () => {
      void withNode(async (file, _markdown, id) => navigation.openVersion(file.basename, id)).catch(notifyFailure);
    }
  });
}

async function historyModal(app: App, snapshots: MaterialSnapshots, title: string, first: string, navigation: HistoryNavigation): Promise<Modal> {
  const frames = [await snapshots.readNode(first)];
  const modal = new Modal(app).setTitle(title + " · Knowledge map history");
  modal.modalEl.addClass("pdf-agent-knowledge-modal");
  const life = new Component();
  life.load();
  let closed = false;
  const parent = modal.contentEl;
  let index = 0;
  const toolbar = parent.createDiv("modal-button-container");
  const newer = button(toolbar, "Newer version");
  const older = button(toolbar, "Earlier version");
  const status = parent.createEl("p", { attr: { role: "status" } });
  const view = parent.createDiv();
  let viewLife = life.addChild(new Component());
  const render = () => {
    life.removeChild(viewLife);
    viewLife = life.addChild(new Component());
    view.empty();
    const version = frames[index];
    status.setText(new Date(version.createdAt).toLocaleString());
    older.disabled = !version.previous;
    newer.disabled = index === 0;
    const markdown = view.createEl("details", { attr: { open: "" } });
    markdown.createEl("summary", { text: "Saved node" });
    markdown.createEl("div", { cls: "pdf-agent-knowledge-verbatim", text: version.markdown.replace(/<!-- readcopilot:[\s\S]*?-->/g, "").trim() });
    showCitations(view, uniqueCitations(version.findings), new Map(), snapshots, app, viewLife, navigation);
  };
  life.registerDomEvent(newer, "click", () => {
    if (index) index--;
    render();
  });
  life.registerDomEvent(older, "click", () => {
    const { previous } = frames[index];
    if (!previous) return;
    if (frames[index + 1]) {
      index++;
      render();
      return;
    }
    older.disabled = true;
    newer.disabled = true;
    void snapshots.readNode(previous).then((version) => {
      if (closed) return;
      frames.push(version);
      index++;
      render();
    }).catch((error: unknown) => {
      if (closed) return;
      render();
      status.setText(messageOf(error));
    });
  });
  modal.onClose = () => {
    closed = true;
    life.unload();
  };
  render();
  return modal;
}

function showCitations(parent: HTMLElement, citations: readonly Citation[], available: ReadonlyMap<string, Evidence>,
  snapshots: MaterialSnapshots, app: App, life: Component, navigation: HistoryNavigation, label = "Cited evidence"): void {
  if (!citations.length) return;
  let active = true;
  life.register(() => { active = false; });
  const sources = parent.createEl("details", { attr: { open: "" } });
  sources.createEl("summary", { text: label + " (" + citations.length + ")" });
  for (const citation of citations) {
    const item = sources.createEl("details", { cls: "pdf-agent-knowledge-change" });
    item.createEl("summary", { text: citation.label });
    const current = button(item, "Open current material");
    life.registerDomEvent(current, "click", () => {
      const file = app.vault.getAbstractFileByPath(citation.path);
      if (file instanceof TFile) void app.workspace.getLeaf("tab").openFile(file).catch(notifyFailure);
      else new Notice("This material has moved or is no longer in the vault.");
    });
    const body = item.createDiv();
    let loaded = false;
    life.registerDomEvent(item, "toggle", () => {
      if (!item.open || loaded) return;
      loaded = true;
      const evidence = available.get(citation.digest);
      void (async () => {
        const material = evidence?.snapshot ?? await snapshots.readMaterial(citation.digest);
        if (!active) return;
        const binary = (digest: string) => evidence?.images.get(digest) ?? snapshots.readImage(digest);
        if (material.document) {
          const location = item.createEl("p", { text: material.document + " · " + (material.location ?? "") });
          const original = button(location, "Open original location");
          life.registerDomEvent(original, "click", () => {
            void navigation.openOriginal(material).catch(notifyFailure);
          });
          body.before(location);
        }
        await showMaterial(body, material, binary);
        if (active && material.version) {
          const history = button(body, "View cited node version");
          life.registerDomEvent(history, "click", () => {
            const version = material.version;
            if (version) void navigation.openVersion(material.label, version).catch(notifyFailure);
          });
        }
      })().catch((error: unknown) => {
        loaded = false;
        body.setText(messageOf(error));
      });
    });
  }
}

async function showMaterial(parent: HTMLElement, material: MaterialSnapshot,
  binary: (digest: string) => ArrayBuffer | Promise<ArrayBuffer>): Promise<void> {
  parent.empty();
  parent.createEl("div", { cls: "pdf-agent-knowledge-verbatim", text: material.markdown });
  for (const [label, text] of [["Original context", material.context], ["References", material.references],
    ["Context manifest", material.manifest], ["Location metadata", material.metadata]]) {
    if (!text) continue;
    const details = parent.createEl("details");
    details.createEl("summary", { text: label });
    details.createEl("div", { cls: "pdf-agent-knowledge-verbatim", text });
  }
  for (const { name, digest } of material.images) {
    const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
    if (!/^(png|jpe?g|gif|webp)$/.test(extension)) continue;
    const mime = extension === "jpg" ? "jpeg" : extension;
    parent.createEl("img", { attr: { alt: name, src: "data:image/" + mime + ";base64," + arrayBufferToBase64(await binary(digest)) } });
  }
}

function renderMarkdown(app: App, parent: HTMLElement, markdown: string, path: string, life: Component): void {
  const element = parent.createDiv("markdown-rendered");
  void MarkdownRenderer.render(app, normalizeConclusionMath(markdown), element, path, life).catch(() => {
    element.addClass("pdf-agent-knowledge-verbatim");
    element.setText(markdown);
  });
}

function uniqueCitations(findings: NodeVersion["findings"]): Citation[] {
  return [...new Map(findings.flatMap(({ citations }) => citations.map((citation) => [citation.digest, citation] as const))).values()];
}

class KnowledgeFilePicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly files: TFile[], prompt: string, private readonly choose: (file: TFile) => void) {
    super(app);
    this.setPlaceholder(prompt);
    this.emptyStateText = "No matching notes";
  }
  getItems(): TFile[] { return this.files; }
  getItemText(file: TFile): string { return file.path; }
  onChooseItem(file: TFile): void { this.choose(file); }
}

function button(parent: HTMLElement, text: string): HTMLButtonElement {
  return parent.createEl("button", { text, attr: { type: "button" } });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function notifyFailure(error: unknown): void {
  new Notice("ReadCopilot: " + messageOf(error));
}
