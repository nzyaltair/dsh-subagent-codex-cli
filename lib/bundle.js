// Root Cordis bundle entry for dsh-subagent-codex-cli.
import hostPlugin from "./host.js";

export const name = "dsh-subagent-codex-cli";
export const inject = [];

export function apply(ctx, config = {}) {
  const cfg = config && typeof config === "object" ? config : {};
  try {
    ctx.plugin(hostPlugin, cfg);
  } catch (err) {
    try {
      console.error("[dsh-subagent-codex-cli] failed to mount host plugin:", err?.message || err);
    } catch {}
  }
}

export default { name, inject, apply };
