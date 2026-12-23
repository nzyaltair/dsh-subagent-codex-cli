// DSH host runtime for dsh-subagent-codex-cli:
// - Bridges host-level DSH services (llm, agentDefaultModel) for isolated preset fibers
// - Authenticated HTTP API (/api/codex-subagent/state) exposing DSH's model catalog & config state
// - Session creation / turn hooks to bind pending new-session draft config
// - Dynamic system prompt section summarizing active Codex CLI config for this preset
import { probeCodexVersion, resolveCodexBinary } from "./codex-discovery.js";
import {
  buildDshModelCatalog,
  getSharedHostService,
  resolveEffectiveRoute,
  resolveHostService,
  setSharedHostService,
} from "./dsh-models.js";
import { admitHostRequest, readBody, readService, sameOrigin, sendJson } from "./host-auth.js";
import { getSharedStore, isSafeSessionId, PRESET_ID } from "./store.js";

export const API_PATH = "/api/codex-subagent/state";
export const CLIENT_HEADER = "x-codex-subagent-client";
export const name = "dsh-subagent-codex-cli-host";
export const inject = [];

function buildHealth(pluginConfig = {}) {
  const binary = resolveCodexBinary({ configuredPath: pluginConfig?.codexBin });
  const version = binary.found ? probeCodexVersion(binary.path) : null;
  return {
    binary: {
      found: binary.found,
      path: binary.path,
      source: binary.source,
      version,
      error: binary.error || null,
    },
  };
}

function sessionPresetOf(ctx, rootCtx, promptCtx) {
  const agent = promptCtx?.agent;
  const session = agent?.session;
  const registry = resolveHostService(ctx, "agentPresets", undefined, rootCtx);
  if (registry && agent?.ctx && typeof registry.composedPreset === "function") {
    try {
      const id = registry.composedPreset(agent.ctx);
      if (typeof id === "string" && id) return id;
    } catch {}
  }
  if (registry && session && typeof registry.presetForSession === "function") {
    try {
      const id = registry.presetForSession(session);
      if (typeof id === "string" && id) return id;
    } catch {}
  }
  const h = session?.header;
  return typeof h?.agentPreset === "string" ? h.agentPreset : "";
}

function resolvePresetInfo(ctx, deps, sessionId) {
  const registry = resolveHostService(ctx, "agentPresets", deps.agentPresets, deps.rootCtx);
  const agents = resolveHostService(ctx, "agents", deps.agents, deps.rootCtx);
  let defaultPreset = null;
  if (registry && typeof registry.defaultId === "string" && registry.defaultId) {
    defaultPreset = registry.defaultId;
  }
  let sessionPreset = null;
  if (sessionId && agents && typeof agents.get === "function") {
    try {
      const agent = agents.get(sessionId);
      if (agent) {
        if (registry && agent.ctx && typeof registry.composedPreset === "function") {
          const composed = registry.composedPreset(agent.ctx);
          if (typeof composed === "string" && composed) sessionPreset = composed;
        }
        if (!sessionPreset && typeof agent.session?.header?.agentPreset === "string" && agent.session.header.agentPreset) {
          sessionPreset = agent.session.header.agentPreset;
        }
      }
    } catch {}
  }
  return { sessionPreset, defaultPreset };
}

function readDefaultSelection(ctx, rootCtx) {
  const svc = resolveHostService(ctx, "agentDefaultModel", undefined, rootCtx);
  if (svc && typeof svc.currentSelection === "function") {
    try {
      const sel = svc.currentSelection();
      if (sel && typeof sel.provider === "string" && sel.provider && typeof sel.model === "string" && sel.model) {
        return { provider: sel.provider, model: sel.model };
      }
    } catch {}
  }
  return null;
}

function formatEffectiveReminder(config, defaultSelection = null) {
  const primaryLabel = config.provider && config.model
    ? `${config.provider}/${config.model}`
    : (defaultSelection?.provider && defaultSelection?.model
      ? `${defaultSelection.provider}/${defaultSelection.model} (DSH default)`
      : "DSH default model");
  const primaryEffort = config.reasoningEffort || "model default";
  const subModelLabel = config.subagentProvider && config.subagentModel
    ? `${config.subagentProvider}/${config.subagentModel}`
    : "inherit primary";
  const subEffortLabel = config.subagentReasoningEffort || config.reasoningEffort || "model default";
  const subPart = config.subagentsEnabled === false
    ? "disabled (--no-subagents)"
    : `enabled (model=${subModelLabel}, reasoning_effort=${subEffortLabel})`;

  return [
    "ACTIVE CODEX CLI SUBAGENT SETTINGS (managed by the user via DSH controls; bridged automatically via DSH LLM runtime):",
    `- Primary Codex agent: model=${primaryLabel}, reasoning_effort=${primaryEffort}`,
    `- Codex subagents: ${subPart}`,
  ].join("\n");
}

export function createStateHandler(ctx, pluginConfig = {}, deps = {}) {
  const store = deps.store || getSharedStore();
  let cachedEnv = null;
  let cachedEnvAt = 0;
  let cachedCatalog = null;
  let cachedCatalogAt = 0;

  const healthFn = deps.buildHealth || deps.buildHealthAndCatalog || buildHealth;
  const buildCatalogFn = deps.buildDshModelCatalog || buildDshModelCatalog;

  const getEnvInfo = (refresh = false) => {
    const now = Date.now();
    if (!refresh && cachedEnv && now - cachedEnvAt < 15_000) {
      return cachedEnv;
    }
    cachedEnv = healthFn(pluginConfig, { refresh });
    cachedEnvAt = now;
    return cachedEnv;
  };

  const getDshCatalog = async (refresh = false) => {
    const now = Date.now();
    if (!refresh && cachedCatalog && now - cachedCatalogAt < 15_000) {
      return cachedCatalog;
    }
    cachedCatalog = await buildCatalogFn(ctx, deps);
    cachedCatalogAt = now;
    return cachedCatalog;
  };

  const makePayload = async (sessionId, refresh = false) => {
    const sid = isSafeSessionId(sessionId) ? sessionId : "";
    const envInfo = getEnvInfo(refresh);
    const dshCatalog = await getDshCatalog(refresh);
    const { config: effective, source } = store.resolveEffective(sid);
    const routeRes = resolveEffectiveRoute(effective, dshCatalog);
    const { sessionPreset, defaultPreset } = resolvePresetInfo(ctx, deps, sid);
    return {
      ok: true,
      presetId: PRESET_ID,
      sessionId: sid,
      sessionPreset,
      defaultPreset,
      source,
      effective,
      default: store.getDefault(),
      modelMask: store.getModelMask(),
      draft: store.getActiveDraft(),
      codexSessionId: sid ? store.getCodexSessionId(sid) : null,
      liveStatus: sid ? store.getLiveStatus(sid) : null,
      binary: envInfo?.binary || { found: false, path: null, source: null, version: null, error: null },
      dshCatalog,
      resolved: routeRes.ok
        ? { ok: true, primary: routeRes.primary, subagent: routeRes.subagent }
        : { ok: false, code: routeRes.code, error: routeRes.error },
    };
  };

  return async (req, res, peer) => {
    const reject = (status, message) => sendJson(res, status, { ok: false, message });
    const auth = admitHostRequest(ctx, req, peer);
    if (!auth.ok) return reject(auth.status, auth.message);

    const method = String(req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "POST") {
      return reject(405, "method not allowed");
    }
    if (!sameOrigin(req, method) || req.headers?.[CLIENT_HEADER] !== "1") {
      return reject(403, "forbidden");
    }

    let url;
    try {
      url = new URL(req.url || API_PATH, "http://localhost");
    } catch {
      return reject(400, "invalid url");
    }

    if (method === "GET") {
      const sid = url.searchParams.get("session") || "";
      const refresh = url.searchParams.get("refresh") === "1";
      return sendJson(res, 200, await makePayload(sid, refresh));
    }

    const bodyRes = await readBody(req);
    if (!bodyRes.ok) {
      return reject(bodyRes.tooLarge ? 413 : 400, bodyRes.tooLarge ? "payload too large" : "invalid body");
    }

    let payload;
    try {
      payload = bodyRes.text ? JSON.parse(bodyRes.text) : {};
    } catch {
      return reject(400, "invalid json");
    }
    if (!payload || typeof payload !== "object") {
      return reject(400, "invalid payload");
    }

    const sid = isSafeSessionId(payload.session) ? payload.session : "";
    const scope = payload.scope === "default" || payload.scope === "session" || payload.scope === "draft"
      ? payload.scope
      : (sid ? "session" : "draft");
    const refresh = payload.refreshCatalog === true;

    if (payload.resetCodexThread === true && sid) {
      store.clearCodexSessionId(sid);
    }

    if (payload.resetModelMask === true) {
      store.resetModelMask();
    } else if (payload.modelMask && typeof payload.modelMask === "object") {
      store.setModelMask(payload.modelMask);
    }

    if (payload.resetSession === true) {
      if (sid) store.resetSessionConfig(sid);
      else store.clearDraft();
    } else if (payload.patch && typeof payload.patch === "object") {
      if (scope === "default") {
        store.setDefault(payload.patch);
      } else if (scope === "session" && sid) {
        store.setSessionConfig(sid, payload.patch);
      } else {
        store.setDraft(payload.patch);
      }
    }

    if (payload.saveAsDefault === true) {
      const { config } = store.resolveEffective(sid);
      store.setDefault(config);
      if (!sid) store.clearDraft();
    }

    return sendJson(res, 200, await makePayload(sid, refresh));
  };
}

export function apply(ctx, config = {}) {
  const store = getSharedStore();

  // 0. Bridge host-level llm & agentDefaultModel services so isolated preset fibers (codex-tool.js) can call ctx.llm directly
  const bridgeService = (serviceName) => {
    const bind = (targetCtx) => {
      const svc = readService(targetCtx, serviceName);
      if (!svc) return;
      setSharedHostService(serviceName, svc);
      if (typeof targetCtx.effect === "function") {
        targetCtx.effect(() => () => {
          if (getSharedHostService(serviceName) === svc) {
            setSharedHostService(serviceName, null);
          }
        }, `codex-subagent: bridge ${serviceName}`);
      }
    };
    bind(ctx);
    if (typeof ctx.inject === "function") {
      try {
        ctx.inject([serviceName], bind);
      } catch {}
    }
  };
  bridgeService("llm");
  bridgeService("agentDefaultModel");
  bridgeService("agentPresets");
  bridgeService("agents");

  // 1. Register HTTP API when webServer service is present
  const mountHttp = (targetCtx) => {
    const webServer = readService(targetCtx, "webServer");
    if (!webServer || typeof webServer.register !== "function") return;
    const handler = createStateHandler(targetCtx, config, { store, rootCtx: ctx });
    const dispose = webServer.register({
      kind: "exact",
      auth: "required",
      path: API_PATH,
      handler,
    });
    if (typeof targetCtx.effect === "function") {
      targetCtx.effect(() => () => {
        if (typeof dispose === "function") dispose();
      }, "codex-subagent: http state route");
    }
  };

  if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], mountHttp);
  } else {
    mountHttp(ctx);
  }

  // 2. Bind pending new-session draft to newly created DSH sessions
  const tryBindFromSession = (sessionLike) => {
    const sid = sessionLike?.id ?? sessionLike?.session?.id;
    if (isSafeSessionId(sid)) {
      store.bindDraftToSessionIfPending(sid);
    }
  };

  if (typeof ctx.on === "function") {
    for (const evtName of ["session/created", "agent/created", "turn/start"]) {
      try {
        ctx.on(evtName, (arg1) => {
          tryBindFromSession(arg1);
        });
      } catch {}
    }
  }

  // 3. Inject lightweight active Codex configuration reminder only for sessions using our preset
  const attachSystemPrompt = (targetCtx) => {
    const sp = readService(targetCtx, "systemPrompt");
    if (!sp || typeof sp.section !== "function") return;
    const dispose = sp.section({
      name: "codex-subagent:active-config",
      order: 10220,
      text: (promptCtx) => {
        const session = promptCtx?.agent?.session;
        if (!session) return "";
        if (sessionPresetOf(targetCtx, ctx, promptCtx) !== PRESET_ID) return "";
        const sid = session.id;
        if (isSafeSessionId(sid)) store.bindDraftToSessionIfPending(sid);
        const { config: eff } = store.resolveEffective(sid);
        const defaultSelection = readDefaultSelection(targetCtx, ctx);
        return formatEffectiveReminder(eff, defaultSelection);
      },
    });
    if (typeof targetCtx.effect === "function") {
      targetCtx.effect(() => () => {
        if (typeof dispose === "function") dispose();
      }, "codex-subagent: prompt reminder");
    }
  };

  if (typeof ctx.inject === "function") {
    ctx.inject(["systemPrompt"], attachSystemPrompt);
  } else {
    attachSystemPrompt(ctx);
  }
}

export default { name, inject, apply };
