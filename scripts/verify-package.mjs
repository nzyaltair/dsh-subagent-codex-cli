// Lightweight package hygiene & manifest verification script.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
assert(pkg.name === "dsh-subagent-codex-cli", "package name mismatch");
assert(pkg.type === "module", "package must be ESM");
assert(
  Array.isArray(pkg.files) && !pkg.files.some((entry) => /^docs(?:\/|$)/i.test(String(entry || "").trim())),
  "package.json files must not include docs/",
);
assert(pkg.dsh?.bundle?.patch === "cordis.patch.yml", "missing dsh.bundle.patch");
assert(pkg.dsh?.client?.platform === "web", "missing dsh.client.platform");
assert(pkg.dsh?.client?.immediately !== true, "dsh.client.immediately must not be true for slot plugins");
assert(
  Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-slots"),
  "dsh.client.inject must include @deepseek-ai/dsh-client-ui-slots",
);

const requiredFiles = [
  "cordis.patch.yml",
  "lib/bundle.js",
  "lib/host.js",
  "lib/host-auth.js",
  "lib/dsh-models.js",
  "lib/llm-bridge.js",
  "lib/store.js",
  "lib/codex-discovery.js",
  "lib/codex-runner.js",
  "lib/codex-tool.js",
  "lib/client.js",
  "README.md",
];
for (const rel of requiredFiles) {
  assert(fs.existsSync(path.join(root, rel)), `missing required file: ${rel}`);
}

const patchText = fs.readFileSync(path.join(root, "cordis.patch.yml"), "utf8");
assert(patchText.includes("id: preset-codex-cli-subagent"), "cordis.patch.yml missing preset row");
assert(patchText.includes("id: codex-cli-subagent"), "cordis.patch.yml missing preset id");
assert(patchText.includes("name: 'dsh-subagent-codex-cli/tool'"), "cordis.patch.yml missing tool plugin");
assert(patchText.includes("id: codex-subagent-host"), "cordis.patch.yml missing host plugin");

// Strictly verify YAML indentation & block scalars in cordis.patch.yml so broken block scalars
// (like an under-indented line inside `suffix: |-`) fail verification immediately.
{
  const patchLines = patchText.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < patchLines.length; i += 1) {
    const line = patchLines[i];
    assert(!line.startsWith("\t"), `cordis.patch.yml line ${i + 1}: tab indentation is not allowed in YAML`);
    const blockMatch = line.match(/^( *)([^#\n]*?):\s*[|>][-+]?\s*$/);
    if (!blockMatch) continue;
    const keyIndent = blockMatch[1].length;
    let blockIndent = null;
    for (let j = i + 1; j < patchLines.length; j += 1) {
      const next = patchLines[j];
      if (next.trim() === "") continue;
      const nextIndent = next.match(/^ */)[0].length;
      if (blockIndent === null) {
        assert(
          nextIndent > keyIndent,
          `cordis.patch.yml line ${j + 1}: block scalar body must be indented deeper than key at line ${i + 1}`,
        );
        blockIndent = nextIndent;
        continue;
      }
      if (nextIndent < blockIndent) {
        // Leaving the block scalar is only valid if the line aligns with an outer YAML structure
        // (a mapping key or sequence item at <= keyIndent).
        assert(
          nextIndent <= keyIndent && /^\s*(?:-\s+|[A-Za-z0-9_"'@-]+\s*:)/.test(next),
          `cordis.patch.yml line ${j + 1}: under-indented line (col ${nextIndent + 1} < block col ${blockIndent + 1}) breaks block scalar started at line ${i + 1}: ${next.trim()}`,
        );
        i = j - 1;
        break;
      }
    }
  }
}

// DSH's plan-mode plugin refuses an empty guidance section, which would make the preset fail to load.
const planModeEntry = patchText.match(/- id: plan-mode\b[\s\S]*?(?=\n\s*- id: )/);
assert(planModeEntry, "cordis.patch.yml missing plan-mode entry");
const planSection = planModeEntry[0].match(/^\s+section:\s*\|-\s*\n([\s\S]+)$/m);
assert(
  planSection && planSection[1].split("\n").some((line) => line.trim().length > 0),
  "plan-mode config.section must be a non-empty block scalar",
);

// Ensure every ESM export loads cleanly without syntax errors.
for (const modPath of ["./lib/bundle.js", "./lib/host.js", "./lib/dsh-models.js", "./lib/llm-bridge.js", "./lib/codex-tool.js", "./lib/codex-discovery.js", "./lib/codex-runner.js", "./lib/store.js"]) {
  const mod = await import(new URL(`../${modPath}`, import.meta.url));
  assert(mod && typeof mod === "object", `failed to import ${modPath}`);
}

// Verify client.js is syntactically valid and calls window.__ModuleLoader__.load
const clientSrc = fs.readFileSync(path.join(root, "lib/client.js"), "utf8");
assert(clientSrc.includes("window.__ModuleLoader__.load"), "client.js missing __ModuleLoader__ wrapper");
new Function(clientSrc);

console.log("OK: package manifest, Cordis patch, ESM exports, and client.js verified.");
