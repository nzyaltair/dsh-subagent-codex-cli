// Direct read-only adapter to DSH's own LlmRuntime (ctx.llm) and agentDefaultModel.
// Enumerates EVERY provider and model configured in DSH (DeepSeek, WorkBuddy, Antigravity ACP, custom OpenAI, etc.)
// without duplicating API keys or scraping local Codex model caches.
import { readService } from "./host-auth.js";

const SHARED_SERVICES_KEY = Symbol.for("dsh-subagent-codex-cli.hostServices.v1");
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function getSharedServiceBucket() {
  if (!globalThis[SHARED_SERVICES_KEY]) {
    globalThis[SHARED_SERVICES_KEY] = Object.create(null);
  }
  return globalThis[SHARED_SERVICES_KEY];
}

export function setSharedHostService(name, service) {
  if (typeof name !== "string" || !name || UNSAFE_KEYS.has(name)) return;
  const bucket = getSharedServiceBucket();
  if (service === undefined || service === null) {
    delete bucket[name];
  } else {
    bucket[name] = service;
  }
}

export function getSharedHostService(name) {
  if (typeof name !== "string" || !name || UNSAFE_KEYS.has(name)) return undefined;
  return getSharedServiceBucket()[name];
}

export function resolveHostService(ctx, name, explicit, rootCtx) {
  if (explicit !== undefined) return explicit;
  const fromCtx = readService(ctx, name);
  if (fromCtx !== undefined) return fromCtx;
  if (rootCtx && rootCtx !== ctx) {
    const fromRoot = readService(rootCtx, name);
    if (fromRoot !== undefined) return fromRoot;
  }
  return getSharedHostService(name);
}

function normalizeReasoning(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const rawEfforts = Array.isArray(raw.efforts) ? raw.efforts : [];
  const seen = new Set();
  const efforts = [];
  for (const item of rawEfforts) {
    if (!item) continue;
    const id = typeof item === "string" ? item.trim() : String(item.id ?? item.effort ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof item === "object" && typeof item.name === "string" && item.name.trim()
      ? item.name.trim()
      : id;
    const description = typeof item === "object" && typeof item.description === "string"
      ? item.description.trim()
      : "";
    efforts.push(description ? { id, name, description } : { id, name });
  }
  if (efforts.length === 0) return undefined;
  const defaultEffort = typeof raw.defaultEffort === "string" && raw.defaultEffort.trim()
    ? raw.defaultEffort.trim()
    : undefined;
  return defaultEffort ? { efforts, defaultEffort } : { efforts };
}

export async function buildDshModelCatalog(ctx, deps = {}) {
  const llm = resolveHostService(ctx, "llm", deps.llm, deps.rootCtx);
  const defaultModelSvc = resolveHostService(ctx, "agentDefaultModel", deps.agentDefaultModel, deps.rootCtx);

  let defaultSelection = null;
  if (defaultModelSvc && typeof defaultModelSvc.currentSelection === "function") {
    try {
      const sel = defaultModelSvc.currentSelection();
      if (sel && typeof sel.provider === "string" && sel.provider && typeof sel.model === "string" && sel.model) {
        defaultSelection = { provider: sel.provider, model: sel.model };
      }
    } catch {}
  }

  if (!llm || typeof llm.listProviders !== "function" || typeof llm.listModels !== "function") {
    return {
      groups: [],
      defaultSelection,
      failures: [],
      updatedAt: new Date().toISOString(),
    };
  }

  let providers = [];
  try {
    const listed = llm.listProviders();
    if (Array.isArray(listed)) providers = listed;
  } catch {
    providers = [];
  }

  const results = await Promise.all(
    providers.map(async (provider) => {
      if (!provider || typeof provider.id !== "string" || !provider.id) return null;
      const providerId = provider.id;
      const providerName = typeof provider.name === "string" && provider.name.trim()
        ? provider.name.trim()
        : providerId;
      try {
        const rawModels = await llm.listModels(providerId);
        const list = Array.isArray(rawModels) ? rawModels : [];
        const entries = await Promise.all(
          list.map(async (m) => {
            if (!m || typeof m.id !== "string" || !m.id) return null;
            let reasoning;
            if (typeof llm.resolveModelInfo === "function") {
              try {
                const resolved = await llm.resolveModelInfo(providerId, m.id);
                reasoning = normalizeReasoning(resolved?.reasoning);
              } catch {}
            }
            if (!reasoning && m.reasoning) {
              reasoning = normalizeReasoning(m.reasoning);
            }
            const entry = {
              id: m.id,
              name: typeof m.name === "string" && m.name.trim() ? m.name.trim() : m.id,
            };
            if (typeof m.description === "string" && m.description.trim()) entry.description = m.description.trim();
            if (typeof m.badge === "string" && m.badge.trim()) entry.badge = m.badge.trim();
            if (reasoning) entry.reasoning = reasoning;
            return entry;
          }),
        );
        const cleanModels = entries.filter(Boolean);
        return {
          kind: "group",
          group: {
            id: providerId,
            name: providerName,
            models: cleanModels,
          },
        };
      } catch (err) {
        return {
          kind: "failure",
          failure: {
            id: providerId,
            name: providerName,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }),
  );

  const groups = results
    .filter((r) => r && r.kind === "group" && r.group.models.length > 0)
    .map((r) => r.group);
  const failures = results
    .filter((r) => r && r.kind === "failure")
    .map((r) => r.failure);

  return {
    groups,
    defaultSelection,
    failures,
    updatedAt: new Date().toISOString(),
  };
}

export function findModelInCatalog(dshCatalog, providerId, modelId) {
  const p = String(providerId || "").trim();
  const m = String(modelId || "").trim();
  if (!p || !m) return null;
  const groups = Array.isArray(dshCatalog?.groups) ? dshCatalog.groups : [];
  for (const group of groups) {
    if (!group || group.id !== p) continue;
    const models = Array.isArray(group.models) ? group.models : [];
    for (const model of models) {
      if (model && model.id === m) return { group, model };
    }
  }
  return null;
}

export function resolveEffectiveRoute(config = {}, dshCatalog = {}) {
  const groups = Array.isArray(dshCatalog?.groups) ? dshCatalog.groups : [];
  const hasCatalog = groups.length > 0;
  const firstAvailable = hasCatalog && groups[0].models.length > 0
    ? { provider: groups[0].id, model: groups[0].models[0].id }
    : null;

  let primaryProvider = String(config.provider || "").trim();
  let primaryModel = String(config.model || "").trim();
  const primaryEffort = String(config.reasoningEffort || "").trim();

  if (primaryProvider && primaryModel) {
    if (hasCatalog && !findModelInCatalog(dshCatalog, primaryProvider, primaryModel)) {
      return {
        ok: false,
        code: "CODEX_MODEL_UNAVAILABLE",
        error: `codex_subagent: 所选主代理模型 "${primaryProvider}/${primaryModel}" 在当前 DSH 模型目录中不可用。请在「设置 → Codex CLI」重新选择或切回「跟随 DSH 默认模型」。`,
      };
    }
  } else {
    const def = dshCatalog?.defaultSelection;
    if (def && def.provider && def.model && (!hasCatalog || findModelInCatalog(dshCatalog, def.provider, def.model))) {
      primaryProvider = def.provider;
      primaryModel = def.model;
    } else if (firstAvailable) {
      primaryProvider = firstAvailable.provider;
      primaryModel = firstAvailable.model;
    } else {
      return {
        ok: false,
        code: "CODEX_MODEL_UNAVAILABLE",
        error: "codex_subagent: 当前 DSH 中没有可用的已配置模型。请先在 DSH「设置 → 模型」完成至少一个模型提供商的配置。",
      };
    }
  }

  const primary = {
    provider: primaryProvider,
    model: primaryModel,
    reasoningEffort: primaryEffort,
  };

  if (config.subagentsEnabled === false) {
    return { ok: true, primary, subagent: null };
  }

  let subProvider = String(config.subagentProvider || "").trim();
  let subModel = String(config.subagentModel || "").trim();
  const subEffort = String(config.subagentReasoningEffort || "").trim();

  if (subProvider && subModel) {
    if (hasCatalog && !findModelInCatalog(dshCatalog, subProvider, subModel)) {
      return {
        ok: false,
        code: "CODEX_MODEL_UNAVAILABLE",
        error: `codex_subagent: 所选子智能体模型 "${subProvider}/${subModel}" 在当前 DSH 模型目录中不可用。请在「设置 → Codex CLI」重新选择或切回「跟随主代理模型」。`,
      };
    }
    return {
      ok: true,
      primary,
      subagent: { provider: subProvider, model: subModel, reasoningEffort: subEffort },
    };
  }

  return {
    ok: true,
    primary,
    subagent: {
      provider: primary.provider,
      model: primary.model,
      reasoningEffort: subEffort || primary.reasoningEffort,
    },
  };
}
