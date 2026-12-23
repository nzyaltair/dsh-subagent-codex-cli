import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CodexSubagentStore } from "../lib/store.js";

function makeTempStatePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-codex-store-"));
  return { dir, filePath: path.join(dir, "state.json") };
}

test("CodexSubagentStore separates default, new-session draft, and per-session overrides", () => {
  const { dir, filePath } = makeTempStatePath();
  try {
    let clock = 1000;
    const store = new CodexSubagentStore({ filePath, now: () => clock });

    store.setDefault({
      provider: "workbuddy",
      model: "gpt-5.3-codex",
      reasoningEffort: "medium",
      subagentsEnabled: true,
      subagentProvider: "deepseek",
      subagentModel: "deepseek-reasoner",
      subagentReasoningEffort: "low",
    });

    // Unbound new session inherits global default
    assert.deepEqual(store.resolveEffective(""), {
      source: "default",
      config: {
        provider: "workbuddy",
        model: "gpt-5.3-codex",
        reasoningEffort: "medium",
        subagentsEnabled: true,
        subagentProvider: "deepseek",
        subagentModel: "deepseek-reasoner",
        subagentReasoningEffort: "low",
      },
    });

    // Adjusting on new-session screen sets a pending draft without modifying global default
    store.setDraft({ provider: "antigravity-acp", model: "gemini-4-neon", reasoningEffort: "high" });
    assert.equal(store.resolveEffective("").source, "draft");
    assert.equal(store.resolveEffective("").config.provider, "antigravity-acp");
    assert.equal(store.resolveEffective("").config.model, "gemini-4-neon");
    assert.equal(store.getDefault().model, "gpt-5.3-codex");

    // Binding draft to a newly created session snapshots draft and clears it for subsequent new sessions
    assert.equal(store.bindDraftToSessionIfPending("sess-1"), true);
    assert.equal(store.resolveEffective("sess-1").source, "session");
    assert.equal(store.resolveEffective("sess-1").config.provider, "antigravity-acp");
    assert.equal(store.resolveEffective("sess-1").config.model, "gemini-4-neon");
    assert.equal(store.resolveEffective("sess-1").config.reasoningEffort, "high");
    assert.equal(store.resolveEffective("").source, "default");
    assert.equal(store.resolveEffective("sess-2").source, "default");

    // Reloading from disk preserves persisted state
    const reloaded = new CodexSubagentStore({ filePath, now: () => clock });
    assert.equal(reloaded.resolveEffective("sess-1").config.model, "gemini-4-neon");
    assert.equal(reloaded.getDefault().subagentProvider, "deepseek");
    assert.equal(reloaded.getDefault().subagentModel, "deepseek-reasoner");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CodexSubagentStore tracks and clears codexSessionId per DSH session", () => {
  const { dir, filePath } = makeTempStatePath();
  try {
    const store = new CodexSubagentStore({ filePath });
    assert.equal(store.getCodexSessionId("sess-a"), null);
    store.setCodexSessionId("sess-a", "thread-123", "ok");
    assert.equal(store.getCodexSessionId("sess-a"), "thread-123");
    assert.equal(store.getCodexSessionId("sess-b"), null);
    store.clearCodexSessionId("sess-a");
    assert.equal(store.getCodexSessionId("sess-a"), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CodexSubagentStore keeps provider/model pairs atomic and clears codexSessionId on primary route switch", () => {
  const { dir, filePath } = makeTempStatePath();
  try {
    const store = new CodexSubagentStore({ filePath });
    store.setDefault({ provider: "deepseek", model: "deepseek-reasoner" });
    assert.equal(store.getDefault().provider, "deepseek");
    assert.equal(store.getDefault().model, "deepseek-reasoner");

    // Clearing provider also clears model so the pair stays atomic
    store.setDraft({ provider: "" });
    assert.equal(store.getActiveDraft().provider, "");
    assert.equal(store.getActiveDraft().model, "");

    // Switching primary route on an existing session clears its stale codexSessionId
    store.setCodexSessionId("sess-p", "thr-old-1", "ok");
    store.setSessionConfig("sess-p", { reasoningEffort: "high" });
    assert.equal(store.getCodexSessionId("sess-p"), "thr-old-1");
    store.setSessionConfig("sess-p", { provider: "workbuddy", model: "gpt-5.3-codex" });
    assert.equal(store.getCodexSessionId("sess-p"), null);

    // Switching default primary route clears codexSessionId for sessions inheriting default
    store.setCodexSessionId("sess-inherit", "thr-old-2", "ok");
    store.setDefault({ provider: "workbuddy", model: "gpt-5.3-codex" });
    assert.equal(store.getCodexSessionId("sess-inherit"), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CodexSubagentStore persists, deduplicates, resets modelMask and loads legacy state without modelMask", () => {
  const { dir, filePath } = makeTempStatePath();
  try {
    // Legacy state.json without modelMask loads cleanly
    fs.writeFileSync(
      filePath,
      JSON.stringify({ version: 1, default: { provider: "deepseek", model: "deepseek-reasoner" }, sessions: {}, sessionOrder: [] }),
      "utf8",
    );
    const store = new CodexSubagentStore({ filePath });
    assert.deepEqual(store.getModelMask(), { hiddenProviders: [], hiddenModels: [] });

    // Set, deduplicate, and sanitize invalid entries
    store.setModelMask({
      hiddenProviders: ["deepseek", "deepseek", " ", 123],
      hiddenModels: [
        { provider: "workbuddy", model: "gpt-5.3-codex" },
        { provider: "workbuddy", model: "gpt-5.3-codex" },
        { provider: "", model: "ignored" },
        null,
      ],
    });
    assert.deepEqual(store.getModelMask(), {
      hiddenProviders: ["deepseek"],
      hiddenModels: [{ provider: "workbuddy", model: "gpt-5.3-codex" }],
    });

    // Partial patch keeps untouched field
    store.setModelMask({ hiddenProviders: ["deepseek", "antigravity-acp"] });
    assert.deepEqual(store.getModelMask(), {
      hiddenProviders: ["deepseek", "antigravity-acp"],
      hiddenModels: [{ provider: "workbuddy", model: "gpt-5.3-codex" }],
    });

    // Reload from disk
    const reloaded = new CodexSubagentStore({ filePath });
    assert.deepEqual(reloaded.getModelMask(), {
      hiddenProviders: ["deepseek", "antigravity-acp"],
      hiddenModels: [{ provider: "workbuddy", model: "gpt-5.3-codex" }],
    });

    // Reset clears everything
    reloaded.resetModelMask();
    assert.deepEqual(reloaded.getModelMask(), { hiddenProviders: [], hiddenModels: [] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
