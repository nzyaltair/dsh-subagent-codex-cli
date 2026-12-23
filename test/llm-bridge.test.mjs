import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  buildDshModelCatalog,
  resolveEffectiveRoute,
  setSharedHostService,
} from "../lib/dsh-models.js";
import {
  BRIDGE_ENV_KEY,
  PRIMARY_MODEL_SLUG,
  SUBAGENT_MODEL_SLUG,
  buildBridgeCatalogDocument,
  startLlmBridge,
  translateResponsesRequestToDsh,
} from "../lib/llm-bridge.js";

test("buildDshModelCatalog enumerates all DSH providers, reasoning efforts, defaultSelection, and captures failures", async () => {
  const fakeLlm = {
    listProviders: () => [
      { id: "deepseek", name: "DeepSeek" },
      { id: "antigravity-acp", name: "Antigravity ACP" },
      { id: "broken-prov", name: "Broken Provider" },
    ],
    listModels: async (pid) => {
      if (pid === "deepseek") return [{ id: "deepseek-reasoner", name: "DeepSeek R1", badge: "reasoning" }];
      if (pid === "antigravity-acp") return [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }];
      throw new Error("auth expired");
    },
    resolveModelInfo: async (pid, mid) => {
      if (pid === "antigravity-acp" && mid === "gemini-4-neon") {
        return {
          reasoning: {
            defaultEffort: "medium",
            efforts: [
              { id: "low", name: "Low", description: "Fast" },
              { id: "high", name: "High", description: "Deep" },
            ],
          },
        };
      }
      return null;
    },
  };
  const fakeDefaultModel = {
    currentSelection: () => ({ provider: "deepseek", model: "deepseek-reasoner" }),
  };

  const catalog = await buildDshModelCatalog({}, { llm: fakeLlm, agentDefaultModel: fakeDefaultModel });
  assert.equal(catalog.groups.length, 2);
  assert.equal(catalog.groups[0].id, "deepseek");
  assert.equal(catalog.groups[0].models[0].badge, "reasoning");
  assert.equal(catalog.groups[1].id, "antigravity-acp");
  assert.deepEqual(
    catalog.groups[1].models[0].reasoning.efforts.map((e) => e.id),
    ["low", "high"],
  );
  assert.deepEqual(catalog.defaultSelection, { provider: "deepseek", model: "deepseek-reasoner" });
  assert.equal(catalog.failures.length, 1);
  assert.equal(catalog.failures[0].id, "broken-prov");
  assert.match(catalog.failures[0].message, /auth expired/);
});

test("resolveEffectiveRoute resolves DSH default, explicit routes, subagent inheritance, and unavailable errors", () => {
  const catalog = {
    groups: [
      { id: "deepseek", name: "DeepSeek", models: [{ id: "deepseek-reasoner", name: "R1" }] },
      { id: "workbuddy", name: "WorkBuddy", models: [{ id: "gpt-5.3-codex", name: "GPT-5.3 Codex" }] },
    ],
    defaultSelection: { provider: "deepseek", model: "deepseek-reasoner" },
  };

  // Empty config follows DSH default for primary, and subagent inherits primary
  const r1 = resolveEffectiveRoute({ subagentsEnabled: true }, catalog);
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.primary, { provider: "deepseek", model: "deepseek-reasoner", reasoningEffort: "" });
  assert.deepEqual(r1.subagent, { provider: "deepseek", model: "deepseek-reasoner", reasoningEffort: "" });

  // Explicit cross-provider primary + subagent
  const r2 = resolveEffectiveRoute({
    provider: "workbuddy",
    model: "gpt-5.3-codex",
    reasoningEffort: "high",
    subagentsEnabled: true,
    subagentProvider: "deepseek",
    subagentModel: "deepseek-reasoner",
    subagentReasoningEffort: "low",
  }, catalog);
  assert.equal(r2.ok, true);
  assert.equal(r2.primary.provider, "workbuddy");
  assert.equal(r2.subagent.provider, "deepseek");
  assert.equal(r2.subagent.reasoningEffort, "low");

  // Disabled subagents
  const r3 = resolveEffectiveRoute({ subagentsEnabled: false }, catalog);
  assert.equal(r3.ok, true);
  assert.equal(r3.subagent, null);

  // Missing model returns CODEX_MODEL_UNAVAILABLE
  const r4 = resolveEffectiveRoute({ provider: "workbuddy", model: "deleted-model" }, catalog);
  assert.equal(r4.ok, false);
  assert.equal(r4.code, "CODEX_MODEL_UNAVAILABLE");
});

test("translateResponsesRequestToDsh converts Responses API input, tools, custom tools, and reasoning", () => {
  const out = translateResponsesRequestToDsh({
    instructions: "Be concise.",
    reasoning: { effort: "high" },
    max_output_tokens: 4096,
    tools: [
      {
        type: "function",
        name: "read_file",
        description: "Read a file",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
      {
        type: "custom",
        name: "apply_patch",
        description: "Apply a unified patch",
      },
    ],
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "Fix bug" }] },
      { type: "function_call", call_id: "call_1", name: "read_file", arguments: '{"path":"a.js"}' },
      { type: "function_call_output", call_id: "call_1", output: "const x = 1;" },
      { type: "custom_tool_call", call_id: "call_2", name: "apply_patch", input: "*** Begin Patch\n*** End Patch" },
      { type: "custom_tool_call_output", call_id: "call_2", output: "applied" },
    ],
  });

  assert.equal(out.system, "Be concise.");
  assert.equal(out.requestedEffort, "high");
  assert.equal(out.maxTokens, 4096);
  assert.equal(out.customToolNames.has("apply_patch"), true);
  assert.equal(out.tools.length, 2);
  assert.equal(out.tools[1].name, "apply_patch");
  assert.ok(out.messages.length >= 4);
  assert.equal(out.messages[0].role, "user");
  assert.equal(out.messages[1].role, "assistant");
  assert.equal(out.messages[1].content[0].type, "tool-call");
  assert.equal(out.messages[2].role, "tool");
  assert.equal(out.messages[2].toolCallId, "call_1");
  assert.equal(out.messages[2].content[0].type, "text");
  assert.equal(out.messages[2].content[0].text, "const x = 1;");
});

test("buildBridgeCatalogDocument creates valid primary and subagent model slugs", () => {
  const doc = buildBridgeCatalogDocument({ template: null });
  assert.equal(doc.models.length, 2);
  assert.equal(doc.models[0].slug, PRIMARY_MODEL_SLUG);
  assert.equal(doc.models[1].slug, SUBAGENT_MODEL_SLUG);
  assert.equal(doc.models[0].shell_type, "unified_exec");
});

test("startLlmBridge serves OpenAI Responses SSE and routes primary vs subagent through ctx.llm", async () => {
  const calls = [];
  const fakeLlm = {
    prepareCall: async (proposed) => {
      calls.push({ proposed });
      return {
        config: proposed,
        stream: (opts) => {
          calls[calls.length - 1].opts = opts;
          async function* gen() {
            if (proposed.provider === "prov-sub") {
              yield { type: "text-delta", index: 0, text: "subagent ok" };
              yield { type: "block-end", index: 0, block: { type: "text", text: "subagent ok" } };
              yield { type: "done", usage: { inputTokens: 10, outputTokens: 5 } };
              return;
            }
            yield { type: "thinking-delta", index: 0, text: "checking code" };
            yield { type: "block-end", index: 0, block: { type: "thinking", text: "checking code" } };
            yield { type: "text-delta", index: 1, text: "Done." };
            yield { type: "block-end", index: 1, block: { type: "text", text: "Done." } };
            yield { type: "tool-call-start", index: 2, id: "tc_1", name: "apply_patch" };
            yield { type: "tool-call-delta", index: 2, partialJson: '{"input":"*** Begin Patch"}' };
            yield { type: "block-end", index: 2, block: { type: "tool-call", id: "tc_1", name: "apply_patch", input: { input: "*** Begin Patch" } } };
            yield { type: "done", usage: { inputTokens: 100, outputTokens: 25, cacheReadTokens: 20 } };
          }
          return gen();
        },
      };
    },
  };

  const bridge = await startLlmBridge({
    llm: fakeLlm,
    routes: {
      primary: { provider: "prov-main", model: "model-main", reasoningEffort: "high" },
      subagent: { provider: "prov-sub", model: "model-sub", reasoningEffort: "low" },
    },
    sessionId: "sess-bridge-1",
  });

  try {
    assert.equal(bridge.envKey, BRIDGE_ENV_KEY);
    assert.equal(fs.existsSync(bridge.catalogPath), true);

    // 1. Rejects missing/invalid auth token
    const unauth = await fetch(`${bridge.baseUrl}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: PRIMARY_MODEL_SLUG, input: [] }),
    });
    assert.equal(unauth.status, 401);

    // 2. Primary streaming request with thinking + text + custom tool call
    const res1 = await fetch(`${bridge.baseUrl}/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bridge.token}`,
      },
      body: JSON.stringify({
        model: PRIMARY_MODEL_SLUG,
        stream: true,
        instructions: "System prompt",
        tools: [{ type: "custom", name: "apply_patch", description: "Patch" }],
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] }],
      }),
    });
    assert.equal(res1.status, 200);
    const sseText = await res1.text();
    assert.ok(sseText.includes("event: response.created"));
    assert.ok(sseText.includes("event: response.output_text.delta"));
    assert.ok(sseText.includes("Done."));
    assert.ok(sseText.includes("custom_tool_call"));
    assert.ok(sseText.includes("event: response.completed"));
    assert.equal(calls[0].proposed.provider, "prov-main");
    assert.equal(calls[0].proposed.model, "model-main");
    assert.equal(calls[0].proposed.reasoningEffort, "high");

    // 3. Subagent non-streaming request routes to subagent model
    const res2 = await fetch(`${bridge.baseUrl}/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bridge.token}`,
      },
      body: JSON.stringify({
        model: SUBAGENT_MODEL_SLUG,
        stream: false,
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Sub" }] }],
      }),
    });
    assert.equal(res2.status, 200);
    const json2 = await res2.json();
    assert.equal(json2.status, "completed");
    assert.equal(calls[1].proposed.provider, "prov-sub");
    assert.equal(calls[1].proposed.model, "model-sub");
    assert.equal(calls[1].proposed.reasoningEffort, "low");
  } finally {
    const catPath = bridge.catalogPath;
    await bridge.close();
    assert.equal(fs.existsSync(catPath), false);
  }
});

test("shared host service bridge stores and clears services safely", () => {
  const sentinel = { marker: 1 };
  setSharedHostService("llm", sentinel);
  setSharedHostService("llm", null);
  assert.ok(sentinel.marker === 1);
});
