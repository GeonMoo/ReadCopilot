interface StreamEvent {
  readonly type?: string;
  readonly error?: unknown;
  readonly choices?: readonly { delta?: { content?: unknown }; finish_reason?: string | null }[];
  readonly delta?: { type?: string; text?: unknown };
  readonly content_block?: { type?: string; text?: unknown };
}

export async function readProviderStream(body: ReadableStream<Uint8Array>, onDelta: (delta: string) => void): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let answer = "";
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
      let ending: RegExpExecArray | null;
      while ((ending = /\r\n|\n|\r(?!$)/.exec(buffer))) {
        const line = buffer.slice(0, ending.index);
        buffer = buffer.slice(ending.index + ending[0].length);
        if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
        if (line || !data.length) continue;
        const payload = data.join("\n");
        data = [];
        if (payload === "[DONE]") return completeAnswer(answer);
        const event: StreamEvent | null = JSON.parse(payload);
        if (event?.error || event?.type === "error") throw new Error("Provider reported an error while streaming.");
        if (event?.type === "message_stop") return completeAnswer(answer);
        const choice = event?.choices?.[0];
        const delta = choice?.delta?.content ?? (event?.delta?.type === "text_delta"
          ? event.delta.text : event?.content_block?.type === "text" ? event.content_block.text : undefined);
        if (typeof delta === "string" && delta) {
          answer += delta;
          onDelta(delta);
        }
        completed ||= Boolean(choice?.finish_reason);
      }
      if (done) break;
    }
    if (!completed) throw new Error("The answer stream ended before completion.");
    return completeAnswer(answer);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function completeAnswer(answer: string): string {
  if (!answer.trim()) throw new Error("provider response did not include markdown content");
  return answer;
}

// Desktop uses Node HTTP so streaming works with providers that disallow browser CORS requests.
export async function requestDesktopStream(endpoint: string, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<Response> {
  const url = new URL(endpoint);
  const { request } = (url.protocol === "http:" ? require("http") : require("https")) as typeof import("http");
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      method: "POST",
      headers: { ...headers, "accept-encoding": "identity", "content-length": Buffer.byteLength(body) },
      signal
    }, (incoming) => {
      const status = incoming.statusCode ?? 502;
      const responseHeaders = { "content-type": incoming.headers["content-type"] ?? "" };
      if (status === 204 || status === 205 || status === 304) {
        incoming.resume();
        resolve(new Response(null, { status, headers: responseHeaders }));
        return;
      }
      const chunks: AsyncIterableIterator<Uint8Array> = incoming[Symbol.asyncIterator]();
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const { done, value } = await chunks.next();
          if (done) controller.close();
          else controller.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
        },
        cancel() { incoming.destroy(); }
      });
      resolve(new Response(stream, { status, headers: responseHeaders }));
    });
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}
