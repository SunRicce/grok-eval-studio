/**
 * Lightweight, zero-dependency xAI Grok API client with SSE streaming,
 * reasoning-delta support, abort handling, and latency/token telemetry.
 */

export const DEFAULT_BASE_URL = "https://api.x.ai/v1";

export const GROK_MODELS = [
  { id: "grok-4", label: "grok-4", note: "Flagship reasoning & coding" },
  { id: "grok-3", label: "grok-3", note: "General purpose" },
  { id: "grok-3-mini", label: "grok-3-mini", note: "Fast & cost-efficient" },
  { id: "grok-3-fast", label: "grok-3-fast", note: "Low-latency streaming" }
];

/**
 * Rough token estimator (~4 chars per token for English/code, ~1.8 for CJK)
 * used only when the API stream does not return exact usage counters.
 */
export function estimateTokens(text) {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk++;
  }
  const nonCjk = text.length - cjk;
  return Math.max(1, Math.round(nonCjk / 4 + cjk / 1.8));
}

/**
 * Streams a chat completion from an OpenAI-compatible xAI endpoint.
 *
 * @param {object} opts
 * @param {string} opts.apiKey
 * @param {string} [opts.baseUrl]
 * @param {string} opts.model
 * @param {Array<{role: string, content: string}>} opts.messages
 * @param {number} [opts.temperature]
 * @param {number} [opts.maxTokens]
 * @param {AbortSignal} [opts.signal]
 * @param {(event: {contentDelta: string, reasoningDelta: string, fullText: string, reasoningText: string, metrics: object}) => void} [opts.onDelta]
 */
export async function streamChatCompletion({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  model,
  messages,
  temperature = 0.2,
  maxTokens = 1024,
  signal,
  onDelta
}) {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const startMs = performance.now();
  let firstTokenMs = null;
  let fullText = "";
  let reasoningText = "";
  let serverUsage = null;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: true,
      stream_options: { include_usage: true }
    }),
    signal
  });

  if (!res.ok) {
    let detail = "";
    try {
      const errBody = await res.json();
      detail = errBody?.error?.message || JSON.stringify(errBody);
    } catch {
      detail = await res.text();
    }
    throw new Error(`HTTP ${res.status} (${model}): ${detail || res.statusText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const computeMetrics = () => {
    const now = performance.now();
    const totalMs = Math.max(1, now - startMs);
    const ttftMs = firstTokenMs ? Math.round(firstTokenMs - startMs) : null;
    const outputTokens =
      serverUsage?.completion_tokens ?? estimateTokens(fullText + reasoningText);
    const promptTokens =
      serverUsage?.prompt_tokens ??
      estimateTokens(messages.map((m) => m.content).join("\n"));
    const genSec = Math.max(
      0.001,
      (now - (firstTokenMs ?? startMs)) / 1000
    );
    return {
      ttftMs,
      totalMs: Math.round(totalMs),
      promptTokens,
      outputTokens,
      tokensPerSec: Number((outputTokens / genSec).toFixed(1)),
      exactUsage: Boolean(serverUsage)
    };
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;

      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch {
        continue;
      }

      if (parsed.usage) {
        serverUsage = parsed.usage;
      }

      const delta = parsed.choices?.[0]?.delta;
      if (!delta) continue;

      const contentDelta = delta.content || "";
      const reasoningDelta = delta.reasoning_content || "";
      if (contentDelta || reasoningDelta) {
        if (firstTokenMs === null) firstTokenMs = performance.now();
        fullText += contentDelta;
        reasoningText += reasoningDelta;
        onDelta?.({
          contentDelta,
          reasoningDelta,
          fullText,
          reasoningText,
          metrics: computeMetrics()
        });
      }
    }
  }

  return {
    model,
    text: fullText,
    reasoning: reasoningText,
    metrics: computeMetrics()
  };
}

/**
 * Deterministic simulated stream for offline UI & evaluator inspection
 * when no API key is entered. Clearly marked as simulated in UI.
 */
export async function simulateStream({
  model,
  sampleText,
  ttftDelayMs = 180,
  chunkDelayMs = 28,
  signal,
  onDelta
}) {
  const startMs = performance.now();
  await sleepWithAbort(ttftDelayMs, signal);
  const firstTokenMs = performance.now();

  const words = sampleText.match(/\S+\s*/g) || [sampleText];
  let fullText = "";

  for (let i = 0; i < words.length; i += 3) {
    const chunk = words.slice(i, i + 3).join("");
    await sleepWithAbort(chunkDelayMs, signal);
    fullText += chunk;
    const now = performance.now();
    const outputTokens = estimateTokens(fullText);
    const genSec = Math.max(0.001, (now - firstTokenMs) / 1000);
    onDelta?.({
      contentDelta: chunk,
      reasoningDelta: "",
      fullText,
      reasoningText: "",
      metrics: {
        ttftMs: Math.round(firstTokenMs - startMs),
        totalMs: Math.round(now - startMs),
        promptTokens: 64,
        outputTokens,
        tokensPerSec: Number((outputTokens / genSec).toFixed(1)),
        exactUsage: false,
        simulated: true
      }
    });
  }

  const endMs = performance.now();
  const outputTokens = estimateTokens(fullText);
  return {
    model,
    text: fullText,
    reasoning: "",
    metrics: {
      ttftMs: Math.round(firstTokenMs - startMs),
      totalMs: Math.round(endMs - startMs),
      promptTokens: 64,
      outputTokens,
      tokensPerSec: Number(
        (outputTokens / Math.max(0.001, (endMs - firstTokenMs) / 1000)).toFixed(1)
      ),
      exactUsage: false,
      simulated: true
    }
  };
}

function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
