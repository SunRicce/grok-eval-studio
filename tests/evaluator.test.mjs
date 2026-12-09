import test from "node:test";
import assert from "node:assert/strict";

import {
  extractJson,
  evaluateRule,
  evaluateCase,
  summarizeSuite,
  formatMarkdownReport,
  formatComparisonMarkdown,
  validateSuite
} from "../src/evaluator.js";
import { estimateTokens } from "../src/grok-client.js";
import { generateCodeSnippet } from "../src/snippets.js";

test("extractJson parses raw JSON and fenced json blocks", () => {
  assert.deepEqual(extractJson('{"ok":true,"n":2}'), { ok: true, n: 2 });
  assert.deepEqual(extractJson("```json\n{\"status\":\"pass\"}\n```"), { status: "pass" });
  assert.throws(() => extractJson("not json"));
});

test("extractJson extracts prose-wrapped objects and arrays without code fences", () => {
  const proseObj =
    'Sure, here is the payload {note}: {"msg":"hi } \\"quoted\\"","nested":{"arr":[1,2]}} Hope that helps!';
  assert.deepEqual(extractJson(proseObj), {
    msg: 'hi } "quoted"',
    nested: { arr: [1, 2] }
  });

  assert.deepEqual(extractJson("Result: [1, 2, 3] (3 items)"), [1, 2, 3]);
  assert.throws(() => extractJson("no json here at all"));
});

test("evaluateRule covers all 7 assertion rule types", () => {
  const jsonOutput = '{"summary":"done","risk_level":"low"}';

  assert.equal(evaluateRule({ type: "valid_json" }, jsonOutput).pass, true);
  assert.equal(evaluateRule({ type: "valid_json" }, "plain text").pass, false);

  assert.equal(
    evaluateRule({ type: "json_keys", value: ["summary", "risk_level"] }, jsonOutput).pass,
    true
  );
  assert.equal(
    evaluateRule({ type: "json_keys", value: ["summary", "missing_key"] }, jsonOutput).pass,
    false
  );

  assert.equal(evaluateRule({ type: "contains", value: "RISK_LEVEL" }, jsonOutput).pass, true);
  assert.equal(evaluateRule({ type: "not_contains", value: "error" }, jsonOutput).pass, true);
  assert.equal(evaluateRule({ type: "not_contains", value: "summary" }, jsonOutput).pass, false);

  assert.equal(evaluateRule({ type: "regex", value: '"risk_level"\\s*:\\s*"low"' }, jsonOutput).pass, true);
  assert.equal(evaluateRule({ type: "max_chars", value: 100 }, jsonOutput).pass, true);
  assert.equal(evaluateRule({ type: "max_chars", value: 5 }, jsonOutput).pass, false);

  assert.equal(
    evaluateRule({ type: "max_latency_ms", value: 500 }, jsonOutput, { totalMs: 320 }).pass,
    true
  );
  assert.equal(
    evaluateRule({ type: "max_latency_ms", value: 200 }, jsonOutput, { totalMs: 320 }).pass,
    false
  );
});

test("evaluateCase and summarizeSuite aggregate metrics and pass rates", () => {
  const c1 = evaluateCase(
    {
      id: "c1",
      name: "JSON Case",
      assertions: [{ type: "valid_json" }, { type: "max_latency_ms", value: 1000 }]
    },
    '{"ok":true}',
    { ttftMs: 100, totalMs: 400, tokensPerSec: 40 }
  );
  const c2 = evaluateCase(
    {
      id: "c2",
      name: "Text Case",
      assertions: [{ type: "contains", value: "AbortSignal" }]
    },
    "missing keyword",
    { ttftMs: 200, totalMs: 800, tokensPerSec: 60 }
  );

  assert.equal(c1.passed, true);
  assert.equal(c2.passed, false);

  const summary = summarizeSuite([c1, c2]);
  assert.equal(summary.total, 2);
  assert.equal(summary.passed, 1);
  assert.equal(summary.passRate, 50);
  assert.equal(summary.avgTtftMs, 150);
  assert.equal(summary.avgLatencyMs, 600);
  assert.equal(summary.p95LatencyMs, 800);
  assert.equal(summary.avgTokensPerSec, 50);
});

test("formatMarkdownReport renders table and assertion checklist", () => {
  const caseRes = evaluateCase(
    { id: "c1", name: "Sample", assertions: [{ type: "contains", value: "ok" }] },
    "all ok",
    { ttftMs: 90, totalMs: 250, tokensPerSec: 55 }
  );
  const md = formatMarkdownReport({
    suiteName: "Core Suite",
    model: "grok-4",
    simulated: false,
    summary: summarizeSuite([caseRes]),
    results: [caseRes]
  });
  assert.match(md, /# Grok Eval Report — Core Suite/);
  assert.match(md, /`grok-4`/);
  assert.match(md, /1\/1 \(100%\)/);
  assert.match(md, /\| Sample \| PASS \| 1\/1 \|/);
  assert.match(md, /- \[x\] `contains`/);
});

test("estimateTokens handles empty, English, and CJK strings", () => {
  assert.equal(estimateTokens(""), 0);
  assert.ok(estimateTokens("Hello world from Grok API") >= 5);
  assert.ok(estimateTokens("测试中文Token估算") >= 4);
});

test("generateCodeSnippet outputs curl, python, and ts targeting xAI API", () => {
  const cfg = {
    baseUrl: "https://api.x.ai/v1",
    model: "grok-4",
    temperature: 0.2,
    maxTokens: 512,
    system: "Be concise.",
    user: "Ping"
  };

  for (const kind of ["curl", "python", "ts"]) {
    const out = generateCodeSnippet(kind, cfg);
    assert.ok(out.includes("grok-4"), `${kind} snippet missing model`);
    assert.ok(out.includes("https://api.x.ai/v1"), `${kind} snippet missing baseUrl`);
  }
});

test("evaluateRule supports json_types validation", () => {
  const payload = JSON.stringify({
    summary: "ok",
    count: 3,
    breaking: false,
    items: ["a"],
    meta: { v: 1 },
    note: null
  });

  assert.equal(
    evaluateRule(
      {
        type: "json_types",
        value: {
          summary: "string",
          count: "number",
          breaking: "boolean",
          items: "array",
          meta: "object",
          note: "null"
        }
      },
      payload
    ).pass,
    true
  );

  const bad = evaluateRule(
    { type: "json_types", value: { items: "array", missing: "string" } },
    '{"items":"not-an-array"}'
  );
  assert.equal(bad.pass, false);
  assert.match(bad.detail, /items: expected array, got string/);
  assert.match(bad.detail, /missing: expected string, got missing/);
});

test("validateSuite catches unknown assertion types, bad regex, and empty suites", () => {
  assert.equal(
    validateSuite({
      name: "Valid",
      cases: [
        {
          name: "Case 1",
          user: "Hello",
          assertions: [{ type: "json_types", value: { ok: "boolean" } }, { type: "regex", value: "^ok$" }]
        }
      ]
    }).valid,
    true
  );

  const badRule = validateSuite({
    cases: [{ name: "C", user: "U", assertions: [{ type: "valid_jso" }] }]
  });
  assert.equal(badRule.valid, false);
  assert.match(badRule.errors[0], /unknown type/);

  const badRegex = validateSuite({
    cases: [{ name: "C", user: "U", assertions: [{ type: "regex", value: "[unclosed" }] }]
  });
  assert.equal(badRegex.valid, false);
  assert.match(badRegex.errors[0], /invalid regex/);

  assert.equal(validateSuite({ cases: [] }).valid, false);
});

test("formatComparisonMarkdown renders multi-model matrix summary", () => {
  const cA = evaluateCase({ id: "c1", name: "JSON Triage", assertions: [{ type: "valid_json" }] }, "{}", {
    ttftMs: 140,
    totalMs: 420,
    tokensPerSec: 120
  });
  const cB = evaluateCase({ id: "c1", name: "JSON Triage", assertions: [{ type: "valid_json" }] }, "{}", {
    ttftMs: 80,
    totalMs: 240,
    tokensPerSec: 210
  });

  const md = formatComparisonMarkdown({
    suiteName: "Core Suite",
    runs: [
      { model: "grok-4", simulated: true, summary: summarizeSuite([cA]), results: [cA] },
      { model: "grok-3-mini", simulated: true, summary: summarizeSuite([cB]), results: [cB] }
    ]
  });

  assert.match(md, /# Grok Model Matrix — Core Suite/);
  assert.match(md, /\| `grok-4` \(sim\) \| 1\/1 \(100%\) \|/);
  assert.match(md, /\| `grok-3-mini` \(sim\) \| 1\/1 \(100%\) \|/);
  assert.match(md, /\| JSON Triage \| PASS \(420 ms\) \| PASS \(240 ms\) \|/);
});
