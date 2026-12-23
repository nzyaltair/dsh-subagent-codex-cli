import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  loadModelCatalog,
  normalizeModelCatalog,
  parseCodexConfigDefaults,
  resolveCodexBinary,
} from "../lib/codex-discovery.js";

test("resolveCodexBinary prefers configuredPath and DSH_CODEX_BIN before PATH", () => {
  const existing = new Set(["C:\\custom\\codex.exe", "C:\\env\\codex.exe", "C:\\path\\codex.exe"]);
  const fileExists = (p) => existing.has(p);

  const fromCfg = resolveCodexBinary({
    configuredPath: "C:\\custom\\codex.exe",
    env: { DSH_CODEX_BIN: "C:\\env\\codex.exe", PATH: "C:\\path" },
    platform: "win32",
    fileExists,
  });
  assert.equal(fromCfg.found, true);
  assert.equal(fromCfg.source, "config");

  const fromEnv = resolveCodexBinary({
    env: { DSH_CODEX_BIN: "C:\\env\\codex.exe", PATH: "C:\\path" },
    platform: "win32",
    fileExists,
  });
  assert.equal(fromEnv.found, true);
  assert.equal(fromEnv.source, "env");
});

test("resolveCodexBinary discovers Windows LocalAppData and Registry Path fallback", () => {
  const expectedWinDefault = path.join(
    "C:\\Users\\Demo\\AppData\\Local",
    "Programs",
    "OpenAI",
    "Codex",
    "bin",
    "codex.exe",
  );
  const res1 = resolveCodexBinary({
    env: { PATH: "C:\\Windows\\System32", LOCALAPPDATA: "C:\\Users\\Demo\\AppData\\Local" },
    platform: "win32",
    homedir: "C:\\Users\\Demo",
    fileExists: (p) => p === expectedWinDefault,
    readWinRegistryPath: () => "",
  });
  assert.equal(res1.found, true);
  assert.equal(res1.source, "windows-default");
  assert.equal(res1.path, expectedWinDefault);

  const regBin = path.join("D:\\Tools\\CodexBin", "codex.exe");
  const res2 = resolveCodexBinary({
    env: { PATH: "C:\\Windows\\System32", LOCALAPPDATA: "C:\\Users\\Demo\\AppData\\Local" },
    platform: "win32",
    homedir: "C:\\Users\\Demo",
    fileExists: (p) => p === regBin,
    readWinRegistryPath: () => "D:\\Other;D:\\Tools\\CodexBin",
  });
  assert.equal(res2.found, true);
  assert.equal(res2.source, "windows-registry-path");
  assert.equal(res2.path, regBin);
});

test("parseCodexConfigDefaults reads root model/effort and [agents] subagent defaults read-only", () => {
  const toml = `
# comment
model = "gpt-6.2-sol" # inline comment
model_reasoning_effort = "high"

[features]
multi_agent = true

[agents]
default_subagent_model = "gpt-5.5"
default_subagent_reasoning_effort = "low"
`;
  const parsed = parseCodexConfigDefaults(toml);
  assert.deepEqual(parsed, {
    model: "gpt-6.2-sol",
    reasoningEffort: "high",
    subagentModel: "gpt-5.5",
    subagentReasoningEffort: "low",
    modelCatalogJson: "",
    modelProvider: "",
    localProvider: null,
  });
});

test("parseCodexConfigDefaults extracts model_catalog_json and non-secret localProvider metadata only", () => {
  const toml = [
    'model = "gpt-6.2-sol"',
    "model_catalog_json = 'C:\\Users\\Demo\\.codex\\cc-switch-model-catalog.json'",
    'model_provider = "custom"',
    "",
    "[model_providers.custom]",
    'name = "AeroAxiom 不降智GPT"',
    'base_url = "https://aeroaxiom.space/v1"',
    'wire_api = "responses"',
    'experimental_bearer_token = "sk-super-secret-do-not-read"',
  ].join("\n");
  const parsed = parseCodexConfigDefaults(toml);
  assert.equal(parsed.modelCatalogJson, "C:\\Users\\Demo\\.codex\\cc-switch-model-catalog.json");
  assert.equal(parsed.modelProvider, "custom");
  assert.deepEqual(parsed.localProvider, {
    id: "custom",
    name: "AeroAxiom 不降智GPT",
    baseUrl: "https://aeroaxiom.space/v1",
    wireApi: "responses",
  });
  assert.ok(!JSON.stringify(parsed).includes("sk-super-secret"));
});

test("normalizeModelCatalog filters hidden models and preserves per-model reasoning efforts", () => {
  const models = normalizeModelCatalog({
    models: [
      {
        slug: "gpt-6.3-astra",
        display_name: "GPT-6.3-Astra",
        supported_reasoning_levels: [
          { effort: "low", description: "Fast" },
          { effort: "max", description: "Deep" },
          { effort: "persistent", description: "Long" },
        ],
        default_reasoning_level: "low",
      },
      {
        slug: "hidden-internal",
        visibility: "hide",
      },
    ],
  });
  assert.equal(models.length, 1);
  assert.equal(models[0].slug, "gpt-6.3-astra");
  assert.deepEqual(
    models[0].efforts.map((e) => e.effort),
    ["low", "max", "persistent"],
  );
});

test("loadModelCatalog reads models_cache.json and falls back gracefully", () => {
  const ok = loadModelCatalog({
    codexHome: "C:\\fake-codex",
    readFileSyncImpl: () => JSON.stringify({
      models: [{ slug: "gpt-6.2-sol", display_name: "GPT-6.2-Sol", supported_reasoning_levels: [{ effort: "high" }] }],
    }),
  });
  assert.equal(ok.source, "models_cache.json");
  assert.equal(ok.models[0].slug, "gpt-6.2-sol");

  const fallback = loadModelCatalog({
    codexHome: "C:\\missing-codex",
    readFileSyncImpl: () => {
      throw new Error("ENOENT");
    },
  });
  assert.equal(fallback.source, "fallback");
  assert.ok(fallback.models.length >= 2);

  const customPath = path.join("C:\\fake-codex", "cc-switch-model-catalog.json");
  const fromCustom = loadModelCatalog({
    codexHome: "C:\\fake-codex",
    readFileSyncImpl: (target) => {
      if (target.endsWith("config.toml")) return `model_catalog_json = '${customPath}'\n`;
      if (target === customPath) {
        return JSON.stringify({ models: [{ slug: "gpt-6.3-astra", display_name: "GPT-6.3-Astra" }] });
      }
      return JSON.stringify({ models: [{ slug: "gpt-5.5" }] });
    },
  });
  assert.equal(fromCustom.source, "model_catalog_json");
  assert.deepEqual(fromCustom.models.map((m) => m.slug), ["gpt-6.3-astra"]);
});
