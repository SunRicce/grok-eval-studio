/**
 * Generates copy-ready cURL, Python (openai SDK), and TypeScript snippets
 * synced with the current workbench configuration.
 */

export function generateCodeSnippet(kind, { baseUrl, model, temperature, maxTokens, system, user }) {
  const base = (baseUrl || "https://api.x.ai/v1").replace(/\/+$/, "");
  const payload = {
    model,
    temperature,
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: "system", content: system },
      { role: "user", content: user }
    ]
  };
  const jsonBody = JSON.stringify(payload, null, 2);

  if (kind === "curl") {
    return `curl -N "${base}/chat/completions" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $XAI_API_KEY" \\
  -d '${jsonBody.replace(/'/g, "'\\''")}'`;
  }

  if (kind === "python") {
    return `import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["XAI_API_KEY"],
    base_url="${base}",
)

stream = client.chat.completions.create(
    model="${model}",
    temperature=${temperature},
    max_tokens=${maxTokens},
    stream=True,
    stream_options={"include_usage": True},
    messages=${JSON.stringify(payload.messages, null, 4)},
)

for chunk in stream:
    if chunk.choices and chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="", flush=True)`;
  }

  return `const res = await fetch("${base}/chat/completions", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: \`Bearer \${process.env.XAI_API_KEY}\`,
  },
  body: JSON.stringify(${jsonBody}),
});

if (!res.ok) throw new Error(\`HTTP \${res.status}: \${await res.text()}\`);

const reader = res.body!.getReader();
const decoder = new TextDecoder();
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  process.stdout.write(decoder.decode(value, { stream: true }));
}`;
}
