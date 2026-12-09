# Grok Eval Studio

[![Tests](https://github.com/SunRicce/grok-eval-studio/actions/workflows/test.yml/badge.svg)](https://github.com/SunRicce/grok-eval-studio/actions/workflows/test.yml)

A client-side **A/B model comparison**, **streaming telemetry**, and **automated assertion evaluation** workbench built for developers shipping with the xAI Grok API (`https://api.x.ai/v1/chat/completions`).

**Live App:** https://sunricce.github.io/grok-eval-studio/

![Grok Eval Studio Preview](docs/preview.png)

## Why I Built This

When iterating on prompts, structured JSON schemas, and model upgrades (e.g., `grok-4` vs `grok-3-mini`), checking a single chat response manually doesn't catch regressions in JSON formatting, latency SLAs, or output guardrails. Grok Eval Studio runs directly in the browser with zero backend and zero build tooling so you can benchmark models and export Markdown reports for PRs in seconds.

## Features

- **Parallel A/B Streaming Comparison**: Run two Grok models side-by-side against identical system/user prompts with live TTFT, end-to-end latency, token count, throughput (`tok/s`), and A/B speedup delta summary.
- **Deterministic Assertion Engine**: Define JSON evaluation suites (validated before saving) with composable rules:
  - `valid_json` (raw JSON, fenced ` ```json ` blocks, or prose-wrapped JSON)
  - `json_keys` (verifies required object fields)
  - `json_types` (verifies field value types: `string`, `number`, `boolean`, `array`, `object`, `null`)
  - `contains` / `not_contains`
  - `regex`
  - `max_chars`
  - `max_latency_ms`
- **Multi-Model Eval Matrix**: Run an entire eval suite across two Grok models side-by-side to compare pass rates, TTFT, and throughput.
- **Exportable Benchmark Reports**: Download or one-click copy structured **Markdown** (PR-ready summary table + per-assertion checklist) or **JSON** reports.
- **Live SDK Snippet Sync**: Generates ready-to-run `cURL`, Python (`openai` SDK), and TypeScript `fetch` streaming snippets from your active parameters.
- **Offline Simulation Mode**: Inspect the streaming UI, assertion runner, and report exporter without entering an API key.
- **BYOK Privacy**: Your xAI API key stays strictly in memory and is never persisted or sent to third-party servers.

## Architecture

Pure browser ES Modules with zero runtime dependencies:

```text
grok-eval-studio/
├── .github/workflows/
│   └── test.yml        # GitHub Actions CI running unit tests on push/PR
├── index.html          # Studio workspace shell (A/B Compare, Eval Runner, Export)
├── styles.css          # Dark engineering UI with tabular telemetry styling
├── package.json        # Zero-dependency test runner manifest (Node ESM)
├── src/
│   ├── grok-client.js  # SSE stream parser, usage capture, abort & telemetry
│   ├── evaluator.js    # Assertion engine, suite aggregation & Markdown reporter
│   ├── presets.js      # Built-in developer prompts & core eval suite
│   ├── snippets.js     # cURL / Python / TypeScript code generator
│   └── app.js          # State management, UI bindings & local history
├── tests/
│   └── evaluator.test.mjs  # Unit tests using Node's built-in node:test runner
└── LICENSE
```

## Quick Start

Open the [Live App](https://sunricce.github.io/grok-eval-studio/), or serve locally with any static HTTP server:

```bash
npx serve .
# or
python -m http.server 8080
```

## Testing

Zero external packages required (uses Node.js 20+ built-in `node:test`):

```bash
npm test
```

## Roadmap

- [x] Side-by-side eval matrix comparing pass rates across 2+ Grok models on the same suite
- [ ] Multi-turn tool-calling trace inspector & JSON Schema draft-2020 validation
- [ ] Cost estimation using live per-model token pricing tables

## Author

- GitHub: [@SunRicce](https://github.com/SunRicce)
- X: [@NoahLoL999](https://x.com/NoahLoL999)

## License

MIT
