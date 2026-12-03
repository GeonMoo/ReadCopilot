import type { App } from "obsidian";
import { EditorState } from "@codemirror/state";
import { TFile, editorLivePreviewField } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { createPdfHash } from "../../src/domain/annotation";
import { researchKnowledge } from "../../src/knowledge/knowledge-agent";
import { applyChanges, createNode, findingBody, knowledgeMarkdown, knowledgeNodeTitle, nodeVersionId, proposedChanges, stampNode, type Finding, type NodeVersion } from "../../src/knowledge/knowledge-node";
import { KnowledgeVault, type Candidate } from "../../src/knowledge/knowledge-vault";
import { MaterialSnapshots } from "../../src/knowledge/material-snapshots";
import { AnnotationStore } from "../../src/storage/annotation-store";
import { analysisArtifactDirectory } from "../../src/storage/vault-paths";
import { knowledgeNodePreview } from "../../src/views/knowledge-node-preview";
import { InMemoryVaultFileSystem } from "../helpers/in-memory-vault";

describe("knowledge maps", () => {
  it("discovers unlinked evidence through follow-up searches and snapshots the exact cited source bundle on acceptance", async () => {
    const fs = new InMemoryVaultFileSystem();
    const app = {
      vault: { getMarkdownFiles: () => [], getAbstractFileByPath: () => null },
      workspace: { iterateAllLeaves() {} },
      metadataCache: { resolvedLinks: {} }
    } as unknown as App;
    const vault = new KnowledgeVault(app, fs, "PDF Notes");
    const annotations = new AnnotationStore(fs, "PDF Notes");
    const capture = async (pdfPath: string, annotationMarkdown: string) => annotations.commitRawAnnotation({
      annotationCreatedAt: "2026-12-02T10:00:00.000Z",
      annotationMarkdown, capturePng: new Uint8Array([1, 2, 3]),
      source: {
        type: "text", pdfPath, pdfHash: await createPdfHash(pdfPath), page: 2, selectedText: annotationMarkdown,
        rects: [{ left: 0, top: 0, width: 0.2, height: 0.2 }]
      }
    });
    const first = await capture("Study A.pdf", "Photosynthesis changes under heat.");
    const second = await capture("Study B.pdf", "Stomatal closure limits carbon uptake.");
    const analysis = analysisArtifactDirectory("PDF Notes", second.source.pdfHash, second.annotationId);
    await fs.mkdir(analysis);
    await fs.writeText(analysis + "/analysis.md", "Prior interpretation of stomatal closure");
    await fs.writeText(analysis + "/references.md", "Earlier references");
    await fs.writeText(analysis + "/context-manifest.json", '{"selected":[]}');
    await fs.writeBinary(analysis + "/analysis.png", new Uint8Array([4, 5]));
    const question = "What changes photosynthesis?";
    const snapshotStore = new MaterialSnapshots(fs, "snapshots");
    const signal = new AbortController().signal;
    const catalog = await vault.catalog([], undefined, signal);
    const beforeResearch = fs.snapshot();
    const complete = vi.fn(async (_system: string, prompt: string) => {
      const { evidence } = JSON.parse(prompt) as { evidence: { id: string; kind: string; document: string }[] };
      if (evidence.length === 1) return JSON.stringify({ search: ["stomatal closure"] });
      const raw = evidence.filter(({ kind }) => kind === "annotation").map(({ id }) => id);
      const conclusion = evidence.find(({ kind }) => kind === "conclusion")!.id;
      expect(raw).toHaveLength(2);
      return JSON.stringify({ findings: [{ kind: "association", text: "Heat and stomatal closure may both limit carbon uptake.",
        sources: [...raw, conclusion] }] });
    });
    const draft = await researchKnowledge({ question, focus: "", catalog, source: vault, chat: [], complete }, signal);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(fs.snapshot()).toEqual(beforeResearch);
    const [finding] = draft.findings;
    expect(finding.citations.map(({ key }) => key)).toContain("annotation:" + first.annotationId);
    expect(findingBody(finding)).toContain("历史解读");
    expect(findingBody(finding)).toContain("[[PDF Notes/");
    for (const citation of finding.citations) {
      await expect(snapshotStore.saveMaterial(draft.evidence.get(citation.digest)!)).resolves.toEqual(citation);
    }
    const version = makeNode(question, [finding]);
    const digest = await snapshotStore.saveNode(version);
    const official = stampNode(version.markdown, digest);
    await fs.writeText(analysis + "/analysis.md", "New interpretation");
    await fs.remove(analysis + "/analysis.png");
    const saved = await snapshotStore.readNode(nodeVersionId(official)!);
    const cite = saved.findings[0].citations.find(({ kind }) => kind === "conclusion")!;
    const material = await snapshotStore.readMaterial(cite.digest);
    expect(material).toMatchObject({
      markdown: "Prior interpretation of stomatal closure", references: "Earlier references",
      manifest: '{"selected":[]}', document: "Study B.pdf", page: 2
    });
    expect([...new Uint8Array(await snapshotStore.readImage(material.images.find(({ name }) => name === "analysis.png")!.digest))]).toEqual([4, 5]);
    await expect(snapshotStore.saveNode({ ...version, previous: digest })).resolves.not.toBe(digest);
  });

  it("preserves manually edited text by default and guards against later conflicting writes", async () => {
    const cite = { key: "note:Test.md", kind: "note" as const, path: "Test.md", label: "Test", digest: "a".repeat(64) };
    const baseline = [{ id: "f1", kind: "finding", text: "Prior claim.", citations: [cite] },
      { id: "f2", kind: "finding", text: "Second claim.", citations: [cite] }] satisfies Finding[];
    const version = makeNode("Question", baseline);
    const markdown = stampNode(version.markdown, "f".repeat(64)).replace("Prior claim.", "Reader edit.") + "\nReader notes.\n";
    const updated = baseline.map((row) => ({ ...row, text: row.text + " Updated." }));
    const reasons = new Map(updated.map(({ id }) => [id, "New evidence"]));
    expect(proposedChanges(markdown, version, baseline, reasons)).toEqual([]);
    const changes = proposedChanges(markdown, version, updated, reasons);
    expect(changes.map(({ conflict }) => conflict)).toEqual([true, false]);
    const accepted = applyChanges(markdown, version, changes.filter(({ conflict }) => !conflict));
    expect(accepted.markdown).toContain("Reader edit.");
    expect(accepted.markdown).toContain("Second claim. Updated.");
    expect(accepted.markdown).toContain("Reader notes.");
    expect(applyChanges(markdown, version, changes).markdown).not.toContain("Reader edit.");
    const next = { ...version, ...accepted };
    expect(proposedChanges(accepted.markdown, next, updated, reasons)[0].conflict).toBe(true);

    const file = new TFile();
    Object.assign(file, { path: version.path });
    let disk = markdown + "Late editor change";
    const app = {
      workspace: { iterateAllLeaves() {} },
      vault: {
        getAbstractFileByPath: () => file,
        process: async (_file: TFile, update: (current: string) => string) => { disk = update(disk); return disk; }
      }
    } as unknown as App;
    const source = new KnowledgeVault(app, new InMemoryVaultFileSystem(), "PDF Notes");
    await expect(source.publish(file.path, accepted.markdown, { file, expected: markdown })).rejects.toThrow("changed during review");
    expect(disk).toContain("Late editor change");
    disk = markdown;
    await source.publish(file.path, accepted.markdown, { file, expected: markdown });
    expect(disk).toEqual(accepted.markdown);
  });

  it("keeps Markdown blocks and trusted citations intact when saving a named node", () => {
    const title = knowledgeNodeTitle("../混合推理: 状态机?.md");
    const diagram = '```mermaid\nflowchart TD\nA["输入"] --> B["</latent>"]\n```';
    const text = "### 推理步骤\n\n1. **进入潜在模式**\n2. 计算 $h_t$\n\n" + diagram;
    const cite = { key: "note:Test.md", kind: "note" as const, path: "Test.md", label: "Test", digest: "a".repeat(64) };
    const finding = { id: "f1", kind: "finding", text, citations: [cite] } satisfies Finding;
    const version = makeNode("How does it work?", [finding]);
    expect(title).toBe("混合推理 状态机");
    expect(createNode(version.id, title, [finding])).toContain("# " + title + "\n");
    expect(findingBody(finding)).toBe(text + "\n\n*来源* · [[Test|Test]]");
    expect(knowledgeMarkdown("```mermaid\nflowchart TD\nA --> B")).toBe("```mermaid\nflowchart TD\nA --> B\n```");
    expect(knowledgeMarkdown("![image](https://example.com) <img>\n<!-- readcopilot:findings -->"))
      .toBe("!\\[image](https://example.com) &lt;img>\n&lt;!-- readcopilot:findings -->");

    const olderBodies = [text + "\n\n[[Test|Test]]",
      text.replace(/\n+/g, " ").replace(/</g, "&lt;").replace(/\[/g, "\\[") + " [[Test|Test]]"];
    for (const body of olderBodies) {
      const legacy = version.markdown.replace(findingBody(finding), body);
      const previous = { ...version, markdown: legacy };
      const changes = proposedChanges(legacy, previous, [{ ...finding, text: "Updated." }], new Map());
      expect(changes[0].conflict).toBe(false);
      expect(applyChanges(legacy, previous, changes).markdown).toContain("Updated.\n\n*来源* · [[Test|Test]]");
    }
    expect(findingBody({ ...finding, citations: [{ ...cite, kind: "conclusion", path: "PDF Notes/analysis.md",
      label: "Hybrid Reasoning Agents_2026_Zou et al.pdf · p. 4 · 历史解读" }] }))
      .toContain("\n\n*来源* · [[PDF Notes/analysis|Hybrid Reasoning Agents · p. 4]]（历史解读）");
  });

  it("folds only knowledge node markers in Live Preview and reveals them at the cursor", () => {
    const doc = createNode("d61ab5dd-39cd-4847-bd80-1c0de503981c", "Question", [
      { id: "f1", kind: "finding", text: "Body text", citations: [] }
    ]) + "\n```md\n<!-- readcopilot:begin f2 -->\n```\n<!-- ordinary comment -->";
    const state = EditorState.create({ doc, extensions: [editorLivePreviewField, knowledgeNodePreview] });
    const hidden = state.field(knowledgeNodePreview);
    expect(hidden.size).toBe(4);
    expect(state.doc.sliceString(hidden.iter().from, hidden.iter().to)).toBe(`<!-- readcopilot:node ${"0".repeat(64)} -->\n`);
    const selected = state.update({ selection: { anchor: doc.indexOf("<!-- readcopilot:begin f1") } }).state;
    expect(selected.field(knowledgeNodePreview).size).toBe(3);
    const sourceMode = EditorState.create({ doc, extensions: [editorLivePreviewField.init(() => false), knowledgeNodePreview] });
    expect(sourceMode.field(knowledgeNodePreview).size).toBe(0);
    const regularNote = state.update({ changes: { from: 0, to: doc.indexOf("<!-- readcopilot:node") } }).state;
    expect(regularNote.field(knowledgeNodePreview).size).toBe(0);
  });

  it("keeps a refinement in the same draft and rejects unsupported associations", async () => {
    const candidate: Candidate = { key: "note:Methods.md", kind: "note", path: "Methods.md", label: "Methods", searchText: "Methods", explicit: true };
    const input = {
      question: "What are the methods?", focus: "", catalog: [candidate], chat: [],
      source: {
        linkedPaths: () => new Set<string>(),
        originalContext: async () => undefined,
        load: async () => ({ snapshot: { ...candidate, markdown: "Methods", images: [] }, images: new Map<string, ArrayBuffer>() })
      }
    };
    const signal = new AbortController().signal;
    const first = await researchKnowledge({ ...input, complete: async () => JSON.stringify({
      title: "Research methods",
      findings: [{ kind: "finding", text: "Earlier draft.", sources: ["s1"] }]
    }) }, signal);
    expect(first.suggestedTitle).toBe("Research methods");
    const id = first.findings[0].id;
    const second = await researchKnowledge({ ...input, chat: ["Rephrase"], priorDraft: first,
      complete: async (_system, prompt) => {
        expect(prompt).toContain(id);
        expect(prompt).toContain("Rephrase");
        return JSON.stringify({ findings: [{ id, kind: "finding", text: "Revised.", sources: ["s1"] }] });
      }
    }, signal);
    expect(second.findings.map(({ id, text }) => [id, text])).toEqual([[id, "Revised."]]);
    await expect(researchKnowledge({ ...input, complete: async () => JSON.stringify({
      findings: [{ kind: "association", text: "Unfounded pairing.", sources: ["s1"] }]
    }) }, signal)).rejects.toThrow("without the required evidence");
    const snapshotStore = new MaterialSnapshots(new InMemoryVaultFileSystem(), "snapshots");
    await expect(snapshotStore.readMaterial("../notes")).rejects.toThrow("Invalid knowledge snapshot ID");
  });
});

function makeNode(question: string, findings: readonly Finding[]): NodeVersion {
  const id = "6cd268a5-3f89-42c3-9d0b-483175dbc213";
  return { id, question, findings, createdAt: "2026-12-02T12:00:00.000Z",
    path: "Knowledge Maps/Question.md", markdown: createNode(id, question, findings) };
}
