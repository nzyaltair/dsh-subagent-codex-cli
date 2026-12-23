import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  buildCodexArgs,
  classifyCodexFailure,
  createJsonlAccumulator,
  ingestCodexJsonlLine,
  killProcessTree,
  resolveConfinedCwd,
  resolveConfinedImages,
  runCodexTask,
} from "../lib/codex-runner.js";

test("buildCodexArgs builds fresh exec command with primary and subagent overrides", () => {
  const res = buildCodexArgs({
    cwd: "D:\\repo",
    mode: "write",
    config: {
      model: "gpt-6.2-sol",
      reasoningEffort: "high",
      subagentsEnabled: true,
      subagentModel: "gpt-5.5",
      subagentReasoningEffort: "low",
    },
  });
  assert.equal(res.isResume, false);
  assert.equal(res.sandboxMode, "workspace-write");
  assert.deepEqual(res.args, [
    "exec",
    "--json",
    "-C",
    "D:\\repo",
    "-s",
    "workspace-write",
    "--skip-git-repo-check",
    "--subagents",
    "-c",
    'approval_policy="never"',
    "--model",
    "gpt-6.2-sol",
    "-c",
    'model_reasoning_effort="high"',
    "-c",
    'agents.default_subagent_model="gpt-5.5"',
    "-c",
    'agents.default_subagent_reasoning_effort="low"',
    "-",
  ]);
});

test("buildCodexArgs disables subagents cleanly and uses valid resume flags", () => {
  const disabled = buildCodexArgs({
    cwd: "D:\\repo",
    mode: "read-only",
    config: {
      model: "gpt-6.2-sol",
      subagentsEnabled: false,
      subagentModel: "gpt-5.5",
    },
  });
  assert.ok(disabled.args.includes("--no-subagents"));
  assert.ok(!disabled.args.some((a) => a.includes("default_subagent_model")));
  assert.equal(disabled.args[disabled.args.indexOf("-s") + 1], "read-only");

  const resumed = buildCodexArgs({
    cwd: "D:\\repo",
    mode: "write",
    codexSessionId: "0195-uuid-thread",
    config: {
      model: "gpt-6.3-astra",
      reasoningEffort: "xhigh",
      subagentsEnabled: true,
      subagentModel: "gpt-5.5",
      subagentReasoningEffort: "medium",
    },
  });
  assert.equal(resumed.isResume, true);
  assert.equal(resumed.args[0], "exec");
  assert.equal(resumed.args[1], "resume");
  assert.ok(!resumed.args.includes("-C"));
  assert.ok(!resumed.args.includes("--subagents"));
  assert.ok(resumed.args.includes('sandbox_mode="workspace-write"'));
  assert.equal(resumed.args[resumed.args.length - 2], "0195-uuid-thread");
  assert.equal(resumed.args[resumed.args.length - 1], "-");
});

test("resolveConfinedCwd enforces workspace confinement and rejects escapes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-codex-cwd-"));
  const sub = path.join(root, "packages", "app");
  fs.mkdirSync(sub, { recursive: true });
  try {
    assert.equal(resolveConfinedCwd({ workspaceRoot: root, mode: "write" }), path.resolve(root));
    assert.equal(resolveConfinedCwd({ workspaceRoot: root, workdir: "packages/app", mode: "write" }), path.resolve(sub));
    assert.throws(
      () => resolveConfinedCwd({ workspaceRoot: root, workdir: "..\\..\\outside", mode: "write" }),
      /escapes the active workspace root/,
    );
    assert.throws(
      () => resolveConfinedCwd({ workspaceRoot: "", mode: "write" }),
      /requires an active DSH workspace/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("ingestCodexJsonlLine parses thread id, commands, file changes, subagents, and final message", () => {
  const acc = createJsonlAccumulator();
  ingestCodexJsonlLine(acc, JSON.stringify({ type: "thread.started", thread_id: "thr_abc" }));
  ingestCodexJsonlLine(
    acc,
    JSON.stringify({
      type: "item.completed",
      item: { type: "command_execution", command: "npm test", exit_code: 0 },
    }),
  );
  ingestCodexJsonlLine(
    acc,
    JSON.stringify({
      type: "item.completed",
      item: { type: "file_change", changes: [{ path: "src/app.js" }] },
    }),
  );
  ingestCodexJsonlLine(
    acc,
    JSON.stringify({
      type: "item.started",
      item: { type: "collab_tool_call", agent_name: "explorer" },
    }),
  );
  ingestCodexJsonlLine(
    acc,
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text: "All tests pass." },
    }),
  );

  assert.equal(acc.codexSessionId, "thr_abc");
  assert.equal(acc.commands.length, 1);
  assert.deepEqual([...acc.files], ["src/app.js"]);
  assert.deepEqual(acc.subagents, ["explorer"]);
  assert.equal(acc.lastMessage, "All tests pass.");
});

test("runCodexTask returns CODEX_SESSION_NOT_FOUND cleanly when resume fails", async () => {
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 99999;
    child.kill = () => {};
    process.nextTick(() => {
      child.stderr.end("Error: thread not found for id old-thread-1");
      child.stdout.end();
      child.emit("close", 1);
    });
    return child;
  };

  const res = await runCodexTask({
    binaryPath: "codex.exe",
    prompt: "fix the typo",
    cwd: process.cwd(),
    mode: "write",
    codexSessionId: "old-thread-1",
    spawnImpl: fakeSpawn,
  });

  assert.equal(res.ok, false);
  assert.equal(res.code, "CODEX_SESSION_NOT_FOUND");
  assert.equal(res.codexSessionId, null);
});

test("buildCodexArgs and runCodexTask apply providerOverride via -c flags and child-only extraEnv", async () => {
  const override = {
    alias: "dsh_neonexus_ds_145",
    name: "Neonexus 不降智GPT",
    baseUrl: "https://aeroaxiom.space/v1",
    wireApi: "responses",
    envKey: "DSH_CODEX_PROVIDER_API_KEY",
  };
  const execBuilt = buildCodexArgs({
    cwd: "D:\\repo",
    mode: "write",
    config: { model: "gpt-6.2-sol" },
    providerOverride: override,
  });
  assert.ok(execBuilt.args.includes('model_provider="dsh_neonexus_ds_145"'));
  assert.ok(execBuilt.args.includes('model_providers.dsh_neonexus_ds_145.base_url="https://aeroaxiom.space/v1"'));
  assert.ok(execBuilt.args.includes('model_providers.dsh_neonexus_ds_145.wire_api="responses"'));
  assert.ok(execBuilt.args.includes('model_providers.dsh_neonexus_ds_145.env_key="DSH_CODEX_PROVIDER_API_KEY"'));
  assert.ok(execBuilt.args.includes("model_providers.dsh_neonexus_ds_145.requires_openai_auth=false"));

  const resumeBuilt = buildCodexArgs({
    cwd: "D:\\repo",
    mode: "write",
    codexSessionId: "thr-1",
    config: { model: "gpt-6.2-sol" },
    providerOverride: override,
  });
  assert.equal(resumeBuilt.isResume, true);
  assert.ok(resumeBuilt.args.includes('model_provider="dsh_neonexus_ds_145"'));

  let capturedArgs = null;
  let capturedEnv = null;
  const fakeSpawn = (_cmd, args, opts) => {
    capturedArgs = args;
    capturedEnv = opts.env;
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 88888;
    child.kill = () => {};
    process.nextTick(() => {
      child.stdout.end(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ok" } }) + "\n");
      child.stderr.end();
      child.emit("close", 0);
    });
    return child;
  };

  const res = await runCodexTask({
    binaryPath: "codex.exe",
    prompt: "hello",
    cwd: process.cwd(),
    mode: "read-only",
    config: { model: "gpt-6.2-sol" },
    providerOverride: override,
    extraEnv: { DSH_CODEX_PROVIDER_API_KEY: "sk-secret-runtime-only" },
    env: { PATH: "C:\\Windows" },
    spawnImpl: fakeSpawn,
  });
  assert.equal(res.ok, true);
  assert.equal(capturedEnv.DSH_CODEX_PROVIDER_API_KEY, "sk-secret-runtime-only");
  assert.ok(!capturedArgs.some((a) => String(a).includes("sk-secret-runtime-only")));
});

test("buildCodexArgs applies bridgeConfig with model_catalog_json, dsh_bridge, and primary/subagent slugs", () => {
  const built = buildCodexArgs({
    cwd: "D:\\repo",
    mode: "write",
    config: { reasoningEffort: "high", subagentsEnabled: true, subagentReasoningEffort: "low" },
    bridgeConfig: {
      baseUrl: "http://127.0.0.1:43210/v1",
      envKey: "DSH_CODEX_BRIDGE_TOKEN",
      catalogPath: "C:\\Temp\\catalog.json",
      primarySlug: "dsh-primary",
      subagentSlug: "dsh-subagent",
    },
  });
  assert.ok(built.args.includes('model_catalog_json="C:\\\\Temp\\\\catalog.json"'));
  assert.ok(built.args.includes('model_provider="dsh_bridge"'));
  assert.ok(built.args.includes('model_providers.dsh_bridge.base_url="http://127.0.0.1:43210/v1"'));
  assert.ok(built.args.includes("model_providers.dsh_bridge.supports_websockets=false"));
  assert.ok(built.args.includes('model_providers.dsh_bridge.env_key="DSH_CODEX_BRIDGE_TOKEN"'));
  const mIdx = built.args.indexOf("--model");
  assert.equal(built.args[mIdx + 1], "dsh-primary");
  assert.ok(built.args.includes('agents.default_subagent_model="dsh-subagent"'));
});

test("buildCodexArgs supports --ephemeral (forcing non-resume) and -i images", () => {
  const eph = buildCodexArgs({
    cwd: "D:\\repo",
    mode: "read-only",
    codexSessionId: "existing-thr-1",
    ephemeral: true,
    images: ["D:\\repo\\shot1.png", "D:\\repo\\shot2.webp"],
    config: { model: "gpt-6.2-sol" },
  });
  assert.equal(eph.isResume, false);
  assert.equal(eph.ephemeral, true);
  assert.ok(eph.args.includes("--ephemeral"));
  assert.equal(eph.args[eph.args.indexOf("-s") + 1], "read-only");
  assert.equal(eph.args.filter((a) => a === "-i").length, 2);
  assert.ok(eph.args.includes("D:\\repo\\shot1.png"));
  assert.ok(eph.args.includes("D:\\repo\\shot2.webp"));

  const resumedImg = buildCodexArgs({
    cwd: "D:\\repo",
    mode: "write",
    codexSessionId: "existing-thr-1",
    images: ["D:\\repo\\shot1.png"],
    config: { model: "gpt-6.2-sol" },
  });
  assert.equal(resumedImg.isResume, true);
  assert.ok(!resumedImg.args.includes("--ephemeral"));
  assert.equal(resumedImg.args[resumedImg.args.indexOf("-i") + 1], "D:\\repo\\shot1.png");
});

test("resolveConfinedImages validates existence, extension, regular file, and max count", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-codex-imgs-"));
  const subDir = path.join(dir, "nested");
  fs.mkdirSync(subDir);
  const pngPath = path.join(dir, "ui.png");
  const txtPath = path.join(dir, "notes.txt");
  fs.writeFileSync(pngPath, "fake-png");
  fs.writeFileSync(txtPath, "hello");
  try {
    assert.deepEqual(resolveConfinedImages({ cwd: dir, images: ["ui.png", pngPath] }), [pngPath]);
    assert.throws(() => resolveConfinedImages({ cwd: dir, images: ["missing.png"] }), /does not exist/);
    assert.throws(() => resolveConfinedImages({ cwd: dir, images: ["notes.txt"] }), /unsupported image format/);
    assert.throws(() => resolveConfinedImages({ cwd: dir, images: ["nested"] }), /unsupported image format/);
    const dirAsPng = path.join(dir, "folder.png");
    fs.mkdirSync(dirAsPng);
    assert.throws(() => resolveConfinedImages({ cwd: dir, images: ["folder.png"] }), /not a regular file/);
    const tooMany = Array.from({ length: 9 }, () => pngPath);
    assert.throws(() => resolveConfinedImages({ cwd: dir, images: tooMany }), /at most 8 images/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("classifyCodexFailure distinguishes credits, rate limit with future reset filtering, auth, and execution errors", () => {
  const now = Date.parse("2026-12-23T10:00:00.000Z");

  const credits = classifyCodexFailure({
    combinedError: "Error 429: workspace credits exhausted; insufficient_quota",
    now,
  });
  assert.equal(credits.code, "CODEX_CREDITS_EXHAUSTED");
  assert.equal(credits.failureMeta.category, "credits_exhausted");
  assert.equal(credits.failureMeta.retryable, false);

  const rateLimited = classifyCodexFailure({
    combinedError: "Error 429: usage limit reached on your account",
    rateLimit: {
      candidates: [
        { window: "5h", resetAtMs: Date.parse("2026-12-23T09:00:00.000Z"), usedPercent: 100, retryAfterSec: null },
        { window: "weekly", resetAtMs: Date.parse("2026-12-25T10:00:00.000Z"), usedPercent: 100, retryAfterSec: null },
      ],
    },
    now,
  });
  assert.equal(rateLimited.code, "CODEX_RATE_LIMITED");
  assert.equal(rateLimited.failureMeta.limitWindow, "weekly");
  assert.equal(rateLimited.failureMeta.resetAt, "2026-12-25T10:00:00.000Z");
  assert.equal(rateLimited.failureMeta.retryable, false);

  const textReset = classifyCodexFailure({
    combinedError: "Too many requests (5-hour limit). Try again in 15 minutes.",
    now,
  });
  assert.equal(textReset.code, "CODEX_RATE_LIMITED");
  assert.equal(textReset.failureMeta.limitWindow, "5h");
  assert.equal(textReset.failureMeta.retryAfterSec, 900);
  assert.equal(textReset.failureMeta.resetAt, "2026-12-23T10:15:00.000Z");

  const auth = classifyCodexFailure({
    combinedError: "HTTP 401 Unauthorized: invalid_api_key",
    now,
  });
  assert.equal(auth.code, "CODEX_AUTH_FAILED");
  assert.equal(auth.failureMeta.retryable, false);

  const generic = classifyCodexFailure({
    combinedError: "SyntaxError: unexpected token",
    exitCode: 1,
    now,
  });
  assert.equal(generic.code, "NON_ZERO_EXIT");
  assert.equal(generic.failureMeta.retryable, true);

  // Bare numbers like line 429 or warning counts 401/403 must not false-positive as HTTP errors
  const line429 = classifyCodexFailure({
    combinedError: "SyntaxError at src/app.js line 429 col 12",
    exitCode: 1,
    now,
  });
  assert.equal(line429.code, "NON_ZERO_EXIT");

  const counts401403 = classifyCodexFailure({
    combinedError: "Found 401 warnings and 403 notices during lint",
    exitCode: 1,
    now,
  });
  assert.equal(counts401403.code, "NON_ZERO_EXIT");

  const status403 = classifyCodexFailure({
    combinedError: "request failed with status=403",
    exitCode: 1,
    now,
  });
  assert.equal(status403.code, "CODEX_AUTH_FAILED");

  // Real codex-cli 0.179.0 resume error format: no rollout found for thread id ...
  const realResumeErr = classifyCodexFailure({
    combinedError: "Error: thread/resume: thread/resume failed: no rollout found for thread id 01950000-0000-7000-8000-000000000001 (code -32600)",
    isResume: true,
    exitCode: 1,
    now,
  });
  assert.equal(realResumeErr.code, "CODEX_SESSION_NOT_FOUND");
});

test("runCodexTask watchdogs detect startup stall and idle stall without tripping active streams", async () => {
  // Startup stall
  const startupSpawn = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 70001;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => {
      child.exitCode = 1;
      process.nextTick(() => child.emit("close", 1));
    };
    return child;
  };
  const startupRes = await runCodexTask({
    binaryPath: "codex",
    prompt: "stall on startup",
    cwd: process.cwd(),
    startupTimeoutMs: 40,
    idleTimeoutMs: 500,
    platform: "linux",
    spawnImpl: startupSpawn,
  });
  assert.equal(startupRes.ok, false);
  assert.equal(startupRes.code, "CODEX_STARTUP_STALLED");
  assert.equal(startupRes.failureMeta.category, "startup_stalled");

  // Idle stall after start
  const idleSpawn = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 70002;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => {
      child.exitCode = 1;
      process.nextTick(() => child.emit("close", 1));
    };
    process.nextTick(() => {
      child.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "thr_idle" }) + "\n");
    });
    return child;
  };
  const idleRes = await runCodexTask({
    binaryPath: "codex",
    prompt: "stall mid-run",
    cwd: process.cwd(),
    startupTimeoutMs: 500,
    idleTimeoutMs: 50,
    platform: "linux",
    spawnImpl: idleSpawn,
  });
  assert.equal(idleRes.ok, false);
  assert.equal(idleRes.code, "CODEX_IDLE_TIMEOUT");
  assert.equal(idleRes.failureMeta.category, "idle_timeout");

  // Hung pipe after Windows taskkill (child never emits close) still settles within postKillGraceMs
  const hungPipeRes = await runCodexTask({
    binaryPath: "codex.exe",
    prompt: "hung pipe",
    cwd: process.cwd(),
    startupTimeoutMs: 35,
    idleTimeoutMs: 0,
    postKillGraceMs: 25,
    platform: "win32",
    execFileImpl: (_cmd, _args, _opts, cb) => setTimeout(() => cb(null, "", ""), 10),
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.pid = 70003;
      child.exitCode = null;
      child.signalCode = null;
      child.kill = () => {};
      return child;
    },
  });
  assert.equal(hungPipeRes.ok, false);
  assert.equal(hungPipeRes.code, "CODEX_STARTUP_STALLED");
});

test("killProcessTree skips taskkill on already-exited Windows child and awaits teardown when running", async () => {
  let called = 0;
  const mockExecFile = (_cmd, _args, _opts, cb) => {
    called += 1;
    setTimeout(() => cb(null, "", ""), 25);
  };

  await killProcessTree({ pid: 1234, killed: false, exitCode: 0, signalCode: null }, "win32", mockExecFile);
  assert.equal(called, 0);

  let finished = false;
  const p = killProcessTree({ pid: 5678, killed: false, exitCode: null, signalCode: null }, "win32", mockExecFile)
    .then(() => { finished = true; });
  assert.equal(called, 1);
  assert.equal(finished, false);
  await p;
  assert.equal(finished, true);
});

test("ingestCodexJsonlLine tracks structured subagentDetails and replaces disabled effort with configured effort", () => {
  const acc = createJsonlAccumulator();
  const ctx = { configuredSubagentModel: "gpt-5.5", configuredSubagentEffort: "persistent" };

  ingestCodexJsonlLine(
    acc,
    JSON.stringify({
      type: "item.started",
      item: { type: "collab_tool_call", id: "sa-1", agent_name: "explorer", effort: "disabled", tool: "grep" },
    }),
    ctx,
  );
  assert.equal(acc.subagentDetails.length, 1);
  assert.equal(acc.subagentDetails[0].status, "running");
  assert.equal(acc.subagentDetails[0].model, "gpt-5.5");
  assert.equal(acc.subagentDetails[0].effort, "persistent");
  assert.equal(acc.subagentDetails[0].lastAction, "grep");

  ingestCodexJsonlLine(
    acc,
    JSON.stringify({
      type: "item.completed",
      item: { type: "collab_tool_call", id: "sa-1", agent_name: "explorer", status: "interrupted" },
    }),
    ctx,
  );
  assert.equal(acc.subagentDetails.length, 1);
  assert.equal(acc.subagentDetails[0].status, "interrupted");
  assert.deepEqual(acc.subagents, ["explorer"]);
});

test("runCodexTask falls back to subagentDisplay or primary config when subagent event omits model/effort", async () => {
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 70004;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => {};
    process.nextTick(() => {
      child.stdout.write(
        JSON.stringify({ type: "item.started", item: { type: "collab_tool_call", id: "s-sub", agent_name: "worker", effort: "disabled" } }) + "\n",
      );
      child.stdout.end(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "done" } }) + "\n");
      child.stderr.end();
      child.emit("close", 0);
    });
    return child;
  };

  const viaDisplay = await runCodexTask({
    binaryPath: "codex.exe",
    prompt: "delegate",
    cwd: process.cwd(),
    config: { model: "", reasoningEffort: "", subagentModel: "", subagentReasoningEffort: "" },
    subagentDisplay: { model: "deepseek-reasoner", reasoningEffort: "high" },
    spawnImpl: fakeSpawn,
  });
  assert.equal(viaDisplay.ok, true);
  assert.equal(viaDisplay.subagentDetails.length, 1);
  assert.equal(viaDisplay.subagentDetails[0].model, "deepseek-reasoner");
  assert.equal(viaDisplay.subagentDetails[0].effort, "high");
  assert.equal(viaDisplay.subagentDetails[0].status, "completed");

  const viaPrimaryInherit = await runCodexTask({
    binaryPath: "codex.exe",
    prompt: "delegate",
    cwd: process.cwd(),
    config: { model: "gpt-6.3-astra", reasoningEffort: "persistent", subagentModel: "", subagentReasoningEffort: "" },
    spawnImpl: fakeSpawn,
  });
  assert.equal(viaPrimaryInherit.subagentDetails[0].model, "gpt-6.3-astra");
  assert.equal(viaPrimaryInherit.subagentDetails[0].effort, "persistent");
});
