import {
  DEFAULT_BASE_URL,
  GROK_MODELS,
  streamChatCompletion,
  simulateStream
} from "./grok-client.js";
import {
  evaluateCase,
  summarizeSuite,
  formatMarkdownReport
} from "./evaluator.js";
import { COMPARE_PRESETS, DEFAULT_EVAL_SUITE } from "./presets.js";
import { generateCodeSnippet } from "./snippets.js";

const STORAGE_KEY_SUITE = "grok_eval_studio_suite_v1";
const STORAGE_KEY_HISTORY = "grok_eval_studio_history_v1";

const $ = (id) => document.getElementById(id);

const state = {
  activeView: "compare",
  snippetLang: "curl",
  controller: null,
  suite: loadSuite(),
  lastEvalRun: null,
  history: loadHistory()
};

function loadSuite() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SUITE);
    if (raw) return JSON.parse(raw);
  } catch {}
  return structuredClone(DEFAULT_EVAL_SUITE);
}

function saveSuite() {
  try {
    localStorage.setItem(STORAGE_KEY_SUITE, JSON.stringify(state.suite));
  } catch {}
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_HISTORY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return [];
}

function pushHistory(entry) {
  state.history.unshift(entry);
  state.history = state.history.slice(0, 25);
  try {
    localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(state.history));
  } catch {}
  renderHistory();
}

function populateModelSelect(selectEl, defaultId) {
  selectEl.innerHTML = "";
  for (const m of GROK_MODELS) {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = `${m.label} — ${m.note}`;
    if (m.id === defaultId) opt.selected = true;
    selectEl.appendChild(opt);
  }
  const custom = document.createElement("option");
  custom.value = "custom";
  custom.textContent = "Custom model ID...";
  selectEl.appendChild(custom);
}

function resolveModel(selectId, customInputId) {
  const val = $(selectId).value;
  if (val === "custom") {
    return $(customInputId).value.trim() || "grok-4";
  }
  return val;
}

function getConfig() {
  return {
    apiKey: $("apiKey").value.trim(),
    baseUrl: $("baseUrl").value.trim() || DEFAULT_BASE_URL,
    temperature: parseFloat($("temperature").value) || 0.2,
    maxTokens: parseInt($("maxTokens").value, 10) || 1024
  };
}

function setBanner(text, kind = "") {
  const el = $("statusBanner");
  el.textContent = text;
  el.className = "status-banner" + (kind ? ` ${kind}` : "");
}

function setView(view) {
  state.activeView = view;
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === view);
  });
  document.querySelectorAll(".view-pane").forEach((pane) => {
    pane.classList.toggle("hidden", pane.id !== `view-${view}`);
  });
  if (view === "export") renderSnippet();
}

function updateSlotMetrics(prefix, metrics) {
  $(`${prefix}Ttft`).textContent =
    metrics?.ttftMs != null ? `${metrics.ttftMs} ms` : "—";
  $(`${prefix}Latency`).textContent =
    metrics?.totalMs != null ? `${(metrics.totalMs / 1000).toFixed(2)} s` : "—";
  $(`${prefix}Tokens`).textContent =
    metrics?.outputTokens != null ? String(metrics.outputTokens) : "—";
  $(`${prefix}Tps`).textContent =
    metrics?.tokensPerSec != null ? `${metrics.tokensPerSec} tok/s` : "—";
}

async function runCompare({ simulated = false } = {}) {
  const cfg = getConfig();
  if (!simulated && !cfg.apiKey) {
    setBanner(
      "Enter an xAI API key to stream live, or click 'Run Simulated A/B' to test the workbench without a key.",
      "warn"
    );
    return;
  }

  const modelA = resolveModel("modelA", "customModelA");
  const modelB = resolveModel("modelB", "customModelB");
  const system = $("systemPrompt").value;
  const user = $("userPrompt").value;

  state.controller?.abort();
  state.controller = new AbortController();
  const signal = state.controller.signal;

  $("outA").textContent = "";
  $("outB").textContent = "";
  $("labelA").textContent = modelA;
  $("labelB").textContent = modelB;
  $("compareDelta").classList.add("hidden");
  $("compareDelta").textContent = "";
  updateSlotMetrics("a", null);
  updateSlotMetrics("b", null);
  toggleRunButtons(true);
  setBanner(
    simulated
      ? `Running simulated side-by-side comparison (${modelA} vs ${modelB})...`
      : `Streaming ${modelA} vs ${modelB} in parallel from ${cfg.baseUrl}...`
  );

  const messages = [
    { role: "system", content: system },
    { role: "user", content: user }
  ];

  const simSampleA = `// ${modelA} simulated output\nexport async function withRetry<T>(fn: () => Promise<T>, opts = { retries: 3, baseMs: 150 }) {\n  for (let i = 0; ; i++) {\n    try { return await fn(); }\n    catch (err) {\n      if (i >= opts.retries) throw err;\n      const delay = opts.baseMs * 2 ** i + Math.random() * opts.baseMs;\n      await new Promise((r) => setTimeout(r, delay));\n    }\n  }\n}\n\nEdge cases handled: jitter avoids thundering herd; inject clock & rng for deterministic tests.`;
  const simSampleB = `// ${modelB} simulated output (faster, terser)\nexport async function withRetry<T>(fn: () => Promise<T>, retries = 3, base = 100): Promise<T> {\n  let lastErr: unknown;\n  for (let i = 0; i <= retries; i++) {\n    try { return await fn(); } catch (e) { lastErr = e; }\n    await new Promise((r) => setTimeout(r, base * 2 ** i * Math.random()));\n  }\n  throw lastErr;\n}`;

  const runOne = (model, outId, prefix, simText, ttftDelay, chunkDelay) => {
    const onDelta = ({ fullText, metrics }) => {
      $(outId).textContent = fullText;
      updateSlotMetrics(prefix, metrics);
    };
    if (simulated) {
      return simulateStream({
        model,
        sampleText: simText,
        ttftDelayMs: ttftDelay,
        chunkDelayMs: chunkDelay,
        signal,
        onDelta
      });
    }
    return streamChatCompletion({
      apiKey: cfg.apiKey,
      baseUrl: cfg.baseUrl,
      model,
      messages,
      temperature: cfg.temperature,
      maxTokens: cfg.maxTokens,
      signal,
      onDelta
    });
  };

  try {
    const [resA, resB] = await Promise.allSettled([
      runOne(modelA, "outA", "a", simSampleA, 220, 26),
      runOne(modelB, "outB", "b", simSampleB, 115, 16)
    ]);

    let errs = 0;
    if (resA.status === "rejected") {
      $("outA").textContent = String(resA.reason?.message || resA.reason);
      errs++;
    }
    if (resB.status === "rejected") {
      $("outB").textContent = String(resB.reason?.message || resB.reason);
      errs++;
    }

    if (resA.status === "fulfilled" && resB.status === "fulfilled") {
      const mA = resA.value.metrics;
      const mB = resB.value.metrics;
      const ttftA = mA.ttftMs ?? 0;
      const ttftB = mB.ttftMs ?? 0;
      const fasterTtft = ttftA <= ttftB ? modelA : modelB;
      const ttftDiff = Math.abs(ttftA - ttftB);
      const ttftRatio =
        Math.min(ttftA, ttftB) > 0
          ? `${(Math.max(ttftA, ttftB) / Math.min(ttftA, ttftB)).toFixed(2)}x`
          : "—";

      const fasterTotal = mA.totalMs <= mB.totalMs ? modelA : modelB;
      const totalDiff = Math.abs(mA.totalMs - mB.totalMs);
      const fasterTps = mA.tokensPerSec >= mB.tokensPerSec ? modelA : modelB;
      const tpsDiff = Math.abs(mA.tokensPerSec - mB.tokensPerSec).toFixed(1);

      $("compareDelta").textContent =
        `Delta · TTFT: ${fasterTtft} faster by ${ttftDiff} ms (${ttftRatio}) | Total: ${fasterTotal} faster by ${totalDiff} ms | Throughput: ${fasterTps} +${tpsDiff} tok/s`;
      $("compareDelta").classList.remove("hidden");
    }

    if (resA.status === "fulfilled") {
      pushHistory({
        ts: new Date().toLocaleTimeString(),
        mode: simulated ? "Sim A/B" : "Live A/B",
        model: `${modelA} vs ${modelB}`,
        ttftMs: resA.value.metrics.ttftMs,
        totalMs: resA.value.metrics.totalMs,
        tps: resA.value.metrics.tokensPerSec
      });
    }

    setBanner(
      errs
        ? `Comparison finished with ${errs} error(s). Check API key, model access, or CORS.`
        : simulated
          ? "Simulated A/B comparison complete. Add your xAI API key to run live."
          : "Live A/B comparison complete.",
      errs ? "err" : "ok"
    );
  } finally {
    toggleRunButtons(false);
    state.controller = null;
  }
}

async function runEvalSuite({ simulated = false } = {}) {
  const cfg = getConfig();
  if (!simulated && !cfg.apiKey) {
    setBanner(
      "Enter an xAI API key to run live evals, or click 'Run Simulated Eval' to inspect the assertion engine.",
      "warn"
    );
    return;
  }

  const model = resolveModel("evalModel", "customEvalModel");
  state.controller?.abort();
  state.controller = new AbortController();
  const signal = state.controller.signal;

  toggleRunButtons(true);
  const results = [];
  renderEvalTable([]);
  setBanner(
    `Running ${state.suite.cases.length} eval cases on ${model}${simulated ? " (simulated)" : ""}...`
  );

  try {
    for (let i = 0; i < state.suite.cases.length; i++) {
      const tc = state.suite.cases[i];
      setBanner(
        `Evaluating [${i + 1}/${state.suite.cases.length}] ${tc.name} on ${model}...`
      );

      let res;
      if (simulated) {
        res = await simulateStream({
          model,
          sampleText: tc.simulatedOutput || '{"status": "ok"}',
          ttftDelayMs: 90 + i * 25,
          chunkDelayMs: 10,
          signal
        });
      } else {
        res = await streamChatCompletion({
          apiKey: cfg.apiKey,
          baseUrl: cfg.baseUrl,
          model,
          messages: [
            { role: "system", content: tc.system },
            { role: "user", content: tc.user }
          ],
          temperature: cfg.temperature,
          maxTokens: cfg.maxTokens,
          signal
        });
      }

      const evaluated = evaluateCase(tc, res.text, res.metrics);
      results.push(evaluated);
      renderEvalTable(results);
    }

    const summary = summarizeSuite(results);
    state.lastEvalRun = {
      suiteName: state.suite.name,
      model,
      simulated,
      summary,
      results
    };
    renderEvalSummary(summary);
    pushHistory({
      ts: new Date().toLocaleTimeString(),
      mode: simulated ? "Sim Eval" : "Live Eval",
      model: `${model} (${summary.passed}/${summary.total})`,
      ttftMs: summary.avgTtftMs,
      totalMs: summary.avgLatencyMs,
      tps: summary.avgTokensPerSec
    });
    setBanner(
      `Eval complete: ${summary.passed}/${summary.total} passed (${summary.passRate}%). Export Markdown/JSON report below.`,
      summary.passed === summary.total ? "ok" : "warn"
    );
  } catch (err) {
    if (err.name === "AbortError") {
      setBanner("Eval suite cancelled by user.", "warn");
    } else {
      setBanner(`Eval error: ${err.message}`, "err");
    }
  } finally {
    toggleRunButtons(false);
    state.controller = null;
  }
}

function renderEvalSummary(summary) {
  $("evalPassRate").textContent = `${summary.passed}/${summary.total} (${summary.passRate}%)`;
  $("evalAvgTtft").textContent = `${summary.avgTtftMs} ms`;
  $("evalP95").textContent = `${summary.p95LatencyMs} ms`;
  $("evalAvgTps").textContent = `${summary.avgTokensPerSec} tok/s`;
}

function renderEvalTable(results) {
  const tbody = $("evalTableBody");
  tbody.innerHTML = "";
  if (!results.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">Click "Run Live Eval" or "Run Simulated Eval" to execute ${state.suite.cases.length} test cases.</td></tr>`;
    return;
  }

  for (const r of results) {
    const tr = document.createElement("tr");
    const assertionBadges = r.results
      .map(
        (a) =>
          `<span class="pill ${a.pass ? "pass" : "fail"}" title="${escapeHtml(a.detail)}">${a.pass ? "✓" : "✗"} ${escapeHtml(a.rule.type)}</span>`
      )
      .join(" ");

    tr.innerHTML = `
      <td><strong>${escapeHtml(r.name)}</strong></td>
      <td><span class="pill ${r.passed ? "pass" : "fail"}">${r.passed ? "PASS" : "FAIL"}</span></td>
      <td>${assertionBadges}</td>
      <td class="num">${r.metrics?.ttftMs ?? "—"} ms</td>
      <td class="num">${r.metrics?.totalMs ?? "—"} ms</td>
      <td><button class="btn-xs" data-inspect="${escapeHtml(r.id)}">Inspect</button></td>
    `;
    tbody.appendChild(tr);
  }

  tbody.querySelectorAll("[data-inspect]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const found = results.find((x) => x.id === btn.dataset.inspect);
      if (!found) return;
      const lines = [
        `=== ${found.name} (${found.passed ? "PASS" : "FAIL"}) ===`,
        ...found.results.map((a) => `[${a.pass ? "PASS" : "FAIL"}] ${a.rule.type}: ${a.detail}`),
        "",
        "--- Model Output ---",
        found.output
      ];
      $("evalInspector").textContent = lines.join("\n");
    });
  });
}

function renderSuiteEditor() {
  $("suiteJsonEditor").value = JSON.stringify(state.suite, null, 2);
}

function renderSnippet() {
  const model = resolveModel("modelA", "customModelA");
  const cfg = getConfig();
  $("snippetOutput").textContent = generateCodeSnippet(state.snippetLang, {
    baseUrl: cfg.baseUrl,
    model,
    temperature: cfg.temperature,
    maxTokens: cfg.maxTokens,
    system: $("systemPrompt").value,
    user: $("userPrompt").value
  });
}

function renderHistory() {
  const tbody = $("historyTableBody");
  tbody.innerHTML = "";
  if (!state.history.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">No runs recorded yet in this browser.</td></tr>`;
    return;
  }
  for (const h of state.history) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="num">${escapeHtml(h.ts)}</td>
      <td>${escapeHtml(h.mode)}</td>
      <td><code>${escapeHtml(h.model)}</code></td>
      <td class="num">${h.ttftMs ?? "—"} ms / ${h.totalMs ?? "—"} ms</td>
      <td class="num">${h.tps ?? "—"} tok/s</td>
    `;
    tbody.appendChild(tr);
  }
}

function toggleRunButtons(busy) {
  ["runCompareBtn", "simCompareBtn", "runEvalBtn", "simEvalBtn"].forEach((id) => {
    $(id).disabled = busy;
  });
  $("stopBtn").disabled = !busy;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function init() {
  populateModelSelect($("modelA"), "grok-4");
  populateModelSelect($("modelB"), "grok-3-mini");
  populateModelSelect($("evalModel"), "grok-4");

  const bindCustomToggle = (selId, inputId) => {
    $(selId).addEventListener("change", () => {
      $(inputId).classList.toggle("hidden", $(selId).value !== "custom");
      renderSnippet();
    });
  };
  bindCustomToggle("modelA", "customModelA");
  bindCustomToggle("modelB", "customModelB");
  bindCustomToggle("evalModel", "customEvalModel");

  const presetWrap = $("comparePresets");
  for (const p of COMPARE_PRESETS) {
    const btn = document.createElement("button");
    btn.className = "chip";
    btn.textContent = p.label;
    btn.addEventListener("click", () => {
      $("systemPrompt").value = p.system;
      $("userPrompt").value = p.user;
      renderSnippet();
      setBanner(`Loaded preset: ${p.label}`);
    });
    presetWrap.appendChild(btn);
  }

  $("systemPrompt").value = COMPARE_PRESETS[0].system;
  $("userPrompt").value = COMPARE_PRESETS[0].user;

  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });

  document.querySelectorAll(".snippet-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document
        .querySelectorAll(".snippet-tab")
        .forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.snippetLang = btn.dataset.lang;
      renderSnippet();
    });
  });

  ["baseUrl", "customModelA", "temperature", "maxTokens", "systemPrompt", "userPrompt"].forEach(
    (id) => $(id).addEventListener("input", renderSnippet)
  );

  $("runCompareBtn").addEventListener("click", () => runCompare({ simulated: false }));
  $("simCompareBtn").addEventListener("click", () => runCompare({ simulated: true }));
  $("runEvalBtn").addEventListener("click", () => runEvalSuite({ simulated: false }));
  $("simEvalBtn").addEventListener("click", () => runEvalSuite({ simulated: true }));
  $("stopBtn").addEventListener("click", () => state.controller?.abort());

  $("applySuiteBtn").addEventListener("click", () => {
    try {
      const parsed = JSON.parse($("suiteJsonEditor").value);
      if (!Array.isArray(parsed.cases)) {
        throw new Error("Suite JSON must contain a `cases` array.");
      }
      state.suite = parsed;
      saveSuite();
      renderEvalTable([]);
      setBanner(`Saved suite "${parsed.name || "Custom"}" (${parsed.cases.length} cases).`, "ok");
    } catch (err) {
      setBanner(`Invalid suite JSON: ${err.message}`, "err");
    }
  });

  $("resetSuiteBtn").addEventListener("click", () => {
    state.suite = structuredClone(DEFAULT_EVAL_SUITE);
    saveSuite();
    renderSuiteEditor();
    renderEvalTable([]);
    setBanner("Restored default Grok Developer Core Benchmark suite.");
  });

  $("exportMdBtn").addEventListener("click", () => {
    if (!state.lastEvalRun) {
      setBanner("Run an eval suite first to export a Markdown report.", "warn");
      return;
    }
    const md = formatMarkdownReport(state.lastEvalRun);
    downloadFile("grok-eval-report.md", md, "text/markdown;charset=utf-8");
    setBanner("Exported grok-eval-report.md", "ok");
  });

  $("copyMdBtn").addEventListener("click", async () => {
    if (!state.lastEvalRun) {
      setBanner("Run an eval suite first to copy a Markdown report.", "warn");
      return;
    }
    const md = formatMarkdownReport(state.lastEvalRun);
    await navigator.clipboard.writeText(md);
    setBanner("Copied Markdown eval report to clipboard.", "ok");
  });

  $("clearHistoryBtn").addEventListener("click", () => {
    state.history = [];
    try {
      localStorage.removeItem(STORAGE_KEY_HISTORY);
    } catch {}
    renderHistory();
    setBanner("Cleared local telemetry history.");
  });

  $("exportJsonBtn").addEventListener("click", () => {
    if (!state.lastEvalRun) {
      setBanner("Run an eval suite first to export JSON results.", "warn");
      return;
    }
    downloadFile(
      "grok-eval-report.json",
      JSON.stringify(state.lastEvalRun, null, 2),
      "application/json"
    );
    setBanner("Exported grok-eval-report.json", "ok");
  });

  $("copySnippetBtn").addEventListener("click", async () => {
    await navigator.clipboard.writeText($("snippetOutput").textContent);
    setBanner(`Copied ${state.snippetLang.toUpperCase()} snippet to clipboard.`, "ok");
  });

  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter" || state.controller) return;
    if (state.activeView !== "compare" && state.activeView !== "eval") return;
    e.preventDefault();
    const simulated = e.shiftKey;
    if (state.activeView === "compare") {
      runCompare({ simulated });
    } else {
      runEvalSuite({ simulated });
    }
  });

  renderSuiteEditor();
  renderEvalTable([]);
  renderSnippet();
  renderHistory();
}

init();
