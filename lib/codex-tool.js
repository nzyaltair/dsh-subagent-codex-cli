// Preset-scoped DSH tool plugin registering `codex_subagent`.
import { resolveCodexBinary } from "./codex-discovery.js";
import {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MAX_IMAGES,
  resolveConfinedCwd,
  resolveConfinedImages,
  runCodexTask,
} from "./codex-runner.js";
import { buildDshModelCatalog, resolveEffectiveRoute, resolveHostService } from "./dsh-models.js";
import { startLlmBridge } from "./llm-bridge.js";
import { getSharedStore } from "./store.js";

export const TOOL_NAME = "codex_subagent";
export const name = "dsh-subagent-codex-cli-tool";
export const inject = ["tools"];

const DESCRIPTION = [
  "Delegate coding, editing, refactoring, debugging, or deep codebase analysis to the local OpenAI Codex CLI.",
  "Model, reasoning effort, and Codex subagent model/effort are locked by the user's session configuration in DSH.",
  "Continues the same Codex session automatically across follow-up calls in this DSH conversation unless newSession=true.",
].join(" ");

function readService(ctx, exec, serviceName) {
  const scopes = [exec?.agent?.ctx, ctx];
  for (const scope of scopes) {
    if (!scope) continue;
    try {
      if (typeof scope.get === "function") {
        const svc = scope.get(serviceName);
        if (svc !== undefined) return svc;
      }
      if (scope[serviceName] !== undefined) return scope[serviceName];
    } catch {}
  }
  return undefined;
}

function sessionIdOf(exec) {
  const s = exec?.agent?.session;
  if (typeof s?.id === "string" && s.id) return s.id;
  if (typeof exec?.sessionId === "string" && exec.sessionId) return exec.sessionId;
  return "";
}

async function resolveSessionWorkspace(ctx, exec) {
  const policy = readService(ctx, exec, "sandboxPolicy");
  if (policy && typeof policy.resolve === "function" && exec?.agent?.session) {
    try {
      const resolved = policy.resolve({ session: exec.agent.session });
      if (typeof resolved?.workspaceRoot === "string" && resolved.workspaceRoot.trim()) {
        return resolved.workspaceRoot.trim();
      }
    } catch {}
  }

  const headerCwd = exec?.agent?.session?.header?.cwd;
  if (typeof headerCwd === "string" && headerCwd.trim()) {
    return headerCwd.trim();
  }

  const wd = readService(ctx, exec, "workingDirectory");
  if (wd && typeof wd.ensure === "function" && exec?.agent) {
    try {
      const dir = await wd.ensure(exec.agent, exec.signal);
      if (typeof dir === "string" && dir.trim()) return dir.trim();
    } catch {}
  }

  if (typeof exec?.cwd === "string" && exec.cwd.trim()) {
    return exec.cwd.trim();
  }

  return "";
}

export function renderCodexResult(value) {
  if (!value || typeof value !== "object") return String(value ?? "");
  const lines = [];
  const cfg = value.effectiveConfig || {};
  const r = value.resolvedRoutes || null;
  const primaryRoute = r?.primary
    ? `${r.primary.provider}/${r.primary.model}${r.primary.reasoningEffort ? ` (${r.primary.reasoningEffort})` : ""}`
    : `${cfg.provider ? `${cfg.provider}/` : ""}${cfg.model || "dsh-default"}${cfg.reasoningEffort ? ` (${cfg.reasoningEffort})` : ""}`;
  const subLabel = cfg.subagentsEnabled === false
    ? "disabled"
    : (r?.subagent
      ? `${r.subagent.provider}/${r.subagent.model}${r.subagent.reasoningEffort ? ` (${r.subagent.reasoningEffort})` : ""}`
      : `${cfg.subagentProvider ? `${cfg.subagentProvider}/` : ""}${cfg.subagentModel || "inherit-primary"}${cfg.subagentReasoningEffort ? ` (${cfg.subagentReasoningEffort})` : ""}`);

  lines.push(
    `[codex_subagent] status=${value.ok ? "ok" : value.code || "error"} mode=${value.sandboxMode || "workspace-write"} duration=${((value.durationMs || 0) / 1000).toFixed(1)}s`,
  );
  lines.push(`config: primary=${primaryRoute} | subagent=${subLabel}`);
  if (value.ephemeral) {
    lines.push("codex_session: (ephemeral)");
  } else if (value.codexSessionId) {
    lines.push(`codex_session: ${value.codexSessionId}${value.isResume ? " (resumed)" : " (new)"}`);
  }
  if (Array.isArray(value.files) && value.files.length > 0) {
    lines.push(`files_touched (${value.files.length}): ${value.files.join(", ")}`);
  }
  if (Array.isArray(value.commands) && value.commands.length > 0) {
    const cmdText = value.commands
      .slice(0, 8)
      .map((c) => `${c.command}${c.exitCode !== null ? ` [exit ${c.exitCode}]` : ""}`)
      .join(" ; ");
    lines.push(`commands (${value.commands.length}): ${cmdText}`);
  }
  if (Array.isArray(value.subagentDetails) && value.subagentDetails.length > 0) {
    const subItems = value.subagentDetails.slice(0, 12).map((item) => {
      const meta = [item.status || "completed"];
      if (item.model || item.effort) {
        meta.push(`${item.model || "default"}${item.effort ? `/${item.effort}` : ""}`);
      }
      if (item.lastAction) {
        meta.push(String(item.lastAction).slice(0, 48));
      }
      return `${item.name} [${meta.join(", ")}]`;
    });
    lines.push(`subagents (${value.subagentDetails.length}): ${subItems.join(" ; ")}`);
  } else if (Array.isArray(value.subagents) && value.subagents.length > 0) {
    lines.push(`subagents_spawned: ${value.subagents.join(", ")}`);
  }
  if (value.failureMeta && typeof value.failureMeta === "object") {
    const fm = value.failureMeta;
    if (fm.category === "rate_limited") {
      const parts = [`window=${fm.limitWindow || "unknown"}`];
      if (fm.resetAt) parts.push(`resets_at=${fm.resetAt}`);
      if (fm.retryAfterSec) parts.push(`retry_after=${fm.retryAfterSec}s`);
      lines.push(`failure_hint: rate_limited (${parts.join(", ")}) — pause and inform user instead of retrying.`);
    } else if (fm.category === "credits_exhausted") {
      lines.push("failure_hint: credits_exhausted — workspace credits or quota depleted; pause and inform user instead of retrying.");
    } else if (fm.category === "auth_failed") {
      lines.push("failure_hint: auth_failed — authentication expired or invalid; ask user to re-authenticate instead of retrying.");
    } else if (fm.category === "startup_stalled" || fm.category === "idle_timeout") {
      lines.push(`failure_hint: ${fm.category} — worker stalled without progress; inspect environment or narrow the task before retrying.`);
    }
  }
  if (value.error) {
    lines.push(`error: ${value.error}`);
  }
  if (value.message) {
    lines.push("");
    lines.push(value.message);
  }
  return lines.join("\n");
}

export function createCodexToolDefinition(ctx, pluginConfig = {}, deps = {}) {
  const store = deps.store || getSharedStore();
  const resolveBinaryImpl = deps.resolveCodexBinary || resolveCodexBinary;
  const runTaskImpl = deps.runCodexTask || runCodexTask;
  const buildCatalogImpl = deps.buildDshModelCatalog || buildDshModelCatalog;
  const startBridgeImpl = deps.startLlmBridge || startLlmBridge;

  return {
    name: TOOL_NAME,
    description: DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "Clear, self-contained task brief for local Codex CLI (goal, relevant file paths, constraints, and acceptance checks).",
        },
        mode: {
          type: "string",
          enum: ["write", "read-only"],
          description:
            'Execution sandbox mode: "write" (default, workspace-write) for coding/editing/fixing, or "read-only" for code review/analysis.',
        },
        workdir: {
          type: "string",
          description: "Optional subdirectory inside the active DSH workspace root.",
        },
        newSession: {
          type: "boolean",
          description: "Set true to start a fresh Codex thread instead of resuming the previous one in this DSH session.",
        },
        ephemeral: {
          type: "boolean",
          description: "Run without persisting a Codex session file. Defaults to true for one-shot read-only tasks when no existing Codex session is being resumed.",
        },
        images: {
          type: "array",
          items: { type: "string" },
          maxItems: MAX_IMAGES,
          description: "Optional local image file paths (PNG/JPEG/WebP/GIF, up to 8) to attach via Codex -i for UI/visual debugging.",
        },
        timeoutMs: {
          type: "number",
          description: `Optional timeout in milliseconds (default ${DEFAULT_TIMEOUT_MS}, max ${MAX_TIMEOUT_MS}).`,
        },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
    timeoutMs: MAX_TIMEOUT_MS + 15_000,
    output: {
      // DSH validates every registered tool's output schema. An empty raw schema is
      // DSH's unconstrained JSON schema; renderCodexResult handles all result shapes.
      schema: {},
      render: (_args, value) => [{ type: "text", text: renderCodexResult(value) }],
    },
    async execute(args, exec = {}) {
      const a = args && typeof args === "object" ? args : {};
      const prompt = typeof a.prompt === "string" ? a.prompt.trim() : "";
      if (!prompt) {
        throw new Error("codex_subagent: prompt must be a non-empty string.");
      }

      const mode = a.mode === "read-only" ? "read-only" : "write";
      const newSession = a.newSession === true;
      const timeoutMs = typeof a.timeoutMs === "number" && Number.isFinite(a.timeoutMs)
        ? a.timeoutMs
        : DEFAULT_TIMEOUT_MS;

      const binary = resolveBinaryImpl({ configuredPath: pluginConfig?.codexBin });
      if (!binary.found || !binary.path) {
        throw new Error(binary.error || "codex_subagent: local Codex CLI binary not found.");
      }

      const workspaceRoot = await resolveSessionWorkspace(ctx, exec);
      const cwd = resolveConfinedCwd({
        workspaceRoot,
        workdir: a.workdir,
        mode,
      });
      let resolvedImages = [];
      try {
        resolvedImages = resolveConfinedImages({ cwd, images: a.images });
      } catch (err) {
        return {
          ok: false,
          code: "CODEX_INVALID_IMAGE",
          exitCode: null,
          error: String(err?.message || err),
          codexSessionId: null,
          isResume: false,
          ephemeral: false,
          sandboxMode: mode === "read-only" ? "read-only" : "workspace-write",
          durationMs: 0,
          effectiveConfig: store.resolveEffective(sessionIdOf(exec)).config,
          commands: [],
          files: [],
          subagents: [],
          subagentDetails: [],
          message: "",
        };
      }

      const dshSessionId = sessionIdOf(exec);
      if (dshSessionId) {
        store.bindDraftToSessionIfPending(dshSessionId);
      }

      const { config: effectiveConfig } = store.resolveEffective(dshSessionId);
      const rawPrevCodexSessionId = !newSession && dshSessionId
        ? store.getCodexSessionId(dshSessionId)
        : null;
      const ephemeral = typeof a.ephemeral === "boolean"
        ? a.ephemeral
        : (mode === "read-only" && (newSession || !rawPrevCodexSessionId));
      const prevCodexSessionId = ephemeral ? null : rawPrevCodexSessionId;

      const toolCtx = exec?.agent?.ctx || ctx;
      const llmService = resolveHostService(toolCtx, "llm", deps.llm ?? readService(ctx, exec, "llm"), ctx);
      const defaultModelService = resolveHostService(
        toolCtx,
        "agentDefaultModel",
        deps.agentDefaultModel ?? readService(ctx, exec, "agentDefaultModel"),
        ctx,
      );

      let resolvedRoutes = null;
      let bridge = null;
      let bridgeConfig = null;
      let extraEnv = null;

      if (llmService || deps.buildDshModelCatalog) {
        const dshCatalog = await buildCatalogImpl(toolCtx, {
          llm: llmService,
          agentDefaultModel: defaultModelService,
          rootCtx: ctx,
        });
        const routeRes = resolveEffectiveRoute(effectiveConfig, dshCatalog);
        if (!routeRes.ok) {
          return {
            ok: false,
            code: routeRes.code || "CODEX_MODEL_UNAVAILABLE",
            exitCode: null,
            error: routeRes.error,
            codexSessionId: prevCodexSessionId,
            isResume: false,
            sandboxMode: mode === "read-only" ? "read-only" : "workspace-write",
            durationMs: 0,
            effectiveConfig: { ...effectiveConfig },
            commands: [],
            files: [],
            subagents: [],
            message: "",
          };
        }
        resolvedRoutes = { primary: routeRes.primary, subagent: routeRes.subagent };
        if (!llmService && !deps.startLlmBridge) {
          return {
            ok: false,
            code: "CODEX_LLM_BRIDGE_UNAVAILABLE",
            exitCode: null,
            error: "codex_subagent: 当前未获取到 DSH LlmRuntime (ctx.llm) 服务，请完全重启 DSH 桌面端后重试。",
            codexSessionId: prevCodexSessionId,
            isResume: false,
            sandboxMode: mode === "read-only" ? "read-only" : "workspace-write",
            durationMs: 0,
            effectiveConfig: { ...effectiveConfig },
            resolvedRoutes,
            commands: [],
            files: [],
            subagents: [],
            message: "",
          };
        }
        bridge = await startBridgeImpl({
          llm: llmService,
          routes: resolvedRoutes,
          sessionId: dshSessionId,
        });
        bridgeConfig = {
          baseUrl: bridge.baseUrl,
          envKey: bridge.envKey,
          catalogPath: bridge.catalogPath,
          primarySlug: bridge.primarySlug,
          subagentSlug: bridge.subagentSlug,
        };
        extraEnv = { [bridge.envKey]: bridge.token };
      }

      if (dshSessionId) {
        store.setLiveStatus(dshSessionId, {
          running: true,
          phase: "starting",
          summary: "正在启动本地 Codex CLI…",
          startedAt: Date.now(),
          mode,
          codexSessionId: prevCodexSessionId,
          activeSubagentsCount: 0,
          subagents: [],
        });
      }

      const emitProgress = (update) => {
        if (dshSessionId) {
          store.setLiveStatus(dshSessionId, {
            running: true,
            phase: update.phase || "running",
            summary: update.summary || "Codex CLI 执行中…",
            startedAt: Date.now() - (update.elapsedMs || 0),
            mode,
            codexSessionId: update.codexSessionId || prevCodexSessionId,
            filesCount: update.filesCount || 0,
            commandsCount: update.commandsCount || 0,
            subagentsCount: update.subagentsCount || 0,
            activeSubagentsCount: update.activeSubagentsCount || 0,
            subagents: Array.isArray(update.subagents) ? update.subagents : [],
          });
        }
        if (typeof exec?.onProgress === "function") {
          try {
            exec.onProgress({ message: update.summary, phase: update.phase });
          } catch {}
        }
      };

      let result;
      try {
        result = await runTaskImpl({
          binaryPath: binary.path,
          prompt,
          cwd,
          mode,
          config: effectiveConfig,
          codexSessionId: prevCodexSessionId,
          newSession,
          ephemeral,
          images: resolvedImages,
          timeoutMs,
          signal: exec?.signal || null,
          subagentDisplay: resolvedRoutes?.subagent
            ? {
              model: resolvedRoutes.subagent.model,
              reasoningEffort: resolvedRoutes.subagent.reasoningEffort,
            }
            : null,
          bridgeConfig,
          extraEnv,
          onProgress: emitProgress,
        });
        if (resolvedRoutes && result && typeof result === "object") {
          result.resolvedRoutes = resolvedRoutes;
        }
      } finally {
        if (bridge && typeof bridge.close === "function") {
          try { await bridge.close(); } catch {}
        }
        if (dshSessionId) {
          store.setLiveStatus(dshSessionId, null);
        }
      }

      if (dshSessionId && !ephemeral) {
        if (result.code === "CODEX_SESSION_NOT_FOUND") {
          store.clearCodexSessionId(dshSessionId);
        } else if (result.codexSessionId) {
          store.setCodexSessionId(dshSessionId, result.codexSessionId, result.ok ? "ok" : result.code);
        }
      }

      return result;
    },
  };
}

export function apply(ctx, config) {
  const registry = ctx?.tools ?? ctx?.get?.("tools");
  if (!registry || typeof registry.register !== "function") return;
  const def = createCodexToolDefinition(ctx, config);
  const dispose = registry.register(def);
  if (typeof ctx.effect === "function") {
    ctx.effect(() => () => {
      if (typeof dispose === "function") dispose();
    }, "codex-subagent: tool registration");
  }
}

export default { name, inject, apply };
