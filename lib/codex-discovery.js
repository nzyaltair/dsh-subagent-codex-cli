// Local Codex CLI binary discovery, live model catalog loading, and read-only config.toml inspection.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const FALLBACK_EFFORTS = Object.freeze([
  { effort: "low", description: "Fast responses with lighter reasoning" },
  { effort: "medium", description: "Balances speed and reasoning depth" },
  { effort: "high", description: "Greater reasoning depth for complex problems" },
  { effort: "xhigh", description: "Extra high reasoning depth" },
]);

export const FALLBACK_MODELS = Object.freeze([
  {
    slug: "gpt-5.4",
    displayName: "GPT-5.4",
    efforts: FALLBACK_EFFORTS,
    defaultEffort: "medium",
  },
  {
    slug: "gpt-5.4-mini",
    displayName: "GPT-5.4 Mini",
    efforts: FALLBACK_EFFORTS,
    defaultEffort: "low",
  },
]);

function isExistingFile(filePath) {
  if (typeof filePath !== "string" || filePath.trim() === "") return false;
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveCodexHome(env = process.env, homedir = os.homedir()) {
  const custom = typeof env?.CODEX_HOME === "string" ? env.CODEX_HOME.trim() : "";
  return custom ? path.resolve(custom) : path.join(homedir, ".codex");
}

function readWindowsUserPath({ execFileSyncImpl = execFileSync } = {}) {
  try {
    const out = execFileSyncImpl(
      "reg.exe",
      ["query", "HKCU\\Environment", "/v", "Path"],
      { encoding: "utf8", timeout: 2500, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
    );
    const match = String(out).match(/Path\s+REG_(?:EXPAND_)?SZ\s+(.+)/i);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

function expandWinEnvVars(raw, env = process.env) {
  return String(raw || "").replace(/%([^%]+)%/g, (_, name) => {
    const exact = env[name];
    if (typeof exact === "string") return exact;
    const foundKey = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
    return foundKey ? String(env[foundKey]) : `%${name}%`;
  });
}

function splitPathEntries(pathValue, platform, env) {
  if (typeof pathValue !== "string" || pathValue.trim() === "") return [];
  const sep = platform === "win32" ? ";" : ":";
  return pathValue
    .split(sep)
    .map((entry) => entry.trim().replace(/^"|"$/g, ""))
    .filter(Boolean)
    .map((entry) => (platform === "win32" ? expandWinEnvVars(entry, env) : entry));
}

export function candidateBinaryNames(platform = process.platform) {
  return platform === "win32" ? ["codex.exe", "codex.cmd", "codex.bat", "codex"] : ["codex"];
}

export function resolveCodexBinary({
  configuredPath,
  env = process.env,
  platform = process.platform,
  homedir = os.homedir(),
  fileExists = isExistingFile,
  readWinRegistryPath = readWindowsUserPath,
} = {}) {
  const explicit = [
    { path: configuredPath, source: "config" },
    { path: env?.DSH_CODEX_BIN, source: "env" },
  ];
  for (const item of explicit) {
    const p = typeof item.path === "string" ? item.path.trim() : "";
    if (!p) continue;
    if (fileExists(p)) {
      return { found: true, path: path.resolve(p), source: item.source };
    }
    return {
      found: false,
      path: null,
      source: item.source,
      error: `Configured Codex binary not found at: ${p}`,
    };
  }

  const names = candidateBinaryNames(platform);
  const pathKey = Object.keys(env || {}).find((k) => k.toLowerCase() === "path") || "PATH";
  const pathDirs = splitPathEntries(env?.[pathKey], platform, env);
  for (const dir of pathDirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (fileExists(full)) {
        return { found: true, path: full, source: "PATH" };
      }
    }
  }

  if (platform === "win32") {
    const localAppData = env?.LOCALAPPDATA || path.join(homedir, "AppData", "Local");
    const appData = env?.APPDATA || path.join(homedir, "AppData", "Roaming");
    const winFallbacks = [
      path.join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
      path.join(appData, "npm", "codex.cmd"),
      path.join(localAppData, "pnpm", "codex.cmd"),
      path.join(homedir, ".cargo", "bin", "codex.exe"),
    ];
    for (const candidate of winFallbacks) {
      if (fileExists(candidate)) {
        return { found: true, path: candidate, source: "windows-default" };
      }
    }

    const regPath = readWinRegistryPath();
    for (const dir of splitPathEntries(regPath, "win32", env)) {
      for (const name of names) {
        const full = path.join(dir, name);
        if (fileExists(full)) {
          return { found: true, path: full, source: "windows-registry-path" };
        }
      }
    }
  } else {
    const unixFallbacks = [
      path.join(homedir, ".local", "bin", "codex"),
      path.join(homedir, ".npm-global", "bin", "codex"),
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
    ];
    for (const candidate of unixFallbacks) {
      if (fileExists(candidate)) {
        return { found: true, path: candidate, source: "unix-default" };
      }
    }
  }

  return {
    found: false,
    path: null,
    source: "none",
    error: "Local Codex CLI binary not found. Install Codex CLI or set DSH_CODEX_BIN.",
  };
}

export function probeCodexVersion(binaryPath, { execFileSyncImpl = execFileSync } = {}) {
  if (!binaryPath) return null;
  try {
    const out = execFileSyncImpl(binaryPath, ["--version"], {
      encoding: "utf8",
      timeout: 4000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const first = String(out || "").trim().split(/\r?\n/)[0] || "";
    return first || null;
  } catch {
    return null;
  }
}

function stripTomlInlineComment(raw) {
  const s = String(raw || "");
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#") {
      return s.slice(0, i).trim();
    }
  }
  return s.trim();
}

function unquoteTomlString(raw) {
  const v = stripTomlInlineComment(raw);
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) {
    return v.slice(1, -1);
  }
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  return v;
}

function parseProviderSectionId(section) {
  const m = String(section || "").match(/^model_providers\.(.+)$/);
  if (!m) return "";
  return unquoteTomlString(m[1].trim());
}

// Lightweight, strictly read-only extractor for non-secret model/effort, catalog path, and provider metadata in config.toml.
export function parseCodexConfigDefaults(tomlText) {
  const result = {
    model: "",
    reasoningEffort: "",
    subagentModel: "",
    subagentReasoningEffort: "",
    modelCatalogJson: "",
    modelProvider: "",
    localProvider: null,
  };
  if (typeof tomlText !== "string" || tomlText.trim() === "") return result;

  const providersMeta = Object.create(null);
  let section = "";
  const lines = tomlText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.replace(/^\s+/, "");
    if (!line || line.startsWith("#")) continue;

    const secMatch = line.match(/^\[([^\]]+)\]/);
    if (secMatch) {
      section = secMatch[1].trim();
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1].trim();
    const val = unquoteTomlString(kvMatch[2]);

    if (section === "") {
      if (key === "model" && !result.model) result.model = val;
      if (key === "model_reasoning_effort" && !result.reasoningEffort) result.reasoningEffort = val;
      if (key === "model_catalog_json" && !result.modelCatalogJson) result.modelCatalogJson = val;
      if (key === "model_provider" && !result.modelProvider) result.modelProvider = val;
    } else if (section === "agents") {
      if (key === "default_subagent_model" && !result.subagentModel) result.subagentModel = val;
      if (key === "default_subagent_reasoning_effort" && !result.subagentReasoningEffort) {
        result.subagentReasoningEffort = val;
      }
    } else if (section.startsWith("model_providers.")) {
      // Extract only safe display/endpoint fields; never read tokens or secrets.
      if (key !== "name" && key !== "base_url" && key !== "wire_api") continue;
      const pid = parseProviderSectionId(section);
      if (!pid || pid === "__proto__" || pid === "constructor" || pid === "prototype") continue;
      if (!providersMeta[pid]) providersMeta[pid] = { id: pid, name: "", baseUrl: "", wireApi: "" };
      if (key === "name" && !providersMeta[pid].name) providersMeta[pid].name = val;
      if (key === "base_url" && !providersMeta[pid].baseUrl) providersMeta[pid].baseUrl = val;
      if (key === "wire_api" && !providersMeta[pid].wireApi) providersMeta[pid].wireApi = val;
    }
  }

  if (result.modelProvider) {
    const meta = providersMeta[result.modelProvider];
    result.localProvider = meta
      ? { id: meta.id, name: meta.name || meta.id, baseUrl: meta.baseUrl, wireApi: meta.wireApi }
      : { id: result.modelProvider, name: result.modelProvider, baseUrl: "", wireApi: "" };
  }
  return result;
}

export function loadCodexConfigDefaults({
  codexHome = resolveCodexHome(),
  readFileSyncImpl = fs.readFileSync,
} = {}) {
  const configPath = path.join(codexHome, "config.toml");
  try {
    const text = readFileSyncImpl(configPath, "utf8");
    const parsed = parseCodexConfigDefaults(text);
    return {
      found: true,
      path: configPath,
      defaults: parsed,
      localProvider: parsed.localProvider,
    };
  } catch {
    return {
      found: false,
      path: configPath,
      defaults: {
        model: "",
        reasoningEffort: "",
        subagentModel: "",
        subagentReasoningEffort: "",
        modelCatalogJson: "",
        modelProvider: "",
        localProvider: null,
      },
      localProvider: null,
    };
  }
}

export function normalizeModelCatalog(raw) {
  const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.models) ? raw.models : []);
  const seen = new Set();
  const out = [];

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const slug = String(item.slug ?? item.id ?? "").trim();
    if (!slug || seen.has(slug)) continue;
    if (item.visibility === "hide") continue;
    seen.add(slug);

    const displayName = String(item.display_name ?? item.displayName ?? item.name ?? slug).trim() || slug;
    const rawEfforts = Array.isArray(item.supported_reasoning_levels)
      ? item.supported_reasoning_levels
      : (Array.isArray(item.reasoning_efforts) ? item.reasoning_efforts : []);

    const efforts = [];
    const seenEfforts = new Set();
    for (const entry of rawEfforts) {
      const effort = typeof entry === "string"
        ? entry.trim()
        : String(entry?.effort ?? entry?.id ?? "").trim();
      if (!effort || seenEfforts.has(effort)) continue;
      seenEfforts.add(effort);
      efforts.push({
        effort,
        description: typeof entry === "object" && typeof entry?.description === "string"
          ? entry.description.trim()
          : "",
      });
    }

    const defaultEffort = String(item.default_reasoning_level ?? item.defaultEffort ?? "").trim()
      || (efforts[0]?.effort ?? "medium");

    out.push({
      slug,
      displayName,
      efforts: efforts.length > 0 ? efforts : [...FALLBACK_EFFORTS],
      defaultEffort,
    });
  }
  return out;
}

export function loadModelCatalog({
  codexHome = resolveCodexHome(),
  binaryPath = null,
  refresh = false,
  modelCatalogPath = null,
  readFileSyncImpl = fs.readFileSync,
  execFileSyncImpl = execFileSync,
} = {}) {
  const cachePath = path.join(codexHome, "models_cache.json");
  let customCatalogPath = typeof modelCatalogPath === "string" ? modelCatalogPath.trim() : "";
  if (!customCatalogPath) {
    const cfg = loadCodexConfigDefaults({ codexHome, readFileSyncImpl });
    customCatalogPath = cfg.defaults?.modelCatalogJson || "";
  }
  const resolvedCustomCatalogPath = customCatalogPath
    ? (path.isAbsolute(customCatalogPath) ? customCatalogPath : path.resolve(codexHome, customCatalogPath))
    : "";

  if (refresh && binaryPath) {
    try {
      const raw = execFileSyncImpl(binaryPath, ["debug", "models"], {
        encoding: "utf8",
        timeout: 8000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const models = normalizeModelCatalog(JSON.parse(raw));
      if (models.length > 0) {
        return { source: "codex-debug-models", models, updatedAt: new Date().toISOString() };
      }
    } catch {
      // Fall through to model_catalog_json / models_cache.json
    }
  }

  if (resolvedCustomCatalogPath) {
    try {
      const raw = readFileSyncImpl(resolvedCustomCatalogPath, "utf8");
      const models = normalizeModelCatalog(JSON.parse(raw));
      if (models.length > 0) {
        return {
          source: "model_catalog_json",
          path: resolvedCustomCatalogPath,
          models,
          updatedAt: new Date().toISOString(),
        };
      }
    } catch {
      // Fall through to models_cache.json
    }
  }

  try {
    const raw = readFileSyncImpl(cachePath, "utf8");
    const models = normalizeModelCatalog(JSON.parse(raw));
    if (models.length > 0) {
      return { source: "models_cache.json", path: cachePath, models, updatedAt: new Date().toISOString() };
    }
  } catch {
    // Fall through to debug models or fallback
  }

  if (!refresh && binaryPath) {
    try {
      const raw = execFileSyncImpl(binaryPath, ["debug", "models"], {
        encoding: "utf8",
        timeout: 8000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const models = normalizeModelCatalog(JSON.parse(raw));
      if (models.length > 0) {
        return { source: "codex-debug-models", models, updatedAt: new Date().toISOString() };
      }
    } catch {
      // Fall through to built-in fallback
    }
  }

  return {
    source: "fallback",
    models: [...FALLBACK_MODELS],
    updatedAt: new Date().toISOString(),
  };
}
