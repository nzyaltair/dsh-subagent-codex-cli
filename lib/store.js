// Persistent & in-memory state store for dsh-subagent-codex-cli.
// Manages: global defaults, pending new-session draft, per-session overrides + codexSessionId, and live run status.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PRESET_ID = "codex-cli-subagent";
const MAX_SESSIONS = 64;
const MAX_MASK_ITEMS = 500;
const DRAFT_TTL_MS = 30 * 60 * 1000;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const EMPTY_CONFIG = Object.freeze({
  provider: "",
  model: "",
  reasoningEffort: "",
  subagentsEnabled: true,
  subagentProvider: "",
  subagentModel: "",
  subagentReasoningEffort: "",
});

export const EMPTY_MASK = Object.freeze({
  hiddenProviders: Object.freeze([]),
  hiddenModels: Object.freeze([]),
});

export function isSafeSessionId(id) {
  return typeof id === "string" && id.length > 0 && id.length <= 200 && !UNSAFE_KEYS.has(id);
}

export function sanitizeString(val, maxLen = 128) {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

export function sanitizeConfigPatch(raw, base = EMPTY_CONFIG) {
  const src = raw && typeof raw === "object" ? raw : {};
  const b = base && typeof base === "object" ? base : {};
  const next = {
    provider: sanitizeString(b.provider, 128),
    model: sanitizeString(b.model, 128),
    reasoningEffort: sanitizeString(b.reasoningEffort, 48),
    subagentsEnabled: typeof b.subagentsEnabled === "boolean" ? b.subagentsEnabled : true,
    subagentProvider: sanitizeString(b.subagentProvider, 128),
    subagentModel: sanitizeString(b.subagentModel, 128),
    subagentReasoningEffort: sanitizeString(b.subagentReasoningEffort, 48),
  };

  if (Object.hasOwn(src, "provider")) {
    next.provider = sanitizeString(src.provider, 128);
  } else if (Object.hasOwn(src, "dshProviderId") && src.providerSource !== "local") {
    // Backward-compatible migration from legacy state.json
    const legacyProv = sanitizeString(src.dshProviderId, 128);
    if (legacyProv) next.provider = legacyProv;
  }
  if (Object.hasOwn(src, "model")) next.model = sanitizeString(src.model, 128);
  if (!next.provider || !next.model) {
    // Keep primary route pair atomic: either both provider+model are set, or both empty (follow DSH default).
    if (Object.hasOwn(src, "provider") && !next.provider) next.model = "";
    if (Object.hasOwn(src, "model") && !next.model) next.provider = "";
  }
  if (Object.hasOwn(src, "reasoningEffort")) next.reasoningEffort = sanitizeString(src.reasoningEffort, 48);
  if (Object.hasOwn(src, "subagentsEnabled") && typeof src.subagentsEnabled === "boolean") {
    next.subagentsEnabled = src.subagentsEnabled;
  }
  if (Object.hasOwn(src, "subagentProvider")) next.subagentProvider = sanitizeString(src.subagentProvider, 128);
  if (Object.hasOwn(src, "subagentModel")) next.subagentModel = sanitizeString(src.subagentModel, 128);
  if (!next.subagentProvider || !next.subagentModel) {
    if (Object.hasOwn(src, "subagentProvider") && !next.subagentProvider) next.subagentModel = "";
    if (Object.hasOwn(src, "subagentModel") && !next.subagentModel) next.subagentProvider = "";
  }
  if (Object.hasOwn(src, "subagentReasoningEffort")) {
    next.subagentReasoningEffort = sanitizeString(src.subagentReasoningEffort, 48);
  }
  return next;
}

function providerKeyOf(cfg) {
  const p = sanitizeString(cfg?.provider, 128);
  const m = sanitizeString(cfg?.model, 128);
  return p && m ? `${p}/${m}` : "dsh-default";
}

export function defaultStateFilePath(env = process.env, homedir = os.homedir()) {
  const dshHome = typeof env?.DSH_HOME === "string" && env.DSH_HOME.trim()
    ? env.DSH_HOME.trim()
    : path.join(homedir, ".dsh");
  return path.join(dshHome, "codex-subagent", "state.json");
}

function normalizeHiddenProviders(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const id = sanitizeString(item, 128);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_MASK_ITEMS) break;
  }
  return out;
}

function normalizeHiddenModels(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const provider = sanitizeString(item.provider, 128);
    const model = sanitizeString(item.model, 128);
    if (!provider || !model) continue;
    const key = JSON.stringify([provider, model]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ provider, model });
    if (out.length >= MAX_MASK_ITEMS) break;
  }
  return out;
}

export function sanitizeModelMask(raw, base = EMPTY_MASK) {
  const src = raw && typeof raw === "object" ? raw : {};
  const b = base && typeof base === "object" ? base : EMPTY_MASK;
  const hiddenProviders = Object.hasOwn(src, "hiddenProviders")
    ? normalizeHiddenProviders(src.hiddenProviders)
    : normalizeHiddenProviders(b.hiddenProviders);
  const hiddenModels = Object.hasOwn(src, "hiddenModels")
    ? normalizeHiddenModels(src.hiddenModels)
    : normalizeHiddenModels(b.hiddenModels);
  return { hiddenProviders, hiddenModels };
}

function createEmptyPersisted() {
  return {
    version: 1,
    default: { ...EMPTY_CONFIG },
    modelMask: { hiddenProviders: [], hiddenModels: [] },
    draft: null,
    sessions: Object.create(null),
    sessionOrder: [],
    updatedAt: null,
  };
}

function writeAtomicJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

export class CodexSubagentStore {
  constructor({ filePath = defaultStateFilePath(), now = () => Date.now() } = {}) {
    this.filePath = filePath;
    this.now = now;
    this.data = createEmptyPersisted();
    this.liveBySession = new Map();
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (!raw || typeof raw !== "object") return;
      const next = createEmptyPersisted();
      next.default = sanitizeConfigPatch(raw.default, EMPTY_CONFIG);
      next.modelMask = sanitizeModelMask(raw.modelMask, EMPTY_MASK);
      if (raw.draft && typeof raw.draft === "object" && raw.draft.config) {
        next.draft = {
          config: sanitizeConfigPatch(raw.draft.config, next.default),
          updatedAt: Number(raw.draft.updatedAt) || 0,
        };
      }
      const order = Array.isArray(raw.sessionOrder) ? raw.sessionOrder : Object.keys(raw.sessions || {});
      for (const sid of order) {
        if (!isSafeSessionId(sid)) continue;
        const entry = raw.sessions?.[sid];
        if (!entry || typeof entry !== "object") continue;
        next.sessions[sid] = {
          config: entry.config ? sanitizeConfigPatch(entry.config, next.default) : null,
          codexSessionId: sanitizeString(entry.codexSessionId, 200) || null,
          lastRunAt: Number(entry.lastRunAt) || null,
          lastStatus: sanitizeString(entry.lastStatus, 64) || null,
          updatedAt: Number(entry.updatedAt) || 0,
        };
        next.sessionOrder.push(sid);
      }
      next.updatedAt = raw.updatedAt || null;
      this.data = next;
      this._evictOverflow();
    } catch {
      this.data = createEmptyPersisted();
    }
  }

  save() {
    this.data.updatedAt = new Date(this.now()).toISOString();
    try {
      const serializable = {
        version: 1,
        default: this.data.default,
        modelMask: this.data.modelMask,
        draft: this.data.draft,
        sessions: { ...this.data.sessions },
        sessionOrder: this.data.sessionOrder,
        updatedAt: this.data.updatedAt,
      };
      writeAtomicJson(this.filePath, serializable);
    } catch {
      // Ignore write failures in read-only environments; in-memory state stays authoritative.
    }
  }

  _touchOrder(sid) {
    const idx = this.data.sessionOrder.indexOf(sid);
    if (idx >= 0) this.data.sessionOrder.splice(idx, 1);
    this.data.sessionOrder.push(sid);
    this._evictOverflow();
  }

  _evictOverflow() {
    while (this.data.sessionOrder.length > MAX_SESSIONS) {
      const oldest = this.data.sessionOrder.shift();
      if (oldest && Object.hasOwn(this.data.sessions, oldest)) {
        delete this.data.sessions[oldest];
      }
    }
  }

  _ensureSessionEntry(sid) {
    if (!Object.hasOwn(this.data.sessions, sid)) {
      this.data.sessions[sid] = {
        config: null,
        codexSessionId: null,
        lastRunAt: null,
        lastStatus: null,
        updatedAt: this.now(),
      };
    }
    this._touchOrder(sid);
    return this.data.sessions[sid];
  }

  getDefault() {
    return { ...this.data.default };
  }

  getModelMask() {
    const m = this.data.modelMask || EMPTY_MASK;
    return {
      hiddenProviders: [...(m.hiddenProviders || [])],
      hiddenModels: (m.hiddenModels || []).map((item) => ({ provider: item.provider, model: item.model })),
    };
  }

  setModelMask(patch) {
    this.data.modelMask = sanitizeModelMask(patch, this.data.modelMask || EMPTY_MASK);
    this.save();
    return this.getModelMask();
  }

  resetModelMask() {
    this.data.modelMask = { hiddenProviders: [], hiddenModels: [] };
    this.save();
    return this.getModelMask();
  }

  setDefault(patch) {
    const prevProvider = providerKeyOf(this.data.default);
    this.data.default = sanitizeConfigPatch(patch, this.data.default);
    if (providerKeyOf(this.data.default) !== prevProvider) {
      for (const sid of this.data.sessionOrder) {
        const entry = this.data.sessions[sid];
        if (entry && entry.config === null && entry.codexSessionId) {
          entry.codexSessionId = null;
          entry.updatedAt = this.now();
        }
      }
    }
    this.save();
    return this.getDefault();
  }

  getActiveDraft() {
    const d = this.data.draft;
    if (!d || !d.config) return null;
    if (this.now() - (d.updatedAt || 0) > DRAFT_TTL_MS) {
      this.data.draft = null;
      this.save();
      return null;
    }
    return { ...d.config };
  }

  setDraft(patch) {
    const base = this.getActiveDraft() || this.getDefault();
    const next = sanitizeConfigPatch(patch, base);
    this.data.draft = {
      config: next,
      updatedAt: this.now(),
    };
    this.save();
    return { ...next };
  }

  clearDraft() {
    if (this.data.draft !== null) {
      this.data.draft = null;
      this.save();
    }
  }

  // Bind pending new-session draft to a newly created DSH session (once, if that session has no override yet).
  bindDraftToSessionIfPending(sessionId) {
    if (!isSafeSessionId(sessionId)) return false;
    const existing = Object.hasOwn(this.data.sessions, sessionId) ? this.data.sessions[sessionId] : null;
    if (existing && existing.config) return false;

    const draft = this.getActiveDraft();
    if (!draft) return false;

    const entry = this._ensureSessionEntry(sessionId);
    entry.config = { ...draft };
    entry.updatedAt = this.now();
    this.data.draft = null;
    this.save();
    return true;
  }

  setSessionConfig(sessionId, patch) {
    if (!isSafeSessionId(sessionId)) return this.getDefault();
    const entry = this._ensureSessionEntry(sessionId);
    const base = entry.config || this.getDefault();
    const prevProvider = providerKeyOf(base);
    entry.config = sanitizeConfigPatch(patch, base);
    if (providerKeyOf(entry.config) !== prevProvider && entry.codexSessionId) {
      entry.codexSessionId = null;
    }
    entry.updatedAt = this.now();
    this.save();
    return { ...entry.config };
  }

  resetSessionConfig(sessionId) {
    if (!isSafeSessionId(sessionId)) return;
    if (Object.hasOwn(this.data.sessions, sessionId)) {
      const entry = this.data.sessions[sessionId];
      const prevProvider = providerKeyOf(entry.config || this.data.default);
      entry.config = null;
      if (providerKeyOf(this.data.default) !== prevProvider && entry.codexSessionId) {
        entry.codexSessionId = null;
      }
      entry.updatedAt = this.now();
      this.save();
    }
  }

  getCodexSessionId(sessionId) {
    if (!isSafeSessionId(sessionId)) return null;
    const entry = Object.hasOwn(this.data.sessions, sessionId) ? this.data.sessions[sessionId] : null;
    return entry?.codexSessionId || null;
  }

  setCodexSessionId(sessionId, codexSessionId, status = null) {
    if (!isSafeSessionId(sessionId)) return;
    const entry = this._ensureSessionEntry(sessionId);
    entry.codexSessionId = sanitizeString(codexSessionId, 200) || null;
    entry.lastRunAt = this.now();
    if (status) entry.lastStatus = sanitizeString(status, 64);
    entry.updatedAt = this.now();
    this.save();
  }

  clearCodexSessionId(sessionId) {
    if (!isSafeSessionId(sessionId)) return;
    if (Object.hasOwn(this.data.sessions, sessionId)) {
      this.data.sessions[sessionId].codexSessionId = null;
      this.data.sessions[sessionId].updatedAt = this.now();
      this.save();
    }
  }

  // Resolve effective config for UI display or execution.
  resolveEffective(sessionId = "") {
    if (isSafeSessionId(sessionId)) {
      const entry = Object.hasOwn(this.data.sessions, sessionId) ? this.data.sessions[sessionId] : null;
      if (entry && entry.config) {
        return { config: { ...entry.config }, source: "session" };
      }
      return { config: this.getDefault(), source: "default" };
    }
    const draft = this.getActiveDraft();
    if (draft) {
      return { config: draft, source: "draft" };
    }
    return { config: this.getDefault(), source: "default" };
  }

  setLiveStatus(sessionId, status) {
    if (!isSafeSessionId(sessionId)) return;
    if (!status) {
      this.liveBySession.delete(sessionId);
      return;
    }
    if (this.liveBySession.size > MAX_SESSIONS && !this.liveBySession.has(sessionId)) {
      const oldest = this.liveBySession.keys().next().value;
      if (oldest) this.liveBySession.delete(oldest);
    }
    this.liveBySession.set(sessionId, {
      ...status,
      updatedAt: this.now(),
    });
  }

  getLiveStatus(sessionId) {
    if (!isSafeSessionId(sessionId)) return null;
    return this.liveBySession.get(sessionId) || null;
  }
}

const SHARED_STORE_KEY = Symbol.for("dsh-subagent-codex-cli.sharedStore.v1");

export function getSharedStore(options) {
  if (!globalThis[SHARED_STORE_KEY]) {
    globalThis[SHARED_STORE_KEY] = new CodexSubagentStore(options);
  }
  return globalThis[SHARED_STORE_KEY];
}
