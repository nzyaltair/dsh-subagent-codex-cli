// Fail-closed DSH host HTTP authentication and JSON helpers.

export const MAX_BODY_BYTES = 16384;

export function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  try {
    if (typeof res.writeHead === "function") {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
    } else {
      res.statusCode = status;
      if (typeof res.setHeader === "function") {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.setHeader("cache-control", "no-store");
      }
    }
    res.end(text);
  } catch {
    try { res.end(); } catch {}
  }
}

export function readBody(req, maxBytes = MAX_BODY_BYTES, timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (!req || req.aborted || req.destroyed) {
      resolve({ ok: false, aborted: true });
      return;
    }
    if (req.readableEnded) {
      resolve({ ok: true, text: "" });
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    let timer;
    const noop = () => {};

    const detach = (keepErrorGuard) => {
      const off = typeof req.off === "function"
        ? req.off.bind(req)
        : (typeof req.removeListener === "function" ? req.removeListener.bind(req) : null);
      if (!off) return;
      try {
        off("data", onData);
        off("end", onEnd);
        off("aborted", onAbort);
        off("error", onError);
        off("close", onClose);
        if (keepErrorGuard && typeof req.on === "function") req.on("error", noop);
      } catch {}
    };

    const finish = (value, keepErrorGuard) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      detach(keepErrorGuard);
      resolve(value);
    };

    const onData = (chunk) => {
      if (settled) return;
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) {
        try { if (typeof req.pause === "function") req.pause(); } catch {}
        finish({ ok: false, tooLarge: true }, true);
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    };
    const onEnd = () => finish({ ok: true, text: Buffer.concat(chunks).toString("utf8") }, false);
    const onAbort = () => finish({ ok: false, aborted: true }, false);
    const onError = () => finish({ ok: false, aborted: true }, false);
    const onClose = () => {
      if (!settled && req.complete !== true) finish({ ok: false, aborted: true }, false);
    };

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => finish({ ok: false, aborted: true }, true), timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("aborted", onAbort);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

export function normalizeHost(rawHost, protocol) {
  const trimmed = String(rawHost ?? "").trim();
  if (trimmed.length === 0 || /[\\/@?#\s]/.test(trimmed)) return "";
  try {
    const proto = protocol === "https:" ? "https:" : "http:";
    const parsed = new URL(`${proto}//${trimmed}`);
    if (parsed.username !== "" || parsed.password !== "" || parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
      return "";
    }
    return parsed.host.toLowerCase();
  } catch {
    return "";
  }
}

export function readService(ctx, name) {
  if (ctx === null || ctx === undefined) return undefined;
  if (typeof ctx.get === "function") {
    const value = ctx.get(name);
    if (value !== undefined) return value;
  }
  try {
    return ctx[name];
  } catch {
    return undefined;
  }
}

export function admitHostRequest(ctx, req, peer) {
  if (peer !== undefined) {
    if (peer !== null && typeof peer === "object" && peer.principal && peer.principal.kind === "owner") {
      return { ok: true, peer };
    }
    return { ok: false, status: 403, message: "owner access required" };
  }
  let conn;
  try {
    conn = readService(ctx, "connection");
  } catch {
    return { ok: false, status: 503, message: "host authentication unavailable" };
  }
  if (!conn) return { ok: false, status: 503, message: "host authentication unavailable" };
  try {
    if (typeof conn.admit === "function") {
      const admitted = conn.admit(req);
      if (admitted && admitted.principal && admitted.principal.kind === "owner") {
        return { ok: true, peer: admitted };
      }
      return { ok: false, status: 403, message: "owner access required" };
    }
    if (typeof conn.requestRejection === "function") {
      const rejection = conn.requestRejection(req);
      if (!rejection) return { ok: true };
      return { ok: false, status: rejection.status || 403, message: rejection.message || "forbidden" };
    }
  } catch {
    return { ok: false, status: 503, message: "host authentication failed" };
  }
  return { ok: false, status: 503, message: "host authentication unavailable" };
}

export function sameOrigin(req, method = "GET") {
  const headers = req && req.headers ? req.headers : {};
  const secFetchSite = String(headers["sec-fetch-site"] ?? "").toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }
  const origin = headers.origin;
  const host = headers.host;
  if (origin) {
    try {
      const parsed = new URL(String(origin));
      const reqHost = normalizeHost(host, parsed.protocol);
      if (!reqHost || parsed.host.toLowerCase() !== reqHost) return false;
    } catch {
      return false;
    }
  } else if (method !== "GET" && method !== "HEAD" && secFetchSite !== "same-origin") {
    const referer = headers.referer;
    if (referer) {
      try {
        const parsed = new URL(String(referer));
        const reqHost = normalizeHost(host, parsed.protocol);
        if (!reqHost || parsed.host.toLowerCase() !== reqHost) return false;
      } catch {
        return false;
      }
    }
  }
  return true;
}
