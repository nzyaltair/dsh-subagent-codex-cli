import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createStateHandler, CLIENT_HEADER } from "../lib/host.js";
import { createCodexToolDefinition, renderCodexResult } from "../lib/codex-tool.js";
import { CodexSubagentStore } from "../lib/store.js";

const MOCK_DSH_CATALOG = {
  groups: [
    {
      id: "deepseek",
      name: "DeepSeek",
      models: [
        {
          id: "deepseek-reasoner",
          name: "DeepSeek R1",
          reasoning: { efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }] },
        },
      ],
    },
    {
      id: "workbuddy",
      name: "WorkBuddy",
      models: [
        {
          id: "gpt-5.3-codex",
          name: "GPT-5.3 Codex",
          reasoning: { efforts: [{ id: "medium", name: "Medium" }, { id: "xhigh", name: "XHigh" }] },
        },
      ],
    },
  ],
  defaultSelection: { provider: "deepseek", model: "deepseek-reasoner" },
  failures: [],
  updatedAt: "2026-12-22T00:00:00.000Z",
};

function makeReq({ method = "GET", url = "/api/codex-subagent/state", headers = {}, body = null } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { host: "127.0.0.1:3000", [CLIENT_HEADER]: "1", ...headers };
  req.complete = true;
  if (body === null) {
    req.readableEnded = true;
  } else {
    req.readableEnded = false;
    process.nextTick(() => {
      req.emit("data", Buffer.from(body, "utf8"));
      req.emit("end");
    });
  }
  return req;
}

function makeRes() {
  const res = {
    status: 0,
    headers: {},
    bodyText: "",
    writeHead(status, headers) {
      res.status = status;
      res.headers = headers || {};
    },
    end(text = "") {
      res.bodyText = text;
    },
  };
  return res;
}

test("HTTP state handler enforces owner auth, serves dshCatalog & resolved routes, and updates draft", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-codex-http-"));
  try {
    const store = new CodexSubagentStore({ filePath: path.join(dir, "state.json") });
    const handler = createStateHandler({}, {}, {
      store,
      buildHealth: () => ({
        binary: { found: true, path: "C:\\codex.exe", source: "PATH", version: "codex-cli 0.179.0", error: null },
      }),
      buildDshModelCatalog: async () => MOCK_DSH_CATALOG,
      agentPresets: {
        defaultId: "standard",
        composedPreset: (agentCtx) => agentCtx?.presetId,
      },
      agents: {
        get: (sid) => (sid === "sess-codex" ? { ctx: { presetId: "codex-cli-subagent" } } : undefined),
      },
    });

    // Rejects non-owner
    const res403 = makeRes();
    await handler(makeReq(), res403, { principal: { kind: "guest" } });
    assert.equal(res403.status, 403);

    // Rejects missing client header
    const resNoHdr = makeRes();
    await handler(makeReq({ headers: { [CLIENT_HEADER]: "" } }), resNoHdr, { principal: { kind: "owner" } });
    assert.equal(resNoHdr.status, 403);

    // POST new-session draft update
    const resPost = makeRes();
    await handler(
      makeReq({
        method: "POST",
        body: JSON.stringify({
          scope: "draft",
          patch: {
            provider: "workbuddy",
            model: "gpt-5.3-codex",
            reasoningEffort: "xhigh",
            subagentsEnabled: true,
            subagentProvider: "deepseek",
            subagentModel: "deepseek-reasoner",
            subagentReasoningEffort: "low",
          },
        }),
      }),
      resPost,
      { principal: { kind: "owner" } },
    );
    assert.equal(resPost.status, 200);
    const body = JSON.parse(resPost.bodyText);
    assert.equal(body.ok, true);
    assert.equal(body.source, "draft");
    assert.equal(body.effective.provider, "workbuddy");
    assert.equal(body.effective.model, "gpt-5.3-codex");
    assert.equal(body.effective.subagentProvider, "deepseek");
    assert.equal(body.effective.subagentModel, "deepseek-reasoner");
    assert.equal(body.dshCatalog.groups.length, 2);
    assert.equal(body.resolved.ok, true);
    assert.equal(body.resolved.primary.provider, "workbuddy");
    assert.equal(body.resolved.subagent.provider, "deepseek");
    assert.deepEqual(body.modelMask, { hiddenProviders: [], hiddenModels: [] });

    // POST modelMask update: dshCatalog remains full and resolved route is NOT blocked
    const resMask = makeRes();
    await handler(
      makeReq({
        method: "POST",
        body: JSON.stringify({
          modelMask: {
            hiddenProviders: ["deepseek"],
            hiddenModels: [{ provider: "workbuddy", model: "gpt-5.3-codex" }],
          },
        }),
      }),
      resMask,
      { principal: { kind: "owner" } },
    );
    assert.equal(resMask.status, 200);
    const maskBody = JSON.parse(resMask.bodyText);
    assert.deepEqual(maskBody.modelMask, {
      hiddenProviders: ["deepseek"],
      hiddenModels: [{ provider: "workbuddy", model: "gpt-5.3-codex" }],
    });
    assert.equal(maskBody.dshCatalog.groups.length, 2);
    assert.equal(maskBody.resolved.ok, true);

    // POST resetModelMask clears mask
    const resResetMask = makeRes();
    await handler(
      makeReq({ method: "POST", body: JSON.stringify({ resetModelMask: true }) }),
      resResetMask,
      { principal: { kind: "owner" } },
    );
    assert.equal(resResetMask.status, 200);
    assert.deepEqual(JSON.parse(resResetMask.bodyText).modelMask, { hiddenProviders: [], hiddenModels: [] });

    // GET returns sessionPreset (composedPreset) and defaultPreset
    const resCodexSess = makeRes();
    await handler(makeReq({ url: "/api/codex-subagent/state?session=sess-codex" }), resCodexSess, { principal: { kind: "owner" } });
    assert.equal(resCodexSess.status, 200);
    const codexSessBody = JSON.parse(resCodexSess.bodyText);
    assert.equal(codexSessBody.sessionPreset, "codex-cli-subagent");
    assert.equal(codexSessBody.defaultPreset, "standard");

    const resOtherSess = makeRes();
    await handler(makeReq({ url: "/api/codex-subagent/state?session=sess-other" }), resOtherSess, { principal: { kind: "owner" } });
    assert.equal(resOtherSess.status, 200);
    const otherSessBody = JSON.parse(resOtherSess.bodyText);
    assert.equal(otherSessBody.sessionPreset, null);
    assert.equal(otherSessBody.defaultPreset, "standard");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("codex_subagent tool binds draft, starts and closes llm-bridge, and renders resolved routes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-codex-tool-"));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-codex-ws-"));
  try {
    const store = new CodexSubagentStore({ filePath: path.join(dir, "state.json") });
    store.setDraft({
      provider: "workbuddy",
      model: "gpt-5.3-codex",
      reasoningEffort: "xhigh",
      subagentsEnabled: true,
      subagentProvider: "deepseek",
      subagentModel: "deepseek-reasoner",
      subagentReasoningEffort: "low",
    });

    let capturedRunArgs = null;
    let bridgeClosed = false;
    let capturedBridgeRoutes = null;
    const tool = createCodexToolDefinition({}, {}, {
      store,
      resolveCodexBinary: () => ({ found: true, path: "C:\\codex.exe", source: "PATH" }),
      buildDshModelCatalog: async () => MOCK_DSH_CATALOG,
      startLlmBridge: async ({ routes }) => {
        capturedBridgeRoutes = routes;
        return {
          baseUrl: "http://127.0.0.1:45678/v1",
          token: "tok-ephemeral",
          envKey: "DSH_CODEX_BRIDGE_TOKEN",
          catalogPath: "C:\\Temp\\bridge-cat.json",
          primarySlug: "dsh-primary",
          subagentSlug: "dsh-subagent",
          close: async () => { bridgeClosed = true; },
        };
      },
      runCodexTask: async (opts) => {
        capturedRunArgs = opts;
        return {
          ok: true,
          code: "OK",
          exitCode: 0,
          error: null,
          codexSessionId: "codex-thr-999",
          isResume: false,
          sandboxMode: "workspace-write",
          durationMs: 1200,
          effectiveConfig: opts.config,
          commands: [],
          files: ["index.js"],
          subagents: [],
          message: "Implemented feature X.",
        };
      },
    });

    const out = await tool.execute(
      { prompt: "Implement feature X", mode: "write" },
      { agent: { session: { id: "dsh-sess-1", header: { cwd: workspace } } } },
    );

    // DSH requires every registered tool to declare a valid output schema.
    assert.equal(typeof tool.output.render, "function");
    assert.deepEqual(tool.output.schema, {});
    assert.equal(tool.parameters.type, "object");
    assert.deepEqual(tool.output.render({}, out), [{ type: "text", text: renderCodexResult(out) }]);

    assert.equal(out.ok, true);
    assert.equal(bridgeClosed, true);
    assert.equal(capturedBridgeRoutes.primary.provider, "workbuddy");
    assert.equal(capturedBridgeRoutes.primary.model, "gpt-5.3-codex");
    assert.equal(capturedBridgeRoutes.subagent.provider, "deepseek");
    assert.equal(capturedBridgeRoutes.subagent.model, "deepseek-reasoner");
    assert.equal(capturedRunArgs.bridgeConfig.baseUrl, "http://127.0.0.1:45678/v1");
    assert.equal(capturedRunArgs.extraEnv.DSH_CODEX_BRIDGE_TOKEN, "tok-ephemeral");
    assert.deepEqual(capturedRunArgs.subagentDisplay, { model: "deepseek-reasoner", reasoningEffort: "low" });
    assert.equal(store.getCodexSessionId("dsh-sess-1"), "codex-thr-999");

    const rendered = renderCodexResult(out);
    assert.ok(rendered.includes("workbuddy/gpt-5.3-codex (xhigh)"));
    assert.ok(rendered.includes("deepseek/deepseek-reasoner (low)"));
    assert.ok(rendered.includes("Implemented feature X."));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("codex_subagent defaults one-shot read-only to ephemeral, validates images, and renders structured details", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-codex-tool-ephem-"));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-codex-ws-ephem-"));
  const imgFile = path.join(workspace, "bug.png");
  fs.writeFileSync(imgFile, "png-bytes");
  try {
    const store = new CodexSubagentStore({ filePath: path.join(dir, "state.json") });
    let capturedOpts = null;
    const tool = createCodexToolDefinition({}, {}, {
      store,
      resolveCodexBinary: () => ({ found: true, path: "C:\\codex.exe", source: "PATH" }),
      runCodexTask: async (opts) => {
        capturedOpts = opts;
        return {
          ok: true,
          code: "OK",
          exitCode: 0,
          error: null,
          codexSessionId: null,
          isResume: false,
          ephemeral: opts.ephemeral,
          sandboxMode: "read-only",
          durationMs: 400,
          effectiveConfig: opts.config,
          commands: [],
          files: [],
          subagents: ["reviewer"],
          subagentDetails: [
            { id: "s1", name: "reviewer", role: "review", model: "gpt-5.5", effort: "low", status: "completed", lastAction: "read" },
          ],
          message: "Looks clean.",
        };
      },
    });

    // Invalid image returns structured CODEX_INVALID_IMAGE without invoking runner
    const badImg = await tool.execute(
      { prompt: "inspect screenshot", mode: "read-only", images: ["nope.png"] },
      { agent: { session: { id: "dsh-ro-1", header: { cwd: workspace } } } },
    );
    assert.equal(badImg.ok, false);
    assert.equal(badImg.code, "CODEX_INVALID_IMAGE");
    assert.equal(capturedOpts, null);

    // One-shot read-only with valid image defaults ephemeral=true and does not persist codexSessionId
    const okRo = await tool.execute(
      { prompt: "review ui", mode: "read-only", images: ["bug.png"] },
      { agent: { session: { id: "dsh-ro-1", header: { cwd: workspace } } } },
    );
    assert.equal(okRo.ok, true);
    assert.equal(capturedOpts.ephemeral, true);
    assert.deepEqual(capturedOpts.images, [imgFile]);
    assert.equal(store.getCodexSessionId("dsh-ro-1"), null);

    const rendered = renderCodexResult(okRo);
    assert.ok(rendered.includes("codex_session: (ephemeral)"));
    assert.ok(rendered.includes("subagents (1): reviewer [completed, gpt-5.5/low, read]"));

    const rateLimitRendered = renderCodexResult({
      ok: false,
      code: "CODEX_RATE_LIMITED",
      sandboxMode: "workspace-write",
      durationMs: 1000,
      error: "429 usage limit",
      failureMeta: {
        category: "rate_limited",
        retryable: false,
        limitWindow: "5h",
        resetAt: "2026-12-23T15:00:00.000Z",
        retryAfterSec: 1800,
      },
    });
    assert.ok(rateLimitRendered.includes("failure_hint: rate_limited (window=5h, resets_at=2026-12-23T15:00:00.000Z, retry_after=1800s)"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("client.js registers slots cleanly and exposes DSH route helpers", () => {
  const clientSrc = fs.readFileSync(path.resolve("lib/client.js"), "utf8");
  let registeredModule = null;
  const fakeWindow = {
    __ModuleLoader__: {
      load(def) {
        registeredModule = def.factory((id) => {
          if (id === "react") {
            return {
              Fragment: Symbol.for("react.fragment"),
              createElement: () => null,
              useState: (v) => [v, () => {}],
              useEffect: () => {},
              useRef: (v) => ({ current: v }),
            };
          }
          throw new Error("unexpected require: " + id);
        });
      },
    },
  };

  const fn = new Function("window", clientSrc);
  fn(fakeWindow);

  assert.ok(registeredModule);
  assert.deepEqual(registeredModule.inject, ["slots"]);

  const registeredSlots = [];
  const fakeCtx = {
    slots: {
      inject(_slotName, factory) {
        factory();
      },
      register(meta) {
        registeredSlots.push(meta.name + ":" + meta.id);
        return () => {};
      },
    },
  };
  registeredModule.apply(fakeCtx);
  assert.deepEqual(registeredSlots, [
    "conversation.input.left:codex-subagent-entry",
    "shell.overlay:codex-subagent-panel",
    "settings.section:codex-subagent",
  ]);

  const encoded = registeredModule.__encodeRoute("workbuddy", "gpt-5.3-codex");
  assert.deepEqual(registeredModule.__decodeRoute(encoded), { provider: "workbuddy", model: "gpt-5.3-codex" });
  assert.deepEqual(registeredModule.__decodeRoute(""), { provider: "", model: "" });

  assert.deepEqual(
    registeredModule.__effortsForRoute("workbuddy", "gpt-5.3-codex", MOCK_DSH_CATALOG).map((e) => e.id),
    ["medium", "xhigh"],
  );

  assert.equal(
    registeredModule.__shortButtonText(
      {
        effective: {
          provider: "workbuddy",
          model: "gpt-5.3-codex",
          reasoningEffort: "xhigh",
          subagentsEnabled: true,
          subagentProvider: "deepseek",
          subagentModel: "deepseek-reasoner",
          subagentReasoningEffort: "low",
        },
      },
      MOCK_DSH_CATALOG,
    ),
    "Codex: GPT-5.3 Codex·xhigh + DeepSeek R1",
  );
  assert.equal(
    registeredModule.__shortButtonText(
      { liveStatus: { running: true, activeSubagentsCount: 2 } },
      MOCK_DSH_CATALOG,
    ),
    "Codex 运行中 (2 子代理)",
  );

  // Switching primary model resets incompatible reasoningEffort
  const patch1 = registeredModule.__buildPrimaryChangePatch(
    { provider: "workbuddy", model: "gpt-5.3-codex", reasoningEffort: "xhigh", subagentProvider: "", subagentModel: "", subagentReasoningEffort: "xhigh" },
    "deepseek",
    "deepseek-reasoner",
    MOCK_DSH_CATALOG,
  );
  assert.deepEqual(patch1, {
    provider: "deepseek",
    model: "deepseek-reasoner",
    reasoningEffort: "",
    subagentReasoningEffort: "",
  });

  // Model mask filtering and provider/model toggling (including un-hiding 1 model from a hidden provider)
  const multiCatalog = {
    groups: [
      { id: "deepseek", name: "DeepSeek", models: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] },
      { id: "workbuddy", name: "WorkBuddy", models: [{ id: "gpt-5.3-codex" }] },
    ],
    defaultSelection: { provider: "deepseek", model: "deepseek-reasoner" },
  };
  let mask = { hiddenProviders: [], hiddenModels: [] };
  mask = registeredModule.__toggleProviderMask(mask, "deepseek", true);
  assert.equal(registeredModule.__isProviderHidden("deepseek", mask), true);
  assert.equal(registeredModule.__isModelHidden("deepseek", "deepseek-chat", mask), true);
  assert.deepEqual(
    registeredModule.__filterCatalogByMask(multiCatalog, mask).groups.map((g) => g.id),
    ["workbuddy"],
  );

  // Unhiding one model inside a hidden provider expands the provider mask to hide only the sibling models
  mask = registeredModule.__toggleModelMask(mask, "deepseek", "deepseek-reasoner", false, multiCatalog);
  assert.equal(registeredModule.__isProviderHidden("deepseek", mask), false);
  assert.equal(registeredModule.__isModelHidden("deepseek", "deepseek-reasoner", mask), false);
  assert.equal(registeredModule.__isModelHidden("deepseek", "deepseek-chat", mask), true);
  const filteredAfter = registeredModule.__filterCatalogByMask(multiCatalog, mask);
  assert.deepEqual(filteredAfter.groups[0].models.map((m) => m.id), ["deepseek-reasoner"]);

  // Hiding the sole model of workbuddy omits the empty optgroup
  mask = registeredModule.__toggleModelMask(mask, "workbuddy", "gpt-5.3-codex", true, multiCatalog);
  assert.deepEqual(
    registeredModule.__filterCatalogByMask(multiCatalog, mask).groups.map((g) => g.id),
    ["deepseek"],
  );

  // Re-enabling deepseek provider clears its individual hidden models
  mask = registeredModule.__toggleProviderMask(mask, "deepseek", false);
  assert.equal(registeredModule.__isModelHidden("deepseek", "deepseek-chat", mask), false);

  // Preset visibility gating: button only shows when codex-cli-subagent preset is active
  const isPresetActive = registeredModule.__resolveIsPresetActive;
  assert.equal(isPresetActive({ recordedPreset: "standard", sessionPreset: "codex-cli-subagent", defaultPreset: "codex-cli-subagent", isBlank: false, hasSession: true }), false);
  assert.equal(isPresetActive({ recordedPreset: "codex-cli-subagent", sessionPreset: "", defaultPreset: "standard", isBlank: false, hasSession: true }), true);
  assert.equal(isPresetActive({ recordedPreset: "", sessionPreset: "codex-cli-subagent", defaultPreset: "standard", isBlank: true, hasSession: true }), true);
  assert.equal(isPresetActive({ recordedPreset: "", sessionPreset: "standard", defaultPreset: "codex-cli-subagent", isBlank: true, hasSession: true }), false);
  assert.equal(isPresetActive({ recordedPreset: "", sessionPreset: "", defaultPreset: "codex-cli-subagent", isBlank: true, hasSession: true }), true);
  assert.equal(isPresetActive({ recordedPreset: "", sessionPreset: "", defaultPreset: "standard", isBlank: true, hasSession: true }), false);
  assert.equal(isPresetActive({ recordedPreset: "", sessionPreset: "", defaultPreset: "codex-cli-subagent", isBlank: false, hasSession: true }), false);
});
