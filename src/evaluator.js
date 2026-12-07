/**
 * Deterministic assertion & scoring engine for evaluating Grok API outputs.
 * Supports JSON validity, required keys, substring inclusion/exclusion,
 * regex matching, length bounds, and latency SLAs.
 */

/**
 * Scans text for the first balanced {...} or [...] block outside string literals
 * and parses it, skipping non-JSON prose braces if JSON.parse rejects them.
 */
function findBalancedJson(text) {
  let start = -1;
  const stack = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"' && start !== -1) {
      inString = true;
      continue;
    }

    if (ch === "{" || ch === "[") {
      if (start === -1) start = i;
      stack.push(ch === "{" ? "}" : "]");
    } else if ((ch === "}" || ch === "]") && stack.length > 0) {
      if (stack[stack.length - 1] === ch) {
        stack.pop();
        if (stack.length === 0 && start !== -1) {
          try {
            return { ok: true, value: JSON.parse(text.slice(start, i + 1)) };
          } catch {
            start = -1;
          }
        }
      } else {
        stack.length = 0;
        start = -1;
      }
    }
  }

  return { ok: false };
}

/**
 * Extracts raw JSON from a response, handling optional ```json code fences
 * or leading/trailing prose around a JSON object or array.
 */
export function extractJson(text) {
  const trimmed = (text || "").trim();
  try {
    return JSON.parse(trimmed);
  } catch (directErr) {
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch) {
      return JSON.parse(fenceMatch[1].trim());
    }
    const balanced = findBalancedJson(trimmed);
    if (balanced.ok) {
      return balanced.value;
    }
    throw directErr;
  }
}

/**
 * Evaluates a single assertion rule against a model response and metrics.
 *
 * @param {{type: string, value?: any, label?: string}} rule
 * @param {string} output
 * @param {{totalMs?: number, ttftMs?: number}} metrics
 */
export function evaluateRule(rule, output, metrics = {}) {
  const text = output || "";
  switch (rule.type) {
    case "valid_json": {
      try {
        extractJson(text);
        return { pass: true, rule, detail: "Valid JSON parsed" };
      } catch (err) {
        return { pass: false, rule, detail: `Invalid JSON: ${err.message}` };
      }
    }

    case "json_keys": {
      const required = Array.isArray(rule.value) ? rule.value : [];
      try {
        const parsed = extractJson(text);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return { pass: false, rule, detail: "Parsed JSON is not an object" };
        }
        const missing = required.filter((k) => !(k in parsed));
        return missing.length === 0
          ? { pass: true, rule, detail: `All keys present: ${required.join(", ")}` }
          : { pass: false, rule, detail: `Missing keys: ${missing.join(", ")}` };
      } catch (err) {
        return { pass: false, rule, detail: `JSON parse failed: ${err.message}` };
      }
    }

    case "contains": {
      const needle = String(rule.value ?? "");
      const ok = text.toLowerCase().includes(needle.toLowerCase());
      return {
        pass: ok,
        rule,
        detail: ok ? `Found "${needle}"` : `Expected substring "${needle}"`
      };
    }

    case "not_contains": {
      const needle = String(rule.value ?? "");
      const ok = !text.toLowerCase().includes(needle.toLowerCase());
      return {
        pass: ok,
        rule,
        detail: ok ? `Absent "${needle}"` : `Forbidden substring "${needle}" found`
      };
    }

    case "regex": {
      try {
        const re = new RegExp(rule.value, "i");
        const ok = re.test(text);
        return {
          pass: ok,
          rule,
          detail: ok ? `Matched /${rule.value}/i` : `Did not match /${rule.value}/i`
        };
      } catch (err) {
        return { pass: false, rule, detail: `Bad regex: ${err.message}` };
      }
    }

    case "max_chars": {
      const limit = Number(rule.value);
      const ok = text.length <= limit;
      return {
        pass: ok,
        rule,
        detail: `${text.length} / ${limit} chars`
      };
    }

    case "max_latency_ms": {
      const limit = Number(rule.value);
      const actual = metrics.totalMs ?? 0;
      const ok = actual <= limit;
      return {
        pass: ok,
        rule,
        detail: `${actual} ms (limit ${limit} ms)`
      };
    }

    default:
      return { pass: false, rule, detail: `Unknown rule type: ${rule.type}` };
  }
}

/**
 * Evaluates all assertions for a single test case.
 */
export function evaluateCase(testCase, output, metrics) {
  const results = (testCase.assertions || []).map((rule) =>
    evaluateRule(rule, output, metrics)
  );
  const passedCount = results.filter((r) => r.pass).length;
  return {
    id: testCase.id,
    name: testCase.name,
    passed: results.length > 0 ? passedCount === results.length : true,
    passedCount,
    totalCount: results.length,
    results,
    output,
    metrics
  };
}

/**
 * Aggregates suite-level statistics (pass rate, avg TTFT, p95 latency, avg tok/s).
 */
export function summarizeSuite(caseResults) {
  const total = caseResults.length;
  const passed = caseResults.filter((c) => c.passed).length;
  const latencies = caseResults
    .map((c) => c.metrics?.totalMs ?? 0)
    .sort((a, b) => a - b);
  const ttfts = caseResults
    .map((c) => c.metrics?.ttftMs)
    .filter((v) => typeof v === "number");
  const tpsList = caseResults
    .map((c) => c.metrics?.tokensPerSec)
    .filter((v) => typeof v === "number");

  const avg = (arr) =>
    arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const p95Idx = Math.min(
    latencies.length - 1,
    Math.max(0, Math.ceil(latencies.length * 0.95) - 1)
  );

  return {
    total,
    passed,
    passRate: total ? Math.round((passed / total) * 100) : 0,
    avgTtftMs: Math.round(avg(ttfts)),
    avgLatencyMs: Math.round(avg(latencies)),
    p95LatencyMs: latencies[p95Idx] ?? 0,
    avgTokensPerSec: Number(avg(tpsList).toFixed(1))
  };
}

/**
 * Renders a Markdown report suitable for GitHub PRs or benchmark logs.
 */
export function formatMarkdownReport({ suiteName, model, simulated, summary, results }) {
  const lines = [
    `# Grok Eval Report — ${suiteName}`,
    "",
    `- **Model:** \`${model}\`${simulated ? " *(simulated mode)*" : ""}`,
    `- **Pass Rate:** **${summary.passed}/${summary.total} (${summary.passRate}%)**`,
    `- **Avg TTFT:** ${summary.avgTtftMs} ms | **Avg Latency:** ${summary.avgLatencyMs} ms | **P95 Latency:** ${summary.p95LatencyMs} ms | **Avg Throughput:** ${summary.avgTokensPerSec} tok/s`,
    "",
    "| Case | Status | Assertions | TTFT | Latency | Throughput |",
    "| --- | --- | --- | ---: | ---: | ---: |"
  ];

  for (const r of results) {
    const status = r.passed ? "PASS" : "FAIL";
    lines.push(
      `| ${r.name} | ${status} | ${r.passedCount}/${r.totalCount} | ${r.metrics?.ttftMs ?? "—"} ms | ${r.metrics?.totalMs ?? "—"} ms | ${r.metrics?.tokensPerSec ?? "—"} tok/s |`
    );
  }

  lines.push("", "## Assertion Details");
  for (const r of results) {
    lines.push("", `### ${r.name} (${r.passed ? "PASS" : "FAIL"})`);
    for (const a of r.results) {
      lines.push(`- [${a.pass ? "x" : " "}] \`${a.rule.type}\` — ${a.detail}`);
    }
  }
  return lines.join("\n");
}
