import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { outputFiles } = await build({
  absWorkingDir: root,
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  plugins: [{
    name: "local-obsidian",
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "local" }));
      builder.onLoad({ filter: /.*/, namespace: "local" }, () => ({
        resolveDir: root,
        contents: `export { arrayBufferToBase64 } from "./tests/fixtures/obsidian-runtime-shim.ts";
          export function requestUrl() { throw new Error("Obsidian transport is disabled in this exercise"); }`
      }));
    }
  }],
  stdin: {
    resolveDir: root,
    sourcefile: "export-golden.ts",
    contents: `
      import { strict as assert } from "node:assert";
      import { AgentOrchestrator } from "./src/analysis/agent-orchestrator";
      import { ContextSelector } from "./src/analysis/context-selector";
      import { ProviderClient } from "./src/analysis/provider/provider-client";
      import { createProviderConfig } from "./src/analysis/provider/provider-config";
      import { createPdfHash } from "./src/domain/annotation";
      import { AnalysisQueue } from "./src/queue/analysis-queue";
      import { DEFAULT_SETTINGS } from "./src/settings/plugin-settings";
      import { AnnotationStore } from "./src/storage/annotation-store";
      import { analysisArtifactDirectory, joinVaultPath } from "./src/storage/vault-paths";
      import { InMemoryVaultFileSystem } from "./tests/helpers/in-memory-vault";

      const timestamp = (minute) => "2026-01-02T12:" + minute + ":00.000Z";
      const pdfHash = await createPdfHash("sample PDF");
      const otherHash = await createPdfHash("another PDF");
      const settings = {
        ...DEFAULT_SETTINGS,
        provider: { ...DEFAULT_SETTINGS.provider, providerId: "custom", apiFormat: "openai",
          endpoint: "https://local-fixture.invalid", model: "local-fixture", maxRetries: 0 }
      };
      const { annotationsRoot: root, profileNotePath } = settings;
      const fs = new InMemoryVaultFileSystem();
      const store = new AnnotationStore(fs, root);
      const queue = new AnalysisQueue(fs, root);
      const selector = new ContextSelector(fs, root);
      const profile = { path: profileNotePath, markdown: "用中文解释，并引用页码。" };
      await fs.writeText(profile.path, profile.markdown);

      async function storeText(hash, page, selectedText, minute) {
        const record = await store.commitRawAnnotation({
          annotationCreatedAt: timestamp(minute),
          annotationMarkdown: "> " + selectedText + "\\n",
          capturePng: Uint8Array.of(137, 80, 78, 71),
          source: { pdfHash: hash, pdfPath: hash === pdfHash ? "sample.pdf" : "other.pdf",
            page, selectedText, type: "text",
            rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.1 }] }
        });
        return {
          annotationId: record.annotationId,
          rawMarkdown: await fs.readText(record.artifact.rawMarkdown),
          metadata: JSON.parse(await fs.readText(record.artifact.metadata))
        };
      }
      const current = await storeText(pdfHash, 3, "租金合同按年调整。", "01");
      const same = await storeText(pdfHash, 3, "调整幅度上限为 5%。", "02");
      const later = await storeText(pdfHash, 5, "续签适用不同条款。", "03");
      const other = await storeText(otherHash, 3, "另一份 PDF 的独立条款。", "04");
      const samples = [current, same, later, other];
      const directory = analysisArtifactDirectory(root, pdfHash, current.annotationId);
      const markdownPath = joinVaultPath(directory, "analysis.md");
      const manifestPath = joinVaultPath(directory, "context-manifest.json");
      let requestBody;
      let responseMarkdown;
      const provider = new ProviderClient({
        apiKey: null,
        config: createProviderConfig(settings),
        fetchImpl: async (_url, init) => {
          requestBody = JSON.parse(init.body);
          return Response.json({ choices: [{ message: { content: responseMarkdown } }] });
        }
      });
      function wire() {
        return { system: requestBody.messages[0].content, user: JSON.parse(requestBody.messages[1].content) };
      }
      async function run(minute, gamma, markdown) {
        const previousMarkdown = await fs.exists(markdownPath) ? await fs.readText(markdownPath) : null;
        responseMarkdown = markdown;
        await queue.enqueue(current.metadata, timestamp(minute));
        const orchestrator = new AgentOrchestrator({
          fs, settings: { ...settings, defaultGamma: gamma }, provider, ownerId: "local-fixture",
          secrets: { getProviderApiKey: async () => null }, now: () => timestamp(minute)
        });
        const [outcome] = await orchestrator.processQueued(undefined, current.annotationId);
        assert.equal(outcome.status, "completed", outcome.error);
        const savedMarkdown = await fs.readText(markdownPath);
        assert.equal(savedMarkdown, markdown);
        return {
          input: { gamma, maxSamePdf: null, previousMarkdown },
          expected: { ...wire(), manifest: JSON.parse(await fs.readText(manifestPath)), savedMarkdown }
        };
      }
      const first = await run("10", settings.defaultGamma, "## 解读\\n\\n租金按年调整，年涨幅上限 5%。");
      const rerun = await run("11", 0, "## 结论\\n\\n续签条款需单独核对。");
      const cappedInput = { gamma: 0.8, maxSamePdf: 1, previousMarkdown: rerun.expected.savedMarkdown };
      const capped = await selector.select({
        annotationId: current.annotationId, pdfHash, profileNotePath,
        gamma: cappedInput.gamma, maxSamePdfAnnotations: cappedInput.maxSamePdf
      });
      await provider.analyze({
        analysisRunId: "budget-fixture", model: settings.provider.model, payload: capped.payload
      }, new AbortController().signal);
      export default {
        samples, profile, cases: [
          { name: "首次分析", ...first },
          { name: "重新分析，gamma = 0", ...rerun },
          { name: "只收一条同 PDF 批注", input: cappedInput, expected: { ...wire(), manifest: capped.manifest } }
        ]
      };
    `
  }
});

const { default: trace } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
trace.provenance = {
  mode: "original TypeScript runtime with mocked fetch and in-memory vault",
  sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  command: "node interactive-learner/temp/export-golden.mjs",
  limitations: ["Text annotations and OpenAI-format request only", "Fixed mock responses", "Budget case calls selector directly and skips the writer"]
};
await writeFile(new URL("./golden.json", import.meta.url), JSON.stringify(trace, null, 2) + "\n");
console.log("Exported 3 cases from the TypeScript runtime.");
