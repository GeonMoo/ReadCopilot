import { describe, expect, it, vi } from "vitest";
import { ProviderClient } from "../../src/analysis/provider/provider-client";
import { createProviderConfig } from "../../src/analysis/provider/provider-config";
import { DEFAULT_SETTINGS, normalizeSettings, selectProvider } from "../../src/settings/plugin-settings";

describe("provider client lifecycle", () => {
  it.each(["minimax-token-plan", "deepseek"] as const)("uses both compatible request formats for %s", async (provider) => {
    const settings = selectProvider(DEFAULT_SETTINGS, provider);
    const request = { ...minimalRequest(), model: settings.provider.model };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      content: [{ type: "thinking", thinking: "internal" }, { type: "text", text: "anthropic explanation" }]
    })).mockResolvedValueOnce(Response.json({
      choices: [{ message: { reasoning_content: "internal", content: "chat explanation" } }]
    }));
    const signal = new AbortController().signal;
    const apiKey = "mock-key";
    const anthropic = new ProviderClient({ config: createProviderConfig(settings), apiKey, fetchImpl });
    await expect(anthropic.analyze(request, signal)).resolves.toMatchObject({ markdown: "anthropic explanation" });
    const [messagesUrl, messagesRequest] = fetchImpl.mock.calls[0];
    expect(messagesUrl).toMatch(/\/anthropic\/v1\/messages$/);
    expect(messagesRequest?.headers).toMatchObject({ "x-api-key": apiKey, "anthropic-version": "2023-06-01" });
    const messagesBody = JSON.parse(String(messagesRequest?.body));
    expect(messagesBody).toMatchObject({
      model: request.model, max_tokens: 4096, system: expect.stringContaining("Reply in Chinese"), messages: [{ role: "user", content: expect.any(String) }]
    });
    expect(JSON.parse(messagesBody.messages[0].content)).not.toHaveProperty("captureDescription");

    const openAiSettings = normalizeSettings({ ...settings, provider: { ...settings.provider, apiFormat: "openai" } });
    const chat = new ProviderClient({ config: createProviderConfig(openAiSettings), apiKey, fetchImpl });
    await expect(chat.analyze(request, signal)).resolves.toMatchObject({ markdown: "chat explanation" });
    const [chatUrl, chatRequest] = fetchImpl.mock.calls[1];
    expect(chatUrl).toBe(provider === "deepseek"
      ? "https://api.deepseek.com/chat/completions"
      : "https://api.minimax.cn/v1/chat/completions");
    expect(chatRequest?.headers).toMatchObject({ authorization: `Bearer ${apiKey}` });
    const chatBody = JSON.parse(String(chatRequest?.body));
    expect(chatBody).toMatchObject({ model: request.model, messages: [{ role: "system", content: expect.stringContaining("Reply in Chinese") }, { role: "user", content: expect.any(String) }] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    if (provider === "minimax-token-plan") {
      expect(chatBody.reasoning_split).toBe(true);
    }
  });

  it.each(["anthropic", "openai"] as const)("passes screenshot evidence as text to the explanation with %s", async (apiFormat) => {
    const settings = selectProvider(DEFAULT_SETTINGS, "deepseek");
    const config = createProviderConfig({ ...settings, provider: { ...settings.provider, apiFormat } });
    const answer = (content: string) => Response.json(apiFormat === "anthropic"
      ? { content: [{ type: "text", text: content }] }
      : { choices: [{ message: { content } }] });
    const captureDescription = "HybridLink maps the last-layer state back into the input embedding space.";
    const explanation = "HybridLink 让模型把本步的隐藏状态作为下一步输入，在潜空间里继续推理。";
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(answer(captureDescription))
      .mockResolvedValueOnce(answer(explanation))
      .mockResolvedValueOnce(answer(" 583704\n"))
      .mockResolvedValueOnce(answer("583703"));
    const client = new ProviderClient({ config, apiKey: "mock-key", fetchImpl });
    const signal = new AbortController().signal;
    const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
    const base64 = Buffer.from(bytes).toString("base64");
    const request = { ...minimalRequest(), model: config.model, capturePng: bytes.buffer };
    const image = apiFormat === "anthropic"
      ? { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } }
      : { type: "image_url", image_url: { url: `data:image/png;base64,${base64}` } };
    const body = (call: number) => JSON.parse(String(fetchImpl.mock.calls[call][1]?.body));
    const contents = (call: number) => body(call).messages.at(-1).content;

    await expect(client.analyze(request, signal)).resolves.toMatchObject({ markdown: explanation });
    expect(contents(0)).toEqual([{ type: "text", text: expect.stringContaining("concise evidence") }, image]);
    expect(JSON.parse(contents(1))).toEqual({
      analysisRunId: request.analysisRunId,
      currentAnnotation: request.payload.currentAnnotation,
      samePdfAnnotations: request.payload.samePdfAnnotations,
      profileNote: request.payload.profileNote,
      captureDescription
    });
    const system = apiFormat === "anthropic" ? body(1).system : body(1).messages[0].content;
    expect(system).toContain("Reply in Chinese");
    expect(system).toContain("Use $...$ for inline LaTeX and place block LaTeX between $$ delimiters on their own lines.");
    expect(system).toContain("Omit standalone image descriptions");
    await expect(client.verifyVision(base64, "583704", signal)).resolves.toBe(true);
    expect(contents(2)).toEqual([{ type: "text", text: "Return only the digits visible in the image." }, image]);
    expect(String(fetchImpl.mock.calls[2][1]?.body)).not.toContain("583704");
    await expect(client.verifyVision(base64, "583704", signal)).resolves.toBe(false);
  });

  it("calls the default fetch with its browser global receiver", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async function (this: typeof globalThis) {
      if (this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      return Response.json({ markdown: "analysis ok" });
    });
    try {
      const client = new ProviderClient({
        config: createProviderConfig({
          ...DEFAULT_SETTINGS,
          provider: {
            ...DEFAULT_SETTINGS.provider,
            endpoint: "https://provider.invalid/v1/chat/completions",
            maxRetries: 0
          }
        }),
        apiKey: null
      });

      await expect(client.analyze(minimalRequest(), new AbortController().signal)).resolves.toMatchObject({ markdown: "analysis ok" });
    } finally {
      fetch.mockRestore();
    }
  });

  it("retries retryable provider failures without exposing the API key in errors", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response("busy", { status: 500 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "analysis ok" } }] }));
    const client = new ProviderClient({
      config: createProviderConfig({
        ...DEFAULT_SETTINGS,
        provider: {
          ...DEFAULT_SETTINGS.provider,
          endpoint: "https://provider.invalid/v1/chat/completions",
          model: "analysis-model",
          backoffMs: 0,
          maxRetries: 1
        }
      }),
      apiKey: "sk-SECRET-123456789",
      fetchImpl
    });

    const result = await client.analyze(minimalRequest(), new AbortController().signal);
    expect(result.markdown).toBe("analysis ok");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][1].headers.authorization).toBe("Bearer sk-SECRET-123456789");
  });

  it("aborts a timed-out provider call through AbortController", async () => {
    const fetchImpl = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }));
    const client = new ProviderClient({
      config: createProviderConfig({
        ...DEFAULT_SETTINGS,
        provider: {
          ...DEFAULT_SETTINGS.provider,
          endpoint: "https://provider.invalid/v1/chat/completions",
          timeoutMs: 1,
          maxRetries: 0
        }
      }),
      apiKey: null,
      fetchImpl
    });

    await expect(client.analyze(minimalRequest(), new AbortController().signal)).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("redacts fetch-layer errors that echo secrets or prompt bodies", async () => {
    const request = minimalRequest();
    const fetchImpl = vi.fn(() => Promise.reject(new Error(`failed sk-SECRET-123456789 ${request.payload.currentAnnotation.rawMarkdown}`)));
    const client = new ProviderClient({
      config: createProviderConfig({
        ...DEFAULT_SETTINGS,
        provider: {
          ...DEFAULT_SETTINGS.provider,
          endpoint: "https://provider.invalid/v1/chat/completions",
          maxRetries: 0
        }
      }),
      apiKey: "sk-SECRET-123456789",
      fetchImpl
    });

    await expect(client.analyze(request, new AbortController().signal)).rejects.toThrow("failed [REDACTED] [REDACTED]");
  });
});

function minimalRequest() {
  return {
    analysisRunId: "run-test",
    model: "analysis-model",
    payload: {
      currentAnnotation: {
        annotationId: "ann-current",
        rawMarkdown: "# Annotation\n\ncurrent",
        metadata: {
          annotationId: "ann-current",
          source: {
            pdfPath: "paper.pdf",
            pdfHash: "pdf-hash",
            page: 1,
            rects: [{ left: 0, top: 0, width: 0.1, height: 0.1 }],
            selectedText: "current",
            type: "text" as const
          },
          annotationCreatedAt: "2026-08-11T14:00:00.000Z",
          artifact: {
            rawMarkdown: "annotation.md",
            metadata: "metadata.json",
            capture: "capture.png"
          },
          status: "PERSISTED" as const,
          transformChain: {
            viewportToCanonical: [],
            canonicalToViewport: []
          }
        },
        relevance: 1,
        reason: "current"
      },
      samePdfAnnotations: [],
      profileNote: {
        path: "Agent Profile.md",
        markdown: ""
      }
    }
  };
}
