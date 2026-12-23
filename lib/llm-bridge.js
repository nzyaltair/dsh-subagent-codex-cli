// Ephemeral loopback (127.0.0.1) OpenAI Responses API -> DSH LlmRuntime (ctx.llm) bridge.
// Allows local Codex CLI to run against ANY model already configured in DSH (DeepSeek, WorkBuddy, Antigravity ACP, custom OpenAI, etc.)
// without copying API keys, modifying ~/.codex/config.toml, or fetching external GPT model catalogs.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { resolveCodexHome } from "./codex-discovery.js";

export const BRIDGE_ENV_KEY = "DSH_CODEX_BRIDGE_TOKEN";
export const PRIMARY_MODEL_SLUG = "dsh-primary";
export const SUBAGENT_MODEL_SLUG = "dsh-subagent";

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const ALL_REASONING_LEVELS = [
  { effort: "low", description: "Lighter reasoning" },
  { effort: "medium", description: "Balanced reasoning" },
  { effort: "high", description: "Deeper reasoning" },
  { effort: "xhigh", description: "Extra high reasoning" },
  { effort: "max", description: "Maximum reasoning" },
  { effort: "ultra", description: "Ultra reasoning" },
  { effort: "persistent", description: "Persistent reasoning" },
];

function safeTmpBase() {
  try {
    const t = os.tmpdir();
    if (t && !t.startsWith("undefined") && fs.existsSync(t)) return t;
  } catch {}
  const winFallback = path.join(os.homedir(), "AppData", "Local", "Temp");
  if (fs.existsSync(winFallback)) return winFallback;
  return os.homedir();
}

function loadLocalModelTemplate(codexHome = resolveCodexHome()) {
  const candidates = [
    path.join(codexHome, "cc-switch-model-catalog.json"),
    path.join(codexHome, "models_cache.json"),
  ];
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      const first = Array.isArray(parsed?.models) ? parsed.models.find((m) => m && typeof m === "object") : null;
      if (first) return first;
    } catch {}
  }
  return null;
}

export function buildBridgeCatalogDocument({ codexHome = resolveCodexHome(), template = undefined } = {}) {
  const base = template !== undefined ? template : loadLocalModelTemplate(codexHome);
  const common = {
    ...(base && typeof base === "object" ? base : {}),
    visibility: "list",
    supported_in_api: true,
    context_window: base?.context_window || 200000,
    default_reasoning_level: "medium",
    supported_reasoning_levels: ALL_REASONING_LEVELS,
    supports_reasoning_summaries: true,
    supports_parallel_tool_calls: true,
    shell_type: "unified_exec",
    apply_patch_tool_type: "function",
    tool_mode: null,
    use_responses_lite: false,
    input_modalities: ["text", "image"],
  };
  return {
    models: [
      { ...common, slug: PRIMARY_MODEL_SLUG, display_name: "DSH Primary" },
      { ...common, slug: SUBAGENT_MODEL_SLUG, display_name: "DSH Subagent" },
    ],
  };
}

function parseJsonObjectSafe(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    return { value: parsed };
  } catch {
    return { raw };
  }
}

function extractTextParts(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const part of content) {
    if (!part) continue;
    if (typeof part === "string") {
      if (part) blocks.push({ type: "text", text: part });
      continue;
    }
    if (typeof part !== "object") continue;
    if (part.type === "input_text" || part.type === "output_text" || part.type === "text" || part.type === "summary_text") {
      const txt = typeof part.text === "string" ? part.text : "";
      if (txt) blocks.push({ type: "text", text: txt });
    } else if (part.type === "input_image") {
      const url = typeof part.image_url === "string" ? part.image_url : String(part.image_url?.url || "");
      const dataMatch = url.match(/^data:([^;]+);base64,(.+)$/i);
      if (dataMatch) {
        blocks.push({ type: "image", mimeType: dataMatch[1], data: dataMatch[2] });
      } else if (url) {
        blocks.push({ type: "text", text: `[image: ${url}]` });
      }
    }
  }
  return blocks;
}

function joinPlainText(content) {
  return extractTextParts(content)
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

function extractToolOutputText(output) {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    return output
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          if (typeof item.text === "string") return item.text;
          return JSON.stringify(item);
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (output && typeof output === "object") {
    try { return JSON.stringify(output); } catch { return String(output); }
  }
  return String(output ?? "");
}

function normalizeParametersSchema(schema) {
  if (schema && typeof schema === "object" && !Array.isArray(schema)) {
    return schema.type ? schema : { type: "object", ...schema };
  }
  return { type: "object", properties: {} };
}

export function translateResponsesToolsToDsh(rawTools) {
  const tools = [];
  const customToolNames = new Set();
  const namespaceReverseMap = new Map();
  const seenNames = new Set();

  const addTool = (name, description, parameters, originalName = null) => {
    const cleanName = String(name || "").trim();
    if (!cleanName || seenNames.has(cleanName)) return;
    seenNames.add(cleanName);
    if (originalName && originalName !== cleanName) {
      namespaceReverseMap.set(cleanName, originalName);
    }
    tools.push({
      name: cleanName,
      description: typeof description === "string" ? description : "",
      parameters: normalizeParametersSchema(parameters),
    });
  };

  if (!Array.isArray(rawTools)) {
    return { tools, customToolNames, namespaceReverseMap };
  }

  for (const item of rawTools) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "function") {
      addTool(item.name, item.description, item.parameters);
    } else if (item.type === "custom") {
      const cname = String(item.name || "").trim();
      if (cname) {
        customToolNames.add(cname);
        addTool(cname, item.description || "Custom freeform tool", {
          type: "object",
          properties: { input: { type: "string", description: "Raw input payload for the tool." } },
          required: ["input"],
        });
      }
    } else if (item.type === "namespace" && Array.isArray(item.tools)) {
      const ns = String(item.name || "").trim();
      for (const child of item.tools) {
        if (!child || typeof child !== "object") continue;
        const childName = String(child.name || "").trim();
        if (!childName) continue;
        const exposedName = seenNames.has(childName) && ns ? `${ns}__${childName}` : childName;
        addTool(exposedName, child.description, child.parameters, childName);
      }
    }
    // Ignore OpenAI server-built-in tools like web_search.
  }

  return { tools, customToolNames, namespaceReverseMap };
}

export function translateResponsesRequestToDsh(body = {}) {
  const systemParts = [];
  if (typeof body.instructions === "string" && body.instructions.trim()) {
    systemParts.push(body.instructions.trim());
  }

  const messages = [];
  let pendingAssistantBlocks = [];

  const flushAssistant = () => {
    if (pendingAssistantBlocks.length === 0) return;
    messages.push({
      role: "assistant",
      content: pendingAssistantBlocks,
      source: { kind: "assistant" },
    });
    pendingAssistantBlocks = [];
  };

  const rawInput = body.input;
  if (typeof rawInput === "string" && rawInput.trim()) {
    messages.push({
      role: "user",
      content: [{ type: "text", text: rawInput }],
      source: { kind: "user" },
    });
  } else if (Array.isArray(rawInput)) {
    for (const item of rawInput) {
      if (!item || typeof item !== "object") continue;
      const itemType = item.type || (item.role ? "message" : "");

      if (itemType === "message") {
        const role = String(item.role || "");
        if (role === "system" || role === "developer") {
          const txt = joinPlainText(item.content);
          if (txt) systemParts.push(txt);
          continue;
        }
        if (role === "assistant") {
          const parts = extractTextParts(item.content);
          for (const p of parts) pendingAssistantBlocks.push(p);
          continue;
        }
        flushAssistant();
        const parts = extractTextParts(item.content);
        if (parts.length > 0) {
          messages.push({
            role: "user",
            content: parts,
            source: { kind: "user" },
          });
        }
        continue;
      }

      if (itemType === "reasoning") {
        const txt = joinPlainText(item.summary || item.content);
        if (txt) pendingAssistantBlocks.push({ type: "reasoning", text: txt });
        continue;
      }

      if (itemType === "function_call") {
        const callId = String(item.call_id || item.id || `call_${crypto.randomBytes(4).toString("hex")}`);
        const name = String(item.name || "").trim();
        if (name) {
          pendingAssistantBlocks.push({
            type: "tool-call",
            id: callId,
            name,
            arguments: parseJsonObjectSafe(item.arguments),
          });
        }
        continue;
      }

      if (itemType === "custom_tool_call") {
        const callId = String(item.call_id || item.id || `call_${crypto.randomBytes(4).toString("hex")}`);
        const name = String(item.name || "").trim();
        if (name) {
          pendingAssistantBlocks.push({
            type: "tool-call",
            id: callId,
            name,
            arguments: { input: String(item.input ?? "") },
          });
        }
        continue;
      }

      if (itemType === "function_call_output" || itemType === "custom_tool_call_output") {
        flushAssistant();
        const callId = String(item.call_id || item.id || "");
        const text = extractToolOutputText(item.output);
        messages.push({
          role: "tool",
          toolCallId: callId,
          content: [{ type: "text", text }],
          isError: false,
          source: { kind: "tool", callId },
        });
        continue;
      }
    }
    flushAssistant();
  }

  const { tools, customToolNames, namespaceReverseMap } = translateResponsesToolsToDsh(body.tools);
  const requestedEffort = typeof body.reasoning?.effort === "string" ? body.reasoning.effort.trim() : "";

  return {
    system: systemParts.join("\n\n"),
    messages,
    tools,
    customToolNames,
    namespaceReverseMap,
    requestedEffort,
    maxTokens: typeof body.max_output_tokens === "number" && body.max_output_tokens > 0 ? body.max_output_tokens : undefined,
  };
}

function mapUsage(raw) {
  const input = Number(raw?.inputTokens ?? raw?.input ?? raw?.promptTokens ?? 0) || 0;
  const output = Number(raw?.outputTokens ?? raw?.output ?? raw?.completionTokens ?? 0) || 0;
  const cached = Number(raw?.cacheReadTokens ?? raw?.cacheRead ?? 0) || 0;
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: cached },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: input + output,
  };
}

function safeTokenEqual(headerValue, expectedToken) {
  const raw = String(headerValue || "").trim();
  const m = raw.match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const a = Buffer.from(m[1], "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes = MAX_REQUEST_BYTES) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    req.on("data", (chunk) => {
      if (done) return;
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) {
        try { req.pause(); } catch {}
        finish({ ok: false, status: 413, message: "request body too large" });
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        finish({ ok: true, body: text ? JSON.parse(text) : {} });
      } catch {
        finish({ ok: false, status: 400, message: "invalid json body" });
      }
    });
    req.on("error", () => finish({ ok: false, status: 400, message: "request read error" }));
    req.on("aborted", () => finish({ ok: false, status: 499, message: "request aborted" }));
  });
}

async function writeResponsesStream(res, { responseId, modelSlug, stream, customToolNames, namespaceReverseMap, streamMode = true }) {
  let seq = 0;
  const createdAt = Math.floor(Date.now() / 1000);
  const sendEvent = (type, payload) => {
    if (!streamMode || res.writableEnded) return;
    const data = { type, sequence_number: seq++, ...payload };
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  if (streamMode) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-store",
      connection: "keep-alive",
    });
    const baseResp = {
      id: responseId,
      object: "response",
      created_at: createdAt,
      status: "in_progress",
      model: modelSlug,
      output: [],
    };
    sendEvent("response.created", { response: baseResp });
    sendEvent("response.in_progress", { response: baseResp });
  }

  const blocks = new Map();
  const outputItems = [];
  let outputIndexCounter = 0;
  let usage = mapUsage(null);

  const ensureReasoning = (blockIdx) => {
    let st = blocks.get(blockIdx);
    if (st) return st;
    const outIdx = outputIndexCounter++;
    const id = `rs_${responseId}_${outIdx}`;
    st = { kind: "reasoning", id, outIdx, text: "", closed: false };
    blocks.set(blockIdx, st);
    sendEvent("response.output_item.added", {
      output_index: outIdx,
      item: { id, type: "reasoning", summary: [] },
    });
    return st;
  };

  const ensureText = (blockIdx) => {
    let st = blocks.get(blockIdx);
    if (st) return st;
    const outIdx = outputIndexCounter++;
    const id = `msg_${responseId}_${outIdx}`;
    st = { kind: "text", id, outIdx, text: "", closed: false };
    blocks.set(blockIdx, st);
    sendEvent("response.output_item.added", {
      output_index: outIdx,
      item: { id, type: "message", status: "in_progress", role: "assistant", content: [] },
    });
    sendEvent("response.content_part.added", {
      item_id: id,
      output_index: outIdx,
      content_index: 0,
      part: { type: "output_text", text: "", annotations: [] },
    });
    return st;
  };

  const ensureToolCall = (blockIdx, idHint, nameHint) => {
    let st = blocks.get(blockIdx);
    if (st) {
      if (idHint && !st.callId) st.callId = idHint;
      if (nameHint && !st.rawName) {
        st.rawName = nameHint;
        st.name = namespaceReverseMap.get(nameHint) || nameHint;
        st.isCustom = customToolNames.has(st.name);
      }
      return st;
    }
    const outIdx = outputIndexCounter++;
    const itemId = `fc_${responseId}_${outIdx}`;
    const callId = idHint || `call_${responseId}_${outIdx}`;
    const rawName = nameHint || "";
    const resolvedName = namespaceReverseMap.get(rawName) || rawName;
    const isCustom = customToolNames.has(resolvedName);
    st = {
      kind: "tool-call",
      id: itemId,
      callId,
      rawName,
      name: resolvedName,
      isCustom,
      outIdx,
      argsStr: "",
      addedSent: false,
      closed: false,
    };
    blocks.set(blockIdx, st);
    if (!isCustom && resolvedName) {
      st.addedSent = true;
      sendEvent("response.output_item.added", {
        output_index: outIdx,
        item: {
          id: itemId,
          type: "function_call",
          status: "in_progress",
          call_id: callId,
          name: resolvedName,
          arguments: "",
        },
      });
    }
    return st;
  };

  const finalizeState = (st, finalBlock = null) => {
    if (!st || st.closed) return;
    st.closed = true;

    if (st.kind === "reasoning") {
      const fullText = typeof finalBlock?.text === "string" ? finalBlock.text : st.text;
      if (fullText) {
        sendEvent("response.reasoning_summary_text.done", {
          item_id: st.id,
          output_index: st.outIdx,
          summary_index: 0,
          text: fullText,
        });
      }
      const item = {
        id: st.id,
        type: "reasoning",
        summary: fullText ? [{ type: "summary_text", text: fullText }] : [],
      };
      outputItems.push(item);
      sendEvent("response.output_item.done", { output_index: st.outIdx, item });
      return;
    }

    if (st.kind === "text") {
      const fullText = typeof finalBlock?.text === "string" ? finalBlock.text : st.text;
      sendEvent("response.output_text.done", {
        item_id: st.id,
        output_index: st.outIdx,
        content_index: 0,
        text: fullText,
      });
      const part = { type: "output_text", text: fullText, annotations: [] };
      sendEvent("response.content_part.done", {
        item_id: st.id,
        output_index: st.outIdx,
        content_index: 0,
        part,
      });
      const item = {
        id: st.id,
        type: "message",
        status: "completed",
        role: "assistant",
        content: [part],
      };
      outputItems.push(item);
      sendEvent("response.output_item.done", { output_index: st.outIdx, item });
      return;
    }

    if (st.kind === "tool-call") {
      const callId = finalBlock?.id || st.callId;
      const rawName = finalBlock?.name || st.rawName;
      const name = namespaceReverseMap.get(rawName) || rawName;
      const isCustom = customToolNames.has(name);
      const argsStr = finalBlock?.arguments !== undefined
        ? (typeof finalBlock.arguments === "string" ? finalBlock.arguments : JSON.stringify(finalBlock.arguments))
        : (st.argsStr || "{}");

      if (isCustom) {
        const parsed = parseJsonObjectSafe(argsStr);
        const rawInput = typeof parsed.input === "string" ? parsed.input : argsStr;
        const item = {
          id: st.id,
          type: "custom_tool_call",
          status: "completed",
          call_id: callId,
          name,
          input: rawInput,
        };
        sendEvent("response.output_item.added", { output_index: st.outIdx, item });
        outputItems.push(item);
        sendEvent("response.output_item.done", { output_index: st.outIdx, item });
        return;
      }

      if (!st.addedSent) {
        st.addedSent = true;
        sendEvent("response.output_item.added", {
          output_index: st.outIdx,
          item: {
            id: st.id,
            type: "function_call",
            status: "in_progress",
            call_id: callId,
            name,
            arguments: "",
          },
        });
      }
      sendEvent("response.function_call_arguments.done", {
        item_id: st.id,
        output_index: st.outIdx,
        name,
        arguments: argsStr,
      });
      const item = {
        id: st.id,
        type: "function_call",
        status: "completed",
        call_id: callId,
        name,
        arguments: argsStr,
      };
      outputItems.push(item);
      sendEvent("response.output_item.done", { output_index: st.outIdx, item });
    }
  };

  for await (const chunk of stream) {
    if (!chunk || typeof chunk !== "object") continue;
    const idx = typeof chunk.index === "number" ? chunk.index : 0;
    switch (chunk.type) {
      case "block-start": {
        if (chunk.blockType === "reasoning") ensureReasoning(idx);
        else if (chunk.blockType === "text") ensureText(idx);
        break;
      }
      case "reasoning-delta": {
        const st = ensureReasoning(idx);
        const delta = String(chunk.text || "");
        if (delta) {
          st.text += delta;
          sendEvent("response.reasoning_summary_text.delta", {
            item_id: st.id,
            output_index: st.outIdx,
            summary_index: 0,
            delta,
          });
        }
        break;
      }
      case "text-delta": {
        const st = ensureText(idx);
        const delta = String(chunk.text || "");
        if (delta) {
          st.text += delta;
          sendEvent("response.output_text.delta", {
            item_id: st.id,
            output_index: st.outIdx,
            content_index: 0,
            delta,
          });
        }
        break;
      }
      case "tool-call-delta": {
        const st = ensureToolCall(idx, chunk.id, chunk.name);
        const delta = String(chunk.argumentsDelta || "");
        if (delta) {
          st.argsStr += delta;
          if (!st.isCustom && st.addedSent) {
            sendEvent("response.function_call_arguments.delta", {
              item_id: st.id,
              output_index: st.outIdx,
              delta,
            });
          }
        }
        break;
      }
      case "block-end": {
        const b = chunk.block;
        if (!b || typeof b !== "object") break;
        let st = blocks.get(idx);
        if (!st) {
          if (b.type === "reasoning") st = ensureReasoning(idx);
          else if (b.type === "text") st = ensureText(idx);
          else if (b.type === "tool-call") st = ensureToolCall(idx, b.id, b.name);
        }
        finalizeState(st, b);
        break;
      }
      case "usage": {
        usage = mapUsage(chunk.usage);
        break;
      }
      default:
        break;
    }
  }

  for (const st of blocks.values()) {
    finalizeState(st);
  }

  const finalResp = {
    id: responseId,
    object: "response",
    created_at: createdAt,
    status: "completed",
    model: modelSlug,
    output: outputItems,
    usage,
  };

  if (streamMode) {
    sendEvent("response.completed", { response: finalResp });
    res.end();
  } else {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(finalResp));
  }
}

export async function startLlmBridge({
  llm,
  routes,
  sessionId = "",
  codexHome = resolveCodexHome(),
  catalogTemplate = undefined,
} = {}) {
  if (!llm || typeof llm.prepareCall !== "function") {
    throw new Error("codex_subagent: DSH LlmRuntime (ctx.llm) is unavailable; cannot bridge Codex CLI requests.");
  }
  if (!routes?.primary?.provider || !routes?.primary?.model) {
    throw new Error("codex_subagent: primary DSH model route is required to start the bridge.");
  }

  const token = crypto.randomBytes(32).toString("hex");
  const tmpDir = fs.mkdtempSync(path.join(safeTmpBase(), "dsh-codex-bridge-"));
  const catalogPath = path.join(tmpDir, "catalog.json");
  const catalogDoc = buildBridgeCatalogDocument({ codexHome, template: catalogTemplate });
  fs.writeFileSync(catalogPath, JSON.stringify(catalogDoc), "utf8");

  const inflightControllers = new Set();

  const server = http.createServer(async (req, res) => {
    if (!safeTokenEqual(req.headers?.authorization, token)) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "unauthorized", type: "authentication_error" } }));
      return;
    }

    const method = String(req.method || "").toUpperCase();
    const pathname = (() => {
      try { return new URL(req.url || "/", "http://127.0.0.1").pathname; } catch { return ""; }
    })();

    if (method !== "POST" || (pathname !== "/v1/responses" && pathname !== "/responses")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `unsupported endpoint: ${method} ${pathname}`, type: "invalid_request_error" } }));
      return;
    }

    const bodyRes = await readJsonBody(req);
    if (!bodyRes.ok) {
      res.writeHead(bodyRes.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: bodyRes.message, type: "invalid_request_error" } }));
      return;
    }

    const body = bodyRes.body || {};
    const requestedSlug = String(body.model || PRIMARY_MODEL_SLUG).trim();
    const targetRoute = requestedSlug === SUBAGENT_MODEL_SLUG && routes.subagent
      ? routes.subagent
      : routes.primary;

    const translated = translateResponsesRequestToDsh(body);
    const effectiveEffort = targetRoute.reasoningEffort || translated.requestedEffort || "";

    const controller = new AbortController();
    inflightControllers.add(controller);
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.on("close", onClose);

    const responseId = `resp_${crypto.randomBytes(8).toString("hex")}`;
    const streamMode = body.stream !== false;

    try {
      const proposed = {
        provider: targetRoute.provider,
        model: targetRoute.model,
        ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
        ...(translated.maxTokens ? { maxTokens: translated.maxTokens } : {}),
      };
      const prepared = await llm.prepareCall(proposed, controller.signal);
      const callOptions = {
        ...(prepared?.config || proposed),
        messages: translated.messages,
        ...(translated.system ? { system: translated.system } : {}),
        ...(translated.tools.length > 0 ? { tools: translated.tools } : {}),
        ...(sessionId ? { sessionId } : {}),
        purpose: "codex-subagent-bridge",
        signal: controller.signal,
      };
      const stream = prepared.stream(callOptions);
      await writeResponsesStream(res, {
        responseId,
        modelSlug: requestedSlug,
        stream,
        customToolNames: translated.customToolNames,
        namespaceReverseMap: translated.namespaceReverseMap,
        streamMode,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({
          error: {
            message: `DSH LLM (${targetRoute.provider}/${targetRoute.model}) failed: ${msg}`,
            type: "dsh_llm_error",
            code: err?.code || "DSH_LLM_ERROR",
          },
        }));
      } else if (!res.writableEnded) {
        res.write(`event: response.failed\ndata: ${JSON.stringify({ type: "response.failed", response: { id: responseId, status: "failed", error: { message: msg, code: err?.code || "DSH_LLM_ERROR" } } })}\n\n`);
        res.end();
      }
    } finally {
      req.off("close", onClose);
      inflightControllers.delete(controller);
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const c of inflightControllers) {
      try { c.abort(); } catch {}
    }
    inflightControllers.clear();
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      } catch {
        resolve();
      }
    });
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  };

  return {
    baseUrl,
    token,
    envKey: BRIDGE_ENV_KEY,
    catalogPath,
    primarySlug: PRIMARY_MODEL_SLUG,
    subagentSlug: SUBAGENT_MODEL_SLUG,
    close,
  };
}
