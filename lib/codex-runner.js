// Local Codex CLI runner: argument construction, workspace confinement, JSONL parsing, error classification, watchdogs, and process lifecycle.
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";

export const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
export const MAX_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_STARTUP_TIMEOUT_MS = 60 * 1000;
export const DEFAULT_IDLE_TIMEOUT_MS = 4 * 60 * 1000;
export const MAX_IMAGES = 8;
const TEARDOWN_WAIT_CAP_MS = 2500;
const POST_KILL_CLOSE_GRACE_MS = 300;
const MAX_CAPTURE_CHARS = 64 * 1024;
const MAX_COMMANDS_TRACKED = 24;
const MAX_FILES_TRACKED = 48;
const MAX_SUBAGENTS_TRACKED = 24;
const ALLOWED_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

function isInsideRoot(root, target, pathImpl) {
  const rel = pathImpl.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !pathImpl.isAbsolute(rel));
}

export function resolveConfinedCwd({
  workspaceRoot,
  workdir,
  mode = "write",
  platform = process.platform,
  statSyncImpl = fs.statSync,
  realpathSyncImpl = fs.realpathSync,
} = {}) {
  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  const rootRaw = typeof workspaceRoot === "string" ? workspaceRoot.trim() : "";

  if (!rootRaw) {
    if (mode !== "read-only") {
      throw new Error(
        'codex_subagent: workspace-write requires an active DSH workspace directory. Open a project workspace first, or use mode="read-only".',
      );
    }
    const fallback = typeof workdir === "string" && workdir.trim() ? pathImpl.resolve(workdir.trim()) : process.cwd();
    return fallback;
  }

  const resolvedRoot = pathImpl.resolve(rootRaw);
  const reqDir = typeof workdir === "string" && workdir.trim() ? workdir.trim() : "";
  const resolvedTarget = reqDir ? pathImpl.resolve(resolvedRoot, reqDir) : resolvedRoot;

  if (!isInsideRoot(resolvedRoot, resolvedTarget, pathImpl)) {
    throw new Error(
      `codex_subagent: requested workdir "${workdir}" escapes the active workspace root "${resolvedRoot}".`,
    );
  }

  let stat;
  try {
    stat = statSyncImpl(resolvedTarget);
  } catch {
    throw new Error(`codex_subagent: working directory does not exist: ${resolvedTarget}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`codex_subagent: working directory is not a directory: ${resolvedTarget}`);
  }

  try {
    const realRoot = realpathSyncImpl(resolvedRoot);
    const realTarget = realpathSyncImpl(resolvedTarget);
    if (!isInsideRoot(realRoot, realTarget, pathImpl)) {
      throw new Error(
        `codex_subagent: working directory "${resolvedTarget}" resolves outside workspace root via symlink.`,
      );
    }
  } catch (err) {
    if (err && String(err.message || "").includes("outside workspace root")) throw err;
  }

  return resolvedTarget;
}

export function resolveConfinedImages({
  cwd,
  images,
  platform = process.platform,
  statSyncImpl = fs.statSync,
} = {}) {
  if (images === undefined || images === null) return [];
  if (!Array.isArray(images)) {
    throw new Error("codex_subagent: images must be an array of local image file paths.");
  }
  if (images.length === 0) return [];
  if (images.length > MAX_IMAGES) {
    throw new Error(`codex_subagent: at most ${MAX_IMAGES} images can be attached per call (got ${images.length}).`);
  }

  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  const baseDir = typeof cwd === "string" && cwd.trim() ? pathImpl.resolve(cwd.trim()) : process.cwd();
  const resolvedList = [];
  const seen = new Set();

  for (const rawEntry of images) {
    const entry = typeof rawEntry === "string" ? rawEntry.trim() : "";
    if (!entry) {
      throw new Error("codex_subagent: each image path must be a non-empty string.");
    }
    const resolved = pathImpl.isAbsolute(entry) ? pathImpl.resolve(entry) : pathImpl.resolve(baseDir, entry);
    const ext = pathImpl.extname(resolved).toLowerCase();
    if (!ALLOWED_IMAGE_EXTS.has(ext)) {
      throw new Error(
        `codex_subagent: unsupported image format "${ext || "(none)"}" for "${entry}". Supported: PNG, JPEG, WebP, GIF.`,
      );
    }
    let stat;
    try {
      stat = statSyncImpl(resolved);
    } catch {
      throw new Error(`codex_subagent: image file does not exist: ${resolved}`);
    }
    if (!stat || typeof stat.isFile !== "function" || !stat.isFile()) {
      throw new Error(`codex_subagent: image path is not a regular file: ${resolved}`);
    }
    const dedupeKey = platform === "win32" ? resolved.toLowerCase() : resolved;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      resolvedList.push(resolved);
    }
  }

  return resolvedList;
}

function sanitizeTomlKeySegment(raw, fallback = "dsh_provider") {
  const cleaned = String(raw || "").trim().replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
  return cleaned || fallback;
}

export function buildCodexArgs({
  cwd,
  mode = "write",
  config = {},
  codexSessionId = null,
  newSession = false,
  ephemeral = false,
  images = [],
  providerOverride = null,
  bridgeConfig = null,
} = {}) {
  const isEphemeral = ephemeral === true;
  const isResume = !isEphemeral && !newSession && typeof codexSessionId === "string" && codexSessionId.trim() !== "";
  const sandboxMode = mode === "read-only" ? "read-only" : "workspace-write";
  const subagentsEnabled = config.subagentsEnabled !== false;

  const imageFlags = [];
  if (Array.isArray(images)) {
    for (const img of images) {
      if (typeof img === "string" && img.trim()) {
        imageFlags.push("-i", img.trim());
      }
    }
  }

  const commonFlags = [
    "-c",
    'approval_policy="never"',
  ];

  // `codex exec` provides the dedicated `-s/--sandbox` flag, whereas `codex exec resume`
  // does not expose `-s` and still accepts `-c sandbox_mode=...`.
  if (isResume) {
    commonFlags.push("-c", `sandbox_mode=${JSON.stringify(sandboxMode)}`);
  }

  const hasBridge = bridgeConfig && typeof bridgeConfig === "object" && typeof bridgeConfig.baseUrl === "string" && bridgeConfig.baseUrl.trim();
  if (hasBridge) {
    const envKey = typeof bridgeConfig.envKey === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(bridgeConfig.envKey.trim())
      ? bridgeConfig.envKey.trim()
      : "DSH_CODEX_BRIDGE_TOKEN";
    if (typeof bridgeConfig.catalogPath === "string" && bridgeConfig.catalogPath.trim()) {
      commonFlags.push("-c", `model_catalog_json=${JSON.stringify(bridgeConfig.catalogPath.trim())}`);
    }
    commonFlags.push(
      "-c",
      'model_provider="dsh_bridge"',
      "-c",
      'model_providers.dsh_bridge.name="DSH Models Bridge"',
      "-c",
      `model_providers.dsh_bridge.base_url=${JSON.stringify(bridgeConfig.baseUrl.trim())}`,
      "-c",
      'model_providers.dsh_bridge.wire_api="responses"',
      "-c",
      "model_providers.dsh_bridge.supports_websockets=false",
      "-c",
      `model_providers.dsh_bridge.env_key=${JSON.stringify(envKey)}`,
      "-c",
      "model_providers.dsh_bridge.requires_openai_auth=false",
    );
  } else if (providerOverride && typeof providerOverride === "object" && typeof providerOverride.baseUrl === "string" && providerOverride.baseUrl.trim()) {
    const alias = sanitizeTomlKeySegment(providerOverride.alias, "dsh_provider");
    const providerName = typeof providerOverride.name === "string" && providerOverride.name.trim()
      ? providerOverride.name.trim()
      : alias;
    const baseUrl = providerOverride.baseUrl.trim();
    const wireApi = typeof providerOverride.wireApi === "string" && providerOverride.wireApi.trim()
      ? providerOverride.wireApi.trim()
      : "responses";
    const envKey = typeof providerOverride.envKey === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(providerOverride.envKey.trim())
      ? providerOverride.envKey.trim()
      : "DSH_CODEX_PROVIDER_API_KEY";

    commonFlags.push(
      "-c",
      `model_provider=${JSON.stringify(alias)}`,
      "-c",
      `model_providers.${alias}.name=${JSON.stringify(providerName)}`,
      "-c",
      `model_providers.${alias}.base_url=${JSON.stringify(baseUrl)}`,
      "-c",
      `model_providers.${alias}.wire_api=${JSON.stringify(wireApi)}`,
      "-c",
      `model_providers.${alias}.env_key=${JSON.stringify(envKey)}`,
      "-c",
      `model_providers.${alias}.requires_openai_auth=false`,
    );
  }

  const primaryModel = hasBridge
    ? (typeof bridgeConfig.primarySlug === "string" && bridgeConfig.primarySlug.trim() ? bridgeConfig.primarySlug.trim() : "dsh-primary")
    : (typeof config.model === "string" ? config.model.trim() : "");
  const primaryEffort = typeof config.reasoningEffort === "string" ? config.reasoningEffort.trim() : "";
  const subModel = hasBridge
    ? (typeof bridgeConfig.subagentSlug === "string" && bridgeConfig.subagentSlug.trim() ? bridgeConfig.subagentSlug.trim() : "dsh-subagent")
    : (typeof config.subagentModel === "string" ? config.subagentModel.trim() : "");
  const subEffort = typeof config.subagentReasoningEffort === "string" ? config.subagentReasoningEffort.trim() : "";

  if (primaryModel) {
    commonFlags.push("--model", primaryModel);
  }
  if (primaryEffort) {
    commonFlags.push("-c", `model_reasoning_effort=${JSON.stringify(primaryEffort)}`);
  }

  if (subagentsEnabled) {
    if (subModel) {
      commonFlags.push("-c", `agents.default_subagent_model=${JSON.stringify(subModel)}`);
    }
    if (subEffort) {
      commonFlags.push("-c", `agents.default_subagent_reasoning_effort=${JSON.stringify(subEffort)}`);
    }
  }

  if (isResume) {
    return {
      isResume: true,
      ephemeral: false,
      sandboxMode,
      args: [
        "exec",
        "resume",
        ...imageFlags,
        ...commonFlags,
        "--json",
        "--skip-git-repo-check",
        codexSessionId.trim(),
        "-",
      ],
    };
  }

  const execFlags = [
    "exec",
    "--json",
    "-C",
    cwd,
    "-s",
    sandboxMode,
    "--skip-git-repo-check",
    subagentsEnabled ? "--subagents" : "--no-subagents",
    ...(isEphemeral ? ["--ephemeral"] : []),
    ...imageFlags,
    ...commonFlags,
    "-",
  ];

  return {
    isResume: false,
    ephemeral: isEphemeral,
    sandboxMode,
    args: execFlags,
  };
}

function extractTextFromItem(item) {
  if (!item || typeof item !== "object") return "";
  if (typeof item.text === "string") return item.text;
  if (typeof item.message === "string") return item.message;
  if (Array.isArray(item.content)) {
    return item.content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part.text === "string") return part.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function parseTimestampMs(raw) {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    // Treat values under 1e11 as epoch seconds, otherwise epoch milliseconds.
    return raw < 1e11 ? Math.floor(raw * 1000) : Math.floor(raw);
  }
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) return n < 1e11 ? Math.floor(n * 1000) : Math.floor(n);
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function classifyWindowFromMinutes(mins) {
  if (typeof mins !== "number" || !Number.isFinite(mins) || mins <= 0) return "unknown";
  if (mins <= 360) return "5h";
  if (mins >= 60 * 24 * 5) return "weekly";
  return `${Math.round(mins / 60)}h`;
}

function extractRateLimitSnapshot(evt) {
  if (!evt || typeof evt !== "object") return null;
  const candidates = [];
  const sources = [evt.rate_limits, evt.rate_limit, evt.error, evt];
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const key of ["primary", "secondary"]) {
      const win = src[key];
      if (win && typeof win === "object") {
        const resetAtMs = parseTimestampMs(win.resets_at ?? win.reset_at ?? win.resetsAt ?? win.resetAt);
        const mins = Number(win.window_minutes ?? win.windowMinutes ?? win.limit_window_seconds / 60);
        const usedPercent = Number(win.used_percent ?? win.usedPercent);
        candidates.push({
          window: classifyWindowFromMinutes(mins),
          resetAtMs,
          usedPercent: Number.isFinite(usedPercent) ? usedPercent : null,
          retryAfterSec: null,
        });
      }
    }
    const directReset = parseTimestampMs(src.resets_at ?? src.reset_at ?? src.resetsAt ?? src.resetAt);
    const retryAfter = Number(src.retry_after ?? src.retry_after_seconds ?? src.retryAfterSec);
    if (directReset !== null || (Number.isFinite(retryAfter) && retryAfter > 0)) {
      candidates.push({
        window: typeof src.limit_window === "string" ? src.limit_window : "unknown",
        resetAtMs: directReset,
        usedPercent: null,
        retryAfterSec: Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : null,
      });
    }
  }
  if (candidates.length === 0) return null;
  return { candidates };
}

function compactSubagentsForProgress(details) {
  if (!Array.isArray(details) || details.length === 0) return [];
  return details.slice(0, 6).map((item) => ({
    name: item.name,
    role: item.role || null,
    model: item.model || null,
    effort: item.effort || null,
    status: item.status,
  }));
}

export function createJsonlAccumulator() {
  return {
    codexSessionId: null,
    messages: [],
    lastMessage: "",
    commands: [],
    files: new Set(),
    subagents: [],
    subagentDetails: [],
    subagentIndex: new Map(),
    rateLimit: null,
    errors: [],
    usage: null,
    lastPhase: "starting",
    lastSummary: "",
    eventCount: 0,
    nonJsonLines: [],
  };
}

export function ingestCodexJsonlLine(acc, rawLine, context = {}) {
  const line = String(rawLine || "").trim();
  if (!line) return null;

  let evt;
  try {
    evt = JSON.parse(line);
  } catch {
    if (acc.nonJsonLines.length < 30) acc.nonJsonLines.push(line.slice(0, 400));
    return null;
  }

  if (!evt || typeof evt !== "object") return null;
  acc.eventCount += 1;

  const tid = evt.thread_id || evt.session_id || evt.thread?.id || evt.session?.id;
  if (typeof tid === "string" && tid.trim() && !acc.codexSessionId) {
    acc.codexSessionId = tid.trim();
  }

  const rl = extractRateLimitSnapshot(evt);
  if (rl) {
    acc.rateLimit = rl;
  }

  const type = String(evt.type || "");
  if (type === "thread.started" || type === "session.started") {
    acc.lastPhase = "running";
    acc.lastSummary = "Codex 会话已启动";
    return { phase: acc.lastPhase, summary: acc.lastSummary };
  }

  if (type === "error" || type === "turn.failed") {
    const msg = String(evt.message || evt.error?.message || evt.detail || "Codex execution error");
    acc.errors.push(msg);
    acc.lastPhase = "error";
    acc.lastSummary = msg.slice(0, 180);
    return { phase: acc.lastPhase, summary: acc.lastSummary };
  }

  if (type === "turn.completed") {
    if (evt.usage && typeof evt.usage === "object") acc.usage = evt.usage;
    acc.lastPhase = "completed";
    acc.lastSummary = "Codex 回合已完成";
    return { phase: acc.lastPhase, summary: acc.lastSummary };
  }

  const item = evt.item && typeof evt.item === "object" ? evt.item : null;
  if (item) {
    const itemType = String(item.type || "");
    if (itemType === "agent_message" || itemType === "assistant_message" || itemType === "message") {
      const text = extractTextFromItem(item).trim();
      if (text) {
        acc.lastMessage = text;
        if (type === "item.completed") acc.messages.push(text);
        acc.lastPhase = "responding";
        acc.lastSummary = text.split(/\r?\n/)[0].slice(0, 140);
        return { phase: acc.lastPhase, summary: acc.lastSummary };
      }
    }

    if (itemType === "reasoning") {
      const text = extractTextFromItem(item).trim();
      acc.lastPhase = "thinking";
      acc.lastSummary = text ? text.split(/\r?\n/)[0].slice(0, 140) : "Codex 思考中…";
      return { phase: acc.lastPhase, summary: acc.lastSummary };
    }

    if (itemType === "command_execution" || itemType === "shell_call") {
      const cmd = String(item.command || item.cmd || "").trim();
      if (cmd && type === "item.completed" && acc.commands.length < MAX_COMMANDS_TRACKED) {
        acc.commands.push({
          command: cmd.slice(0, 220),
          exitCode: typeof item.exit_code === "number" ? item.exit_code : null,
        });
      }
      acc.lastPhase = "command";
      acc.lastSummary = cmd ? `执行命令: ${cmd.slice(0, 100)}` : "执行本地命令…";
      return { phase: acc.lastPhase, summary: acc.lastSummary };
    }

    if (itemType === "file_change" || itemType === "patch" || itemType === "apply_patch") {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      for (const ch of changes) {
        const p = typeof ch === "string" ? ch : ch?.path;
        if (typeof p === "string" && p.trim() && acc.files.size < MAX_FILES_TRACKED) {
          acc.files.add(p.trim());
        }
      }
      if (typeof item.path === "string" && item.path.trim() && acc.files.size < MAX_FILES_TRACKED) {
        acc.files.add(item.path.trim());
      }
      acc.lastPhase = "editing";
      acc.lastSummary = `修改文件 (${acc.files.size})`;
      return { phase: acc.lastPhase, summary: acc.lastSummary };
    }

    if (itemType.includes("subagent") || itemType.includes("collab") || itemType.includes("spawn_agent")) {
      const name = String(item.agent_name || item.name || item.role || item.tool || itemType).slice(0, 80);
      const key = String(item.id || item.call_id || item.agent_id || item.thread_id || name).slice(0, 120);
      const role = String(item.role || item.agent_role || "").trim().slice(0, 48) || null;
      const rawModel = String(item.model || item.agent_model || "").trim().slice(0, 120);
      const rawEffort = String(item.reasoning_effort || item.effort || "").trim().slice(0, 40);
      const fallbackEffort = typeof context.configuredSubagentEffort === "string" ? context.configuredSubagentEffort.trim() : "";
      const fallbackModel = typeof context.configuredSubagentModel === "string" ? context.configuredSubagentModel.trim() : "";
      const resolvedEffort = (!rawEffort || rawEffort.toLowerCase() === "disabled")
        ? (fallbackEffort || null)
        : rawEffort;
      const resolvedModel = rawModel || fallbackModel || null;
      const lastAction = String(item.current_tool || item.tool || item.summary || extractTextFromItem(item) || "")
        .split(/\r?\n/)[0]
        .trim()
        .slice(0, 120) || null;

      let status = "running";
      if (type === "item.completed") {
        const rawSt = String(item.status || "").toLowerCase();
        if (item.error || rawSt === "failed" || rawSt === "error") {
          status = "failed";
        } else if (rawSt === "interrupted" || rawSt === "cancelled" || rawSt === "canceled" || rawSt === "aborted") {
          status = "interrupted";
        } else {
          status = "completed";
        }
      }

      const nowTs = Date.now();
      let detail = acc.subagentIndex.get(key) || null;
      if (!detail && acc.subagentDetails.length < MAX_SUBAGENTS_TRACKED) {
        detail = {
          id: key,
          name,
          role,
          model: resolvedModel,
          effort: resolvedEffort,
          status,
          lastAction,
          startedAt: nowTs,
          finishedAt: status === "running" ? null : nowTs,
        };
        acc.subagentIndex.set(key, detail);
        acc.subagentDetails.push(detail);
        if (acc.subagents.length < 20) {
          acc.subagents.push(name);
        }
      } else if (detail) {
        if (name && !detail.name) detail.name = name;
        if (role && !detail.role) detail.role = role;
        if (rawModel) detail.model = rawModel;
        if (resolvedEffort) detail.effort = resolvedEffort;
        if (lastAction) detail.lastAction = lastAction;
        detail.status = status;
        if (status !== "running" && !detail.finishedAt) detail.finishedAt = nowTs;
      }

      acc.lastPhase = "subagent";
      const activeCount = acc.subagentDetails.filter((d) => d.status === "running").length;
      acc.lastSummary = activeCount > 0
        ? `子智能体协作 (${activeCount} 运行中): ${name}`
        : `子智能体协作: ${name}`;
      return { phase: acc.lastPhase, summary: acc.lastSummary };
    }
  }

  return null;
}

export function isMissingSessionError(text) {
  const s = String(text || "").toLowerCase();
  if (!s) return false;
  if (/\bno\s+rollout\s+found\b/.test(s)) return true;
  if (/\brollout\b.*\b(?:not\s+found|missing|does\s+not\s+exist)\b/.test(s)) return true;
  return (
    (s.includes("session") || s.includes("thread") || s.includes("conversation")) &&
    (s.includes("not found") || s.includes("no such") || s.includes("missing") || s.includes("does not exist") || s.includes("unknown"))
  );
}

function extractFutureResetFromText(text, now) {
  const s = String(text || "");
  if (!s) return { resetAt: null, retryAfterSec: null };

  const isoMatches = s.match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})\b/g);
  if (isoMatches) {
    let bestMs = null;
    for (const token of isoMatches) {
      const ms = Date.parse(token);
      if (Number.isFinite(ms) && ms > now) {
        if (bestMs === null || ms < bestMs) bestMs = ms;
      }
    }
    if (bestMs !== null) {
      return {
        resetAt: new Date(bestMs).toISOString(),
        retryAfterSec: Math.max(1, Math.ceil((bestMs - now) / 1000)),
      };
    }
  }

  const relMatch = s.match(/(?:retry[\s-]?after|try again in|resets? in)\s+(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b/i);
  if (relMatch) {
    const qty = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    if (Number.isFinite(qty) && qty > 0) {
      let sec = qty;
      if (unit.startsWith("m")) sec = qty * 60;
      else if (unit.startsWith("h")) sec = qty * 3600;
      return {
        resetAt: new Date(now + sec * 1000).toISOString(),
        retryAfterSec: sec,
      };
    }
  }

  return { resetAt: null, retryAfterSec: null };
}

function pickFutureRateLimitCandidate(rateLimit, now) {
  const candidates = Array.isArray(rateLimit?.candidates) ? rateLimit.candidates : [];
  if (candidates.length === 0) return null;
  const future = [];
  for (const c of candidates) {
    let resetAtMs = c.resetAtMs;
    if ((resetAtMs === null || resetAtMs === undefined) && c.retryAfterSec > 0) {
      resetAtMs = now + c.retryAfterSec * 1000;
    }
    // Ignore windows whose reset time has already elapsed (Orca PR #62197).
    if (typeof resetAtMs === "number" && resetAtMs > now) {
      future.push({
        window: c.window || "unknown",
        resetAtMs,
        usedPercent: c.usedPercent,
        retryAfterSec: Math.max(1, Math.ceil((resetAtMs - now) / 1000)),
      });
    }
  }
  if (future.length === 0) return null;
  // Prefer exhausted (>=95%) future windows, then earliest upcoming reset.
  future.sort((a, b) => {
    const aFull = typeof a.usedPercent === "number" && a.usedPercent >= 95 ? 1 : 0;
    const bFull = typeof b.usedPercent === "number" && b.usedPercent >= 95 ? 1 : 0;
    if (aFull !== bFull) return bFull - aFull;
    return a.resetAtMs - b.resetAtMs;
  });
  return future[0];
}

export function classifyCodexFailure({
  combinedError = "",
  rateLimit = null,
  isResume = false,
  exitCode = null,
  now = Date.now(),
} = {}) {
  const text = String(combinedError || "").trim();

  if (isResume && isMissingSessionError(text)) {
    return {
      code: "CODEX_SESSION_NOT_FOUND",
      error: "Previous Codex session could not be resumed (not found or expired). Stale session ID has been cleared; resend a complete self-contained task brief with newSession=true.",
      failureMeta: {
        category: "session_not_found",
        retryable: true,
        resetAt: null,
        retryAfterSec: null,
        limitWindow: null,
      },
    };
  }

  // Check credits/billing depletion before generic rate limits so workspace credit depletion
  // is never mislabeled as a 5-hour or weekly rate-limit window.
  if (/\b(insufficient_quota|credits?\s+(?:exhausted|depleted|exceeded|insufficient)|out of credits|workspace credits|billing(?:\s+limit)?\s+(?:exceeded|hard\s+limit)|balance\s+(?:exhausted|insufficient|zero))\b/i.test(text)) {
    return {
      code: "CODEX_CREDITS_EXHAUSTED",
      error: text || "Codex workspace credits or billing quota exhausted.",
      failureMeta: {
        category: "credits_exhausted",
        retryable: false,
        resetAt: null,
        retryAfterSec: null,
        limitWindow: null,
      },
    };
  }

  if (
    /(?:\b(?:http(?:\/\d(?:\.\d)?)?\s+|status(?:\s+code)?[\s:=]+|error[\s:=]+|code[\s:=]+)429\b|\b429\s+too\s+many\s+requests\b|\b(?:rate[\s_-]?limit(?:ed|_exceeded)?|too many requests|usage[\s_-]?limit|5[\s-]?hour\s+limit|weekly\s+limit|quota\s+exceeded)\b)/i.test(
      text,
    )
  ) {
    const structured = pickFutureRateLimitCandidate(rateLimit, now);
    const parsedFromText = extractFutureResetFromText(text, now);
    const resetAt = structured ? new Date(structured.resetAtMs).toISOString() : parsedFromText.resetAt;
    const retryAfterSec = structured ? structured.retryAfterSec : parsedFromText.retryAfterSec;
    let limitWindow = structured?.window || "unknown";
    if (limitWindow === "unknown") {
      if (/\b5[\s-]?hour\b/i.test(text)) limitWindow = "5h";
      else if (/\bweekly\b/i.test(text)) limitWindow = "weekly";
    }
    return {
      code: "CODEX_RATE_LIMITED",
      error: text || "Codex usage or rate limit reached.",
      failureMeta: {
        category: "rate_limited",
        retryable: false,
        resetAt,
        retryAfterSec,
        limitWindow,
      },
    };
  }

  if (
    /(?:\b(?:http(?:\/\d(?:\.\d)?)?\s+|status(?:\s+code)?[\s:=]+|error[\s:=]+|code[\s:=]+)(?:401|403)\b|\b(?:401\s+unauthorized|403\s+forbidden)\b|\b(?:unauthorized|invalid[\s_-]?api[\s_-]?key|authentication\s+failed|auth(?:entication)?\s+(?:error|expired|required)|token\s+expired|not\s+logged\s+in|login\s+required)\b)/i.test(
      text,
    )
  ) {
    return {
      code: "CODEX_AUTH_FAILED",
      error: text || "Codex authentication failed or expired.",
      failureMeta: {
        category: "auth_failed",
        retryable: false,
        resetAt: null,
        retryAfterSec: null,
        limitWindow: null,
      },
    };
  }

  return {
    code: "NON_ZERO_EXIT",
    error: text || `Codex CLI exited with code ${exitCode}.`,
    failureMeta: {
      category: "execution_error",
      retryable: true,
      resetAt: null,
      retryAfterSec: null,
      limitWindow: null,
    },
  };
}

export function killProcessTree(child, platform = process.platform, execFileImpl = execFile) {
  if (
    !child ||
    child.killed ||
    typeof child.pid !== "number" ||
    (child.exitCode !== null && child.exitCode !== undefined) ||
    (child.signalCode !== null && child.signalCode !== undefined)
  ) {
    return Promise.resolve();
  }
  if (platform === "win32") {
    return new Promise((resolve) => {
      let done = false;
      const settle = () => {
        if (done) return;
        done = true;
        clearTimeout(cap);
        resolve();
      };
      const cap = setTimeout(settle, TEARDOWN_WAIT_CAP_MS);
      if (typeof cap.unref === "function") cap.unref();
      try {
        execFileImpl("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {
          settle();
        });
      } catch {
        try { child.kill("SIGTERM"); } catch {}
        settle();
      }
    });
  }
  try { child.kill("SIGTERM"); } catch {}
  const forceTimer = setTimeout(() => {
    if ((child.exitCode === null || child.exitCode === undefined) && (child.signalCode === null || child.signalCode === undefined)) {
      try { child.kill("SIGKILL"); } catch {}
    }
  }, 2000);
  if (typeof forceTimer.unref === "function") forceTimer.unref();
  return Promise.resolve();
}

function finalizeSubagentDetails(details, ok) {
  if (!Array.isArray(details)) return [];
  const nowTs = Date.now();
  return details.map((d) => {
    if (d.status === "running") {
      return { ...d, status: ok ? "completed" : "interrupted", finishedAt: d.finishedAt || nowTs };
    }
    return { ...d };
  });
}

function normalizeWatchdogTimeout(raw, fallback, ceiling) {
  if (raw === 0 || raw === null || raw === false) return 0;
  if (Number.isFinite(raw) && raw > 0) return Math.min(Math.floor(raw), ceiling);
  return Math.min(fallback, ceiling);
}

export function runCodexTask({
  binaryPath,
  prompt,
  cwd,
  mode = "write",
  config = {},
  codexSessionId = null,
  newSession = false,
  ephemeral = false,
  images = [],
  timeoutMs = DEFAULT_TIMEOUT_MS,
  startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  postKillGraceMs = POST_KILL_CLOSE_GRACE_MS,
  subagentDisplay = null,
  signal = null,
  providerOverride = null,
  bridgeConfig = null,
  extraEnv = null,
  onProgress = null,
  spawnImpl = spawn,
  execFileImpl = execFile,
  platform = process.platform,
  env = process.env,
} = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const effectiveTimeout = Math.min(
      Math.max(10_000, Number.isFinite(timeoutMs) ? Math.floor(timeoutMs) : DEFAULT_TIMEOUT_MS),
      MAX_TIMEOUT_MS,
    );
    const effectiveStartupTimeout = normalizeWatchdogTimeout(startupTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS, effectiveTimeout);
    const effectiveIdleTimeout = normalizeWatchdogTimeout(idleTimeoutMs, DEFAULT_IDLE_TIMEOUT_MS, effectiveTimeout);

    const built = buildCodexArgs({
      cwd,
      mode,
      config,
      codexSessionId,
      newSession,
      ephemeral,
      images,
      providerOverride,
      bridgeConfig,
    });
    const acc = createJsonlAccumulator();
    const fallbackSubModel = typeof subagentDisplay?.model === "string" && subagentDisplay.model.trim()
      ? subagentDisplay.model.trim()
      : (typeof config?.subagentModel === "string" && config.subagentModel.trim()
        ? config.subagentModel.trim()
        : (typeof config?.model === "string" ? config.model.trim() : ""));
    const fallbackSubEffort = typeof subagentDisplay?.reasoningEffort === "string" && subagentDisplay.reasoningEffort.trim()
      ? subagentDisplay.reasoningEffort.trim()
      : (typeof config?.subagentReasoningEffort === "string" && config.subagentReasoningEffort.trim()
        ? config.subagentReasoningEffort.trim()
        : (typeof config?.reasoningEffort === "string" ? config.reasoningEffort.trim() : ""));
    const ingestContext = {
      configuredSubagentModel: fallbackSubModel,
      configuredSubagentEffort: fallbackSubEffort,
    };
    const spawnEnv = extraEnv && typeof extraEnv === "object" ? { ...env, ...extraEnv } : env;

    let spawnCmd = binaryPath;
    let spawnArgs = built.args;
    let useShell = false;

    if (platform === "win32" && /\.(cmd|bat)$/i.test(binaryPath)) {
      useShell = true;
    }

    let child;
    try {
      child = spawnImpl(spawnCmd, spawnArgs, {
        cwd,
        env: spawnEnv,
        shell: useShell,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({
        ok: false,
        code: "SPAWN_FAILED",
        exitCode: null,
        error: `Failed to launch Codex CLI (${binaryPath}): ${err?.message || err}`,
        codexSessionId: built.ephemeral ? null : (codexSessionId || null),
        isResume: built.isResume,
        ephemeral: built.ephemeral,
        sandboxMode: built.sandboxMode,
        durationMs: Date.now() - startedAt,
        effectiveConfig: { ...config },
        commands: [],
        files: [],
        subagents: [],
        subagentDetails: [],
        message: "",
      });
      return;
    }

    let stdoutBuf = "";
    let stderrText = "";
    let settled = false;
    let timedOut = false;
    let stallKind = null;
    let aborted = false;
    let hasStarted = false;
    let startupTimer = null;
    let idleTimer = null;
    let postKillTimer = null;
    let teardownPromise = null;
    const effectivePostKillGrace = Number.isFinite(postKillGraceMs) && postKillGraceMs >= 0
      ? Math.min(Math.floor(postKillGraceMs), TEARDOWN_WAIT_CAP_MS)
      : POST_KILL_CLOSE_GRACE_MS;

    const clearAllTimers = () => {
      if (totalTimer) clearTimeout(totalTimer);
      if (startupTimer) { clearTimeout(startupTimer); startupTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (postKillTimer) { clearTimeout(postKillTimer); postKillTimer = null; }
    };

    const triggerTeardown = () => {
      if (!teardownPromise) {
        teardownPromise = killProcessTree(child, platform, execFileImpl);
        teardownPromise.finally(() => {
          if (settled) return;
          postKillTimer = setTimeout(() => {
            if (settled) return;
            try { child.stdout?.removeAllListeners?.("data"); child.stdout?.destroy?.(); } catch {}
            try { child.stderr?.removeAllListeners?.("data"); child.stderr?.destroy?.(); } catch {}
            settleFromExit(child.exitCode ?? null);
          }, effectivePostKillGrace);
          if (typeof postKillTimer.unref === "function") postKillTimer.unref();
        });
      }
      return teardownPromise;
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      if (signal && onAbort) {
        try { signal.removeEventListener("abort", onAbort); } catch {}
      }
      const finalized = {
        ...result,
        ephemeral: built.ephemeral,
        subagentDetails: finalizeSubagentDetails(acc.subagentDetails, result.ok),
      };
      if (teardownPromise) {
        teardownPromise.finally(() => resolve(finalized));
      } else {
        resolve(finalized);
      }
    };

    const armIdleTimer = () => {
      if (settled || !effectiveIdleTimeout) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled) return;
        stallKind = "idle";
        triggerTeardown();
      }, effectiveIdleTimeout);
      if (typeof idleTimer.unref === "function") idleTimer.unref();
    };

    const markStarted = () => {
      if (!hasStarted) {
        hasStarted = true;
        if (startupTimer) {
          clearTimeout(startupTimer);
          startupTimer = null;
        }
      }
      armIdleTimer();
    };

    const onAbort = () => {
      aborted = true;
      triggerTeardown();
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const totalTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      triggerTeardown();
    }, effectiveTimeout);
    if (typeof totalTimer.unref === "function") totalTimer.unref();

    if (effectiveStartupTimeout > 0) {
      startupTimer = setTimeout(() => {
        if (settled || hasStarted) return;
        stallKind = "startup";
        triggerTeardown();
      }, effectiveStartupTimeout);
      if (typeof startupTimer.unref === "function") startupTimer.unref();
    }

    const notifyProgress = (update) => {
      if (!update || typeof onProgress !== "function") return;
      const activeSubagentsCount = acc.subagentDetails.filter((d) => d.status === "running").length;
      try {
        onProgress({
          ...update,
          codexSessionId: built.ephemeral ? null : (acc.codexSessionId || codexSessionId || null),
          elapsedMs: Date.now() - startedAt,
          filesCount: acc.files.size,
          commandsCount: acc.commands.length,
          subagentsCount: acc.subagents.length,
          activeSubagentsCount,
          subagents: compactSubagentsForProgress(acc.subagentDetails),
        });
      } catch {}
    };

    if (child.stdout) {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (chunk && chunk.length > 0) {
          markStarted();
        }
        stdoutBuf += chunk;
        let idx;
        while ((idx = stdoutBuf.indexOf("\n")) >= 0) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          const update = ingestCodexJsonlLine(acc, line, ingestContext);
          if (update) notifyProgress(update);
        }
      });
    }

    if (child.stderr) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        if (chunk && chunk.length > 0 && hasStarted) {
          armIdleTimer();
        }
        if (stderrText.length < MAX_CAPTURE_CHARS) {
          stderrText += chunk.slice(0, MAX_CAPTURE_CHARS - stderrText.length);
        }
      });
    }

    if (child.stdin) {
      child.stdin.on("error", () => {});
      try {
        child.stdin.write(String(prompt || ""), "utf8");
        child.stdin.end();
      } catch {}
    }

    child.on("error", (err) => {
      finish({
        ok: false,
        code: "PROCESS_ERROR",
        exitCode: null,
        error: `Codex CLI process error: ${err?.message || err}`,
        codexSessionId: built.ephemeral ? null : (acc.codexSessionId || codexSessionId || null),
        isResume: built.isResume,
        sandboxMode: built.sandboxMode,
        durationMs: Date.now() - startedAt,
        effectiveConfig: { ...config },
        commands: acc.commands,
        files: [...acc.files],
        subagents: acc.subagents,
        message: acc.lastMessage,
        stderr: stderrText.trim(),
      });
    });

    function settleFromExit(exitCode) {
      if (settled) return;
      if (stdoutBuf.trim()) {
        ingestCodexJsonlLine(acc, stdoutBuf, ingestContext);
        stdoutBuf = "";
      }

      const finalMessage = (acc.messages.length > 0 ? acc.messages[acc.messages.length - 1] : acc.lastMessage)
        || acc.nonJsonLines.join("\n").trim();
      const combinedError = [...acc.errors, stderrText.trim()].filter(Boolean).join("\n").trim();
      const resolvedSessionId = built.ephemeral
        ? null
        : (acc.codexSessionId || (built.isResume ? codexSessionId : null));

      if (aborted) {
        finish({
          ok: false,
          code: "ABORTED",
          exitCode,
          error: "Codex CLI task was cancelled.",
          codexSessionId: resolvedSessionId,
          isResume: built.isResume,
          sandboxMode: built.sandboxMode,
          durationMs: Date.now() - startedAt,
          effectiveConfig: { ...config },
          commands: acc.commands,
          files: [...acc.files],
          subagents: acc.subagents,
          message: finalMessage,
          stderr: stderrText.trim(),
        });
        return;
      }

      if (stallKind === "startup") {
        const stderrTail = stderrText.trim().slice(-400);
        finish({
          ok: false,
          code: "CODEX_STARTUP_STALLED",
          exitCode,
          error: `Codex CLI produced no startup events within ${Math.round(effectiveStartupTimeout / 1000)}s${stderrTail ? ` (stderr: ${stderrTail})` : ""}.`,
          failureMeta: {
            category: "startup_stalled",
            retryable: true,
            resetAt: null,
            retryAfterSec: null,
            limitWindow: null,
          },
          codexSessionId: resolvedSessionId,
          isResume: built.isResume,
          sandboxMode: built.sandboxMode,
          durationMs: Date.now() - startedAt,
          effectiveConfig: { ...config },
          commands: acc.commands,
          files: [...acc.files],
          subagents: acc.subagents,
          message: finalMessage,
          stderr: stderrText.trim(),
        });
        return;
      }

      if (stallKind === "idle") {
        finish({
          ok: false,
          code: "CODEX_IDLE_TIMEOUT",
          exitCode,
          error: `Codex CLI went silent for ${Math.round(effectiveIdleTimeout / 1000)}s (last phase: ${acc.lastPhase}${acc.lastSummary ? `, ${acc.lastSummary}` : ""}).`,
          failureMeta: {
            category: "idle_timeout",
            retryable: true,
            resetAt: null,
            retryAfterSec: null,
            limitWindow: null,
          },
          codexSessionId: resolvedSessionId,
          isResume: built.isResume,
          sandboxMode: built.sandboxMode,
          durationMs: Date.now() - startedAt,
          effectiveConfig: { ...config },
          commands: acc.commands,
          files: [...acc.files],
          subagents: acc.subagents,
          message: finalMessage,
          stderr: stderrText.trim(),
        });
        return;
      }

      if (timedOut) {
        finish({
          ok: false,
          code: "TIMEOUT",
          exitCode,
          error: `Codex CLI timed out after ${Math.round(effectiveTimeout / 1000)}s.`,
          failureMeta: {
            category: "timeout",
            retryable: true,
            resetAt: null,
            retryAfterSec: null,
            limitWindow: null,
          },
          codexSessionId: resolvedSessionId,
          isResume: built.isResume,
          sandboxMode: built.sandboxMode,
          durationMs: Date.now() - startedAt,
          effectiveConfig: { ...config },
          commands: acc.commands,
          files: [...acc.files],
          subagents: acc.subagents,
          message: finalMessage,
          stderr: stderrText.trim(),
        });
        return;
      }

      if (exitCode !== 0 || acc.errors.length > 0) {
        const classified = classifyCodexFailure({
          combinedError,
          rateLimit: acc.rateLimit,
          isResume: built.isResume,
          exitCode,
        });
        finish({
          ok: false,
          code: classified.code,
          exitCode,
          error: classified.error,
          failureMeta: classified.failureMeta,
          codexSessionId: classified.code === "CODEX_SESSION_NOT_FOUND" ? null : resolvedSessionId,
          isResume: built.isResume,
          sandboxMode: built.sandboxMode,
          durationMs: Date.now() - startedAt,
          effectiveConfig: { ...config },
          commands: acc.commands,
          files: [...acc.files],
          subagents: acc.subagents,
          message: finalMessage,
          stderr: stderrText.trim(),
        });
        return;
      }

      finish({
        ok: true,
        code: "OK",
        exitCode: 0,
        error: null,
        codexSessionId: resolvedSessionId,
        isResume: built.isResume,
        sandboxMode: built.sandboxMode,
        durationMs: Date.now() - startedAt,
        effectiveConfig: { ...config },
        usage: acc.usage,
        commands: acc.commands,
        files: [...acc.files],
        subagents: acc.subagents,
        message: finalMessage || "(Codex CLI completed with no text message.)",
        stderr: stderrText.trim(),
      });
    }

    child.on("close", (exitCode) => {
      settleFromExit(exitCode);
    });
  });
}
