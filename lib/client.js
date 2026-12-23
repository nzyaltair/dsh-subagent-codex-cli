// DSH client UI for dsh-subagent-codex-cli:
// - Compact composer button (conversation.input.left) for new sessions & active conversations
// - Minimal floating popover (shell.overlay) picking any DSH model for Primary & Subagent + reasoning effort
// - DSH Settings section (settings.section) for global defaults & Codex CLI health
window.__ModuleLoader__.load({
  id: "dsh-subagent-codex-cli",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    var React = require("react");
    var h = React.createElement;

    var API = "/api/codex-subagent/state";
    var HEADER_KEY = "x-codex-subagent-client";
    var STYLE_ID = "dsh-codex-subagent-style-v2";
    var PRESET_ID = "codex-cli-subagent";

    var CSS = [
      ".dcx-root{display:inline-flex;align-items:center;position:relative;}",
      ".dcx-btn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:999px;border:1px solid var(--border-subtle,rgba(128,128,128,0.28));background:var(--surface-subtle,rgba(128,128,128,0.08));color:var(--text-primary,inherit);font-size:12px;line-height:1;cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s;}",
      ".dcx-btn:hover{background:var(--surface-hover,rgba(128,128,128,0.16));border-color:var(--border-strong,rgba(128,128,128,0.45));}",
      ".dcx-btn.is-open{border-color:#4074e4;background:rgba(64,116,228,0.12);}",
      ".dcx-btn.is-running{border-color:#d97706;background:rgba(217,119,6,0.12);}",
      ".dcx-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;background:#10b981;}",
      ".dcx-dot.is-warn{background:#ef4444;}",
      ".dcx-dot.is-running{background:#f59e0b;animation:dcx-pulse 1.1s ease-in-out infinite;}",
      "@keyframes dcx-pulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:.45;transform:scale(.82);}}",
      ".dcx-label{max-width:220px;overflow:hidden;text-overflow:ellipsis;}",
      ".dcx-panel{position:fixed;z-index:9500;width:356px;max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);overflow:auto;border-radius:12px;border:1px solid var(--border-subtle,rgba(128,128,128,0.28));background:var(--surface-elevated,var(--bg-elevated,#1b1d22));color:var(--text-primary,#eceef2);box-shadow:0 14px 36px rgba(0,0,0,0.34);padding:12px 14px;font-size:12.5px;box-sizing:border-box;}",
      "@media (prefers-color-scheme:light){.dcx-panel{background:var(--surface-elevated,#ffffff);color:var(--text-primary,#181b20);box-shadow:0 12px 32px rgba(15,23,42,0.16);}}",
      ".dcx-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid var(--border-subtle,rgba(128,128,128,0.2));}",
      ".dcx-title{font-weight:600;font-size:13px;display:flex;align-items:center;gap:6px;}",
      ".dcx-badge{font-size:11px;padding:2px 7px;border-radius:999px;background:rgba(64,116,228,0.14);color:#5c8df6;font-weight:500;}",
      ".dcx-badge.is-warn{background:rgba(239,68,68,0.14);color:#ef4444;}",
      ".dcx-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;opacity:.76;margin-bottom:10px;}",
      ".dcx-sec{margin-bottom:10px;padding:9px 10px;border-radius:8px;border:1px solid var(--border-subtle,rgba(128,128,128,0.18));background:rgba(128,128,128,0.05);}",
      ".dcx-sec-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;font-weight:600;font-size:12px;}",
      ".dcx-field{margin-bottom:8px;}",
      ".dcx-field:last-child{margin-bottom:0;}",
      ".dcx-field-label{display:block;font-size:11.5px;opacity:.8;margin-bottom:4px;}",
      ".dcx-select{width:100%;box-sizing:border-box;height:32px;padding:0 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l3,var(--border-subtle,rgba(128,128,128,0.36)));background-color:var(--dsw-alias-bg-layer-1,light-dark(#ffffff,#1f232b));color:var(--dsw-alias-label-primary,light-dark(#181b20,#eceef2));font-size:12.5px;outline:none;color-scheme:inherit;}",
      ".dcx-select option,.dcx-select optgroup{background-color:var(--dsw-alias-bg-layer-1,light-dark(#ffffff,#1f232b));color:var(--dsw-alias-label-primary,light-dark(#181b20,#eceef2));}",
      ".dcx-select:focus{border-color:#4074e4;}",
      ".dcx-select:disabled{opacity:.48;cursor:not-allowed;}",
      ".dcx-pills{display:flex;flex-wrap:wrap;gap:5px;}",
      ".dcx-pill{padding:4px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l3,var(--border-subtle,rgba(128,128,128,0.28)));background:transparent;color:inherit;font-size:11.5px;cursor:pointer;line-height:1.2;white-space:nowrap;}",
      ".dcx-pill:hover:not(:disabled){border-color:#4074e4;}",
      ".dcx-pill.is-active{background:#4074e4;border-color:#4074e4;color:#ffffff;font-weight:500;}",
      ".dcx-pill:disabled{opacity:.42;cursor:not-allowed;}",
      ".dcx-toggle{display:inline-flex;align-items:center;gap:6px;font-weight:400;font-size:11.5px;cursor:pointer;white-space:nowrap;}",
      ".dcx-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,var(--border-subtle,rgba(128,128,128,0.2)));}",
      ".dcx-act{padding:5px 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-l3,var(--border-subtle,rgba(128,128,128,0.34)));background:transparent;color:inherit;font-size:12px;cursor:pointer;white-space:nowrap;flex:0 0 auto;}",
      ".dcx-act:hover:not(:disabled){border-color:#4074e4;color:#5c8df6;}",
      ".dcx-act.is-primary{background:#4074e4;border-color:#4074e4;color:#ffffff;}",
      ".dcx-act.is-primary:hover:not(:disabled){opacity:.92;color:#ffffff;}",
      ".dcx-err{margin-top:6px;padding:6px 8px;border-radius:6px;background:rgba(239,68,68,0.12);color:#ef4444;font-size:11.5px;}",
      ".dcx-warn{margin-bottom:10px;padding:8px 10px;border-radius:8px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.28);color:#ef4444;font-size:11.5px;line-height:1.45;}",
      ".dcx-notice{margin-bottom:10px;padding:7px 10px;border-radius:8px;background:rgba(64,116,228,0.1);border:1px solid rgba(64,116,228,0.28);font-size:11.5px;line-height:1.45;}",
      ".dcx-live{margin-bottom:10px;padding:7px 9px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.3);font-size:11.5px;}",
      ".dcx-live-subs{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;}",
      ".dcx-live-sub{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:999px;font-size:10.5px;border:1px solid rgba(128,128,128,0.28);background:rgba(128,128,128,0.08);}",
      ".dcx-live-sub.is-running{border-color:rgba(245,158,11,0.5);background:rgba(245,158,11,0.14);}",
      ".dcx-live-sub.is-failed{border-color:rgba(239,68,68,0.45);background:rgba(239,68,68,0.12);}",
      ".dcx-settings{max-width:660px;padding:8px 0;font-size:13px;}",
      ".dcx-settings h3{margin:0 0 6px 0;font-size:16px;}",
      ".dcx-settings-sub{margin:0 0 14px 0;font-size:12px;opacity:.75;line-height:1.5;}",
      ".dcx-card{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;margin-bottom:12px;border-radius:var(--dsw-radius-xl,12px);border:1px solid var(--dsw-alias-settings-card-stroke,var(--border-subtle,rgba(128,128,128,0.28)));background:var(--dsw-alias-settings-card-fill,var(--surface-subtle,rgba(128,128,128,0.05)));}",
      ".dcx-card-main{min-width:0;flex:1 1 auto;}",
      ".dcx-card-head{display:flex;align-items:center;flex-wrap:wrap;gap:7px;}",
      ".dcx-card-title{font-weight:600;font-size:13.5px;}",
      ".dcx-card-status{display:inline-flex;align-items:center;gap:5px;font-size:12px;}",
      ".dcx-card-status.is-ok{color:#10b981;}",
      ".dcx-card-status.is-err{color:#ef4444;}",
      ".dcx-card-meta{margin-top:4px;font-size:11.5px;opacity:.72;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".dcx-hint{margin-top:4px;font-size:11px;opacity:.68;line-height:1.4;}",
      ".dcx-mask-list{display:flex;flex-direction:column;gap:6px;}",
      ".dcx-mask-group{border:1px solid var(--border-subtle,rgba(128,128,128,0.22));border-radius:8px;overflow:hidden;}",
      ".dcx-mask-group-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;background:rgba(128,128,128,0.04);}",
      ".dcx-mask-group-left{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto;}",
      ".dcx-mask-group-btn{display:inline-flex;align-items:center;gap:6px;background:transparent;border:none;color:inherit;cursor:pointer;padding:0;font-size:12.5px;font-weight:500;text-align:left;min-width:0;}",
      ".dcx-mask-group-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".dcx-mask-count{font-size:11px;opacity:.72;white-space:nowrap;}",
      ".dcx-mask-count.is-muted{color:#f59e0b;opacity:1;}",
      ".dcx-mask-caret{display:inline-block;width:12px;text-align:center;font-size:10px;opacity:.7;}",
      ".dcx-mask-models{display:flex;flex-direction:column;border-top:1px solid var(--border-subtle,rgba(128,128,128,0.16));padding:4px 10px 6px 28px;gap:3px;}",
      ".dcx-mask-row{display:flex;align-items:center;gap:8px;padding:3px 0;font-size:12px;cursor:pointer;}",
      ".dcx-mask-row.is-hidden{opacity:.52;text-decoration:line-through;}",
      ".dcx-mask-row-id{font-size:11px;opacity:.62;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
    ].join("\n");

    var disposed = false;
    var pollTimer = null;
    var mountedEntries = new Set();

    var EMPTY_CFG = {
      provider: "",
      model: "",
      reasoningEffort: "",
      subagentsEnabled: true,
      subagentProvider: "",
      subagentModel: "",
      subagentReasoningEffort: "",
    };

    var S = {
      open: false,
      panelSid: "",
      anchorEl: null,
      rect: null,
      loaded: false,
      saving: false,
      error: "",
      notice: "",
      binary: null,
      hostSupportsDshCatalog: true,
      hostSupportsModelMask: true,
      defaultPreset: "",
      dshCatalog: { groups: [], defaultSelection: null, failures: [], updatedAt: null },
      modelMask: { hiddenProviders: [], hiddenModels: [] },
      defaultCfg: Object.assign({}, EMPTY_CFG),
      draftCfg: null,
      bySession: Object.create(null),
      listeners: new Set(),
    };

    function notify() {
      S.listeners.forEach(function (fn) {
        try { fn(); } catch {}
      });
    }

    function useStore() {
      var tick = React.useState(0);
      React.useEffect(function () {
        var onChange = function () { tick[1](function (n) { return n + 1; }); };
        S.listeners.add(onChange);
        return function () { S.listeners.delete(onChange); };
      }, []);
      return S;
    }

    function ensureCss() {
      if (typeof document === "undefined") return;
      var existing = document.getElementById(STYLE_ID);
      if (existing) {
        if (existing.textContent !== CSS) existing.textContent = CSS;
        return;
      }
      var style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      (document.head || document.documentElement).appendChild(style);
    }

    function sessionOfElement(el) {
      try {
        if (!el || !el.isConnected || typeof el.closest !== "function") return "";
        var host = el.closest("[data-conversation-session]");
        var id = host === null ? "" : host.getAttribute("data-conversation-session");
        return typeof id === "string" ? id : "";
      } catch {
        return "";
      }
    }

    function encodeRoute(provider, model) {
      if (!provider || !model) return "";
      return JSON.stringify([String(provider), String(model)]);
    }

    function decodeRoute(val) {
      if (!val || typeof val !== "string") return { provider: "", model: "" };
      try {
        var parsed = JSON.parse(val);
        if (Array.isArray(parsed) && parsed.length === 2 && parsed[0] && parsed[1]) {
          return { provider: String(parsed[0]), model: String(parsed[1]) };
        }
      } catch {}
      return { provider: "", model: "" };
    }

    function findCatalogModel(catalog, provider, model) {
      if (!provider || !model || !catalog || !Array.isArray(catalog.groups)) return null;
      for (var i = 0; i < catalog.groups.length; i++) {
        var g = catalog.groups[i];
        if (!g || g.id !== provider || !Array.isArray(g.models)) continue;
        for (var j = 0; j < g.models.length; j++) {
          var m = g.models[j];
          if (m && m.id === model) return { group: g, model: m };
        }
      }
      return null;
    }

    function firstCatalogRoute(catalog) {
      if (!catalog || !Array.isArray(catalog.groups)) return null;
      for (var i = 0; i < catalog.groups.length; i++) {
        var g = catalog.groups[i];
        if (g && Array.isArray(g.models) && g.models.length > 0 && g.models[0]) {
          return { provider: g.id, model: g.models[0].id };
        }
      }
      return null;
    }

    function effectivePrimaryRoute(cfg, catalog) {
      if (cfg && cfg.provider && cfg.model) {
        return { provider: cfg.provider, model: cfg.model };
      }
      var def = catalog && catalog.defaultSelection;
      if (def && def.provider && def.model) {
        return { provider: def.provider, model: def.model };
      }
      return firstCatalogRoute(catalog);
    }

    function effectiveSubagentRoute(cfg, catalog) {
      if (cfg && cfg.subagentProvider && cfg.subagentModel) {
        return { provider: cfg.subagentProvider, model: cfg.subagentModel };
      }
      return effectivePrimaryRoute(cfg, catalog);
    }

    function effortsForRoute(provider, model, catalog) {
      var found = findCatalogModel(catalog || S.dshCatalog, provider, model);
      if (!found || !found.model || !found.model.reasoning || !Array.isArray(found.model.reasoning.efforts)) {
        return [];
      }
      return found.model.reasoning.efforts;
    }

    function modelDisplayName(catalog, provider, model) {
      if (!provider || !model) return "";
      var found = findCatalogModel(catalog, provider, model);
      if (found && found.model) {
        return found.model.name || found.model.id;
      }
      return model;
    }

    function countCatalogModels(catalog) {
      if (!catalog || !Array.isArray(catalog.groups)) return 0;
      var total = 0;
      for (var i = 0; i < catalog.groups.length; i++) {
        var g = catalog.groups[i];
        if (g && Array.isArray(g.models)) total += g.models.length;
      }
      return total;
    }

    function isProviderHidden(providerId, mask) {
      if (!providerId || !mask || !Array.isArray(mask.hiddenProviders)) return false;
      return mask.hiddenProviders.indexOf(providerId) !== -1;
    }

    function isModelHidden(providerId, modelId, mask) {
      if (!providerId || !modelId || !mask) return false;
      if (isProviderHidden(providerId, mask)) return true;
      var list = Array.isArray(mask.hiddenModels) ? mask.hiddenModels : [];
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (item && item.provider === providerId && item.model === modelId) return true;
      }
      return false;
    }

    function filterCatalogByMask(catalog, mask) {
      var cat = catalog || { groups: [], defaultSelection: null, failures: [], updatedAt: null };
      var groups = Array.isArray(cat.groups) ? cat.groups : [];
      var outGroups = [];
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        if (!g || isProviderHidden(g.id, mask)) continue;
        var rawModels = Array.isArray(g.models) ? g.models : [];
        var visibleModels = [];
        for (var j = 0; j < rawModels.length; j++) {
          var m = rawModels[j];
          if (m && !isModelHidden(g.id, m.id, mask)) visibleModels.push(m);
        }
        if (visibleModels.length > 0) {
          outGroups.push({ id: g.id, name: g.name, models: visibleModels });
        }
      }
      return {
        groups: outGroups,
        defaultSelection: cat.defaultSelection || null,
        failures: Array.isArray(cat.failures) ? cat.failures : [],
        updatedAt: cat.updatedAt || null,
      };
    }

    function toggleProviderMask(mask, providerId, hide) {
      var pid = String(providerId || "");
      var prevProviders = Array.isArray(mask && mask.hiddenProviders) ? mask.hiddenProviders : [];
      var prevModels = Array.isArray(mask && mask.hiddenModels) ? mask.hiddenModels : [];
      var nextProviders = prevProviders.filter(function (id) { return id !== pid; });
      var nextModels = prevModels.filter(function (item) { return item && item.provider !== pid; });
      if (hide && pid) nextProviders.push(pid);
      return { hiddenProviders: nextProviders, hiddenModels: nextModels };
    }

    function toggleModelMask(mask, providerId, modelId, hide, catalog) {
      var pid = String(providerId || "");
      var mid = String(modelId || "");
      var prevProviders = Array.isArray(mask && mask.hiddenProviders) ? mask.hiddenProviders.slice() : [];
      var prevModels = Array.isArray(mask && mask.hiddenModels) ? mask.hiddenModels.map(function (x) { return { provider: x.provider, model: x.model }; }) : [];
      if (!pid || !mid) return { hiddenProviders: prevProviders, hiddenModels: prevModels };

      if (hide) {
        if (prevProviders.indexOf(pid) !== -1) {
          return { hiddenProviders: prevProviders, hiddenModels: prevModels };
        }
        var exists = prevModels.some(function (x) { return x.provider === pid && x.model === mid; });
        if (!exists) prevModels.push({ provider: pid, model: mid });
        return { hiddenProviders: prevProviders, hiddenModels: prevModels };
      }

      if (prevProviders.indexOf(pid) !== -1) {
        var nextProviders = prevProviders.filter(function (id) { return id !== pid; });
        var nextModels = prevModels.filter(function (x) { return x.provider !== pid; });
        var groups = Array.isArray(catalog && catalog.groups) ? catalog.groups : [];
        for (var i = 0; i < groups.length; i++) {
          if (groups[i] && groups[i].id === pid && Array.isArray(groups[i].models)) {
            for (var j = 0; j < groups[i].models.length; j++) {
              var m = groups[i].models[j];
              if (m && m.id && m.id !== mid) {
                nextModels.push({ provider: pid, model: m.id });
              }
            }
            break;
          }
        }
        return { hiddenProviders: nextProviders, hiddenModels: nextModels };
      }

      return {
        hiddenProviders: prevProviders,
        hiddenModels: prevModels.filter(function (x) { return !(x.provider === pid && x.model === mid); }),
      };
    }

    function countHiddenInCatalog(catalog, mask) {
      var total = countCatalogModels(catalog);
      var visible = countCatalogModels(filterCatalogByMask(catalog, mask));
      return { total: total, visible: visible, hidden: Math.max(0, total - visible) };
    }

    function shortButtonText(view, catalog) {
      var cat = catalog || S.dshCatalog;
      if (view && view.liveStatus && view.liveStatus.running) {
        var activeSubs = Number(view.liveStatus.activeSubagentsCount) || 0;
        return activeSubs > 0 ? ("Codex 运行中 (" + activeSubs + " 子代理)") : "Codex 运行中";
      }
      var cfg = (view && view.effective) || S.defaultCfg;
      var primary = (view && view.resolved && view.resolved.primary) || effectivePrimaryRoute(cfg, cat);
      var pLabel = primary ? modelDisplayName(cat, primary.provider, primary.model) : (cfg.model || "DSH 默认");
      var text = "Codex: " + pLabel + (cfg.reasoningEffort ? "·" + cfg.reasoningEffort : "");
      if (cfg.subagentsEnabled === false) {
        text += " (无子代理)";
      } else if (cfg.subagentProvider && cfg.subagentModel && (cfg.subagentProvider !== cfg.provider || cfg.subagentModel !== cfg.model)) {
        text += " + " + modelDisplayName(cat, cfg.subagentProvider, cfg.subagentModel);
      }
      return text;
    }

    function applyServerPayload(sid, data) {
      if (!data || data.ok !== true) return;
      S.loaded = true;
      S.error = "";
      if (data.binary) S.binary = data.binary;
      if (typeof data.defaultPreset === "string") S.defaultPreset = data.defaultPreset;
      S.hostSupportsDshCatalog = Object.prototype.hasOwnProperty.call(data, "dshCatalog");
      S.hostSupportsModelMask = Object.prototype.hasOwnProperty.call(data, "modelMask");
      if (data.dshCatalog && typeof data.dshCatalog === "object") {
        S.dshCatalog = {
          groups: Array.isArray(data.dshCatalog.groups) ? data.dshCatalog.groups : [],
          defaultSelection: data.dshCatalog.defaultSelection || null,
          failures: Array.isArray(data.dshCatalog.failures) ? data.dshCatalog.failures : [],
          updatedAt: data.dshCatalog.updatedAt || null,
        };
      }
      if (data.default) S.defaultCfg = data.default;
      if (data.modelMask && typeof data.modelMask === "object") {
        S.modelMask = {
          hiddenProviders: Array.isArray(data.modelMask.hiddenProviders) ? data.modelMask.hiddenProviders : [],
          hiddenModels: Array.isArray(data.modelMask.hiddenModels) ? data.modelMask.hiddenModels : [],
        };
      }
      S.draftCfg = data.draft || null;
      var key = data.sessionId || sid || "";
      S.bySession[key] = {
        effective: data.effective || S.defaultCfg,
        source: data.source || "default",
        sessionPreset: typeof data.sessionPreset === "string" ? data.sessionPreset : "",
        codexSessionId: data.codexSessionId || null,
        liveStatus: data.liveStatus || null,
        resolved: data.resolved || null,
      };
      schedulePollIfNeeded();
      notify();
    }

    function viewFor(sid) {
      var key = sid || "";
      var existing = S.bySession[key];
      if (existing) return existing;
      if (!key && S.draftCfg) {
        return { effective: S.draftCfg, source: "draft", sessionPreset: "", codexSessionId: null, liveStatus: null, resolved: null };
      }
      return { effective: S.defaultCfg, source: "default", sessionPreset: "", codexSessionId: null, liveStatus: null, resolved: null };
    }

    function fetchState(sid, refresh) {
      if (disposed || typeof fetch !== "function") return Promise.resolve(null);
      var qs = [];
      if (sid) qs.push("session=" + encodeURIComponent(sid));
      if (refresh) qs.push("refresh=1");
      var url = API + (qs.length ? "?" + qs.join("&") : "");
      var headers = {};
      headers[HEADER_KEY] = "1";
      return fetch(url, { credentials: "same-origin", headers: headers })
        .then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.json();
        })
        .then(function (data) {
          if (!disposed) applyServerPayload(sid, data);
          return data;
        })
        .catch(function (err) {
          if (!disposed) {
            S.error = "无法读取 Codex 配置状态 (" + (err && err.message ? err.message : "network") + ")";
            notify();
          }
          return null;
        });
    }

    function postState(body, sidForCache) {
      if (disposed || typeof fetch !== "function") return Promise.resolve(null);
      S.saving = true;
      S.error = "";
      notify();
      var headers = { "content-type": "application/json" };
      headers[HEADER_KEY] = "1";
      return fetch(API, {
        method: "POST",
        credentials: "same-origin",
        headers: headers,
        body: JSON.stringify(body),
      })
        .then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.json();
        })
        .then(function (data) {
          S.saving = false;
          if (!disposed) {
            applyServerPayload(sidForCache || body.session || "", data);
            if ((body.modelMask || body.resetModelMask) && data && !Object.prototype.hasOwnProperty.call(data, "modelMask")) {
              S.error = "当前 DSH 后端进程尚未加载最新的模型遮罩接口，请完全退出并重启 DSH 桌面端后再试。";
              notify();
            }
          }
          return data;
        })
        .catch(function (err) {
          S.saving = false;
          if (!disposed) {
            S.error = "保存失败: " + (err && err.message ? err.message : "unknown");
            notify();
          }
          return null;
        });
    }

    function schedulePollIfNeeded() {
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (disposed) return;
      var activeRunningSid = null;
      var keys = Object.keys(S.bySession);
      for (var i = 0; i < keys.length; i++) {
        var v = S.bySession[keys[i]];
        if (v && v.liveStatus && v.liveStatus.running) {
          activeRunningSid = keys[i];
          break;
        }
      }
      if (activeRunningSid !== null) {
        pollTimer = setTimeout(function () {
          pollTimer = null;
          fetchState(activeRunningSid, false);
        }, 2000);
      }
    }

    function DshModelPicker(props) {
      var catalog = props.catalog || S.dshCatalog;
      var mask = props.mask || S.modelMask;
      var filtered = filterCatalogByMask(catalog, mask);
      var groups = Array.isArray(filtered.groups) ? filtered.groups : [];
      var provider = props.provider || "";
      var model = props.model || "";
      var effortValue = props.effortValue || "";
      var disabled = !!props.disabled;
      var selectValue = encodeRoute(provider, model);
      var foundInFull = selectValue ? findCatalogModel(catalog, provider, model) : null;
      var isKnown = !selectValue || !!foundInFull;
      var isMaskedSelected = !!selectValue && !!foundInFull && isModelHidden(provider, model, mask);
      var effRoute = props.effectiveRoute || (provider && model ? { provider: provider, model: model } : null);
      var efforts = effRoute ? effortsForRoute(effRoute.provider, effRoute.model, catalog) : [];
      var showEfforts = efforts.length > 0 || !!effortValue;

      return h(React.Fragment, null,
        h("div", { className: "dcx-field" },
          h("label", { className: "dcx-field-label" }, props.modelLabel),
          h("select", {
            className: "dcx-select",
            disabled: disabled,
            value: selectValue,
            onChange: function (ev) {
              var next = decodeRoute(ev.target.value);
              props.onChangeRoute(next.provider, next.model);
            },
          },
            h("option", { value: "" }, props.emptyLabel),
            groups.map(function (g) {
              return h("optgroup", { key: g.id, label: g.name || g.id },
                (g.models || []).map(function (m) {
                  var val = encodeRoute(g.id, m.id);
                  var text = (m.name && m.name !== m.id) ? (m.name + " (" + m.id + ")") : m.id;
                  if (m.badge) text += " · " + m.badge;
                  return h("option", { key: val, value: val }, text);
                })
              );
            }),
            isMaskedSelected ? h("option", { value: selectValue }, "[已遮罩] " + modelDisplayName(catalog, provider, model) + " (" + provider + ")") : null,
            !isKnown ? h("option", { value: selectValue }, "[不可用] " + provider + " / " + model) : null
          )
        ),
        showEfforts ? h("div", { className: "dcx-field" },
          h("label", { className: "dcx-field-label" }, props.effortLabel),
          h("div", { className: "dcx-pills" },
            h("button", {
              type: "button",
              className: "dcx-pill" + (effortValue === "" ? " is-active" : ""),
              disabled: disabled,
              title: "跟随模型默认思考强度",
              onClick: function () { props.onChangeEffort(""); },
            }, "默认"),
            efforts.map(function (item) {
              return h("button", {
                key: item.id,
                type: "button",
                className: "dcx-pill" + (effortValue === item.id ? " is-active" : ""),
                disabled: disabled,
                title: item.description || item.name || item.id,
                onClick: function () { props.onChangeEffort(item.id); },
              }, item.name || item.id);
            })
          )
        ) : null
      );
    }

    function buildPrimaryChangePatch(cfg, nextProvider, nextModel, catalog) {
      var nextCfg = Object.assign({}, cfg, { provider: nextProvider, model: nextModel });
      var effPrimary = effectivePrimaryRoute(nextCfg, catalog);
      var primaryEfforts = effPrimary ? effortsForRoute(effPrimary.provider, effPrimary.model, catalog).map(function (x) { return x.id; }) : [];
      var nextEffort = cfg.reasoningEffort && primaryEfforts.indexOf(cfg.reasoningEffort) !== -1 ? cfg.reasoningEffort : "";
      var patch = { provider: nextProvider, model: nextModel, reasoningEffort: nextEffort };
      if (!cfg.subagentProvider && !cfg.subagentModel && cfg.subagentReasoningEffort) {
        if (primaryEfforts.indexOf(cfg.subagentReasoningEffort) === -1) {
          patch.subagentReasoningEffort = "";
        }
      }
      return patch;
    }

    function buildSubagentChangePatch(cfg, nextProvider, nextModel, catalog) {
      var nextCfg = Object.assign({}, cfg, { subagentProvider: nextProvider, subagentModel: nextModel });
      var effSub = effectiveSubagentRoute(nextCfg, catalog);
      var subEfforts = effSub ? effortsForRoute(effSub.provider, effSub.model, catalog).map(function (x) { return x.id; }) : [];
      var nextEffort = cfg.subagentReasoningEffort && subEfforts.indexOf(cfg.subagentReasoningEffort) !== -1 ? cfg.subagentReasoningEffort : "";
      return { subagentProvider: nextProvider, subagentModel: nextModel, subagentReasoningEffort: nextEffort };
    }

    function resolveIsPresetActive(opts) {
      var target = (opts && opts.targetPresetId) || PRESET_ID;
      var recorded = opts && typeof opts.recordedPreset === "string" ? opts.recordedPreset : "";
      if (recorded) return recorded === target;
      var sessionPreset = opts && typeof opts.sessionPreset === "string" ? opts.sessionPreset : "";
      if (sessionPreset) return sessionPreset === target;
      var isBlank = !!(opts && opts.isBlank);
      var hasSession = !!(opts && opts.hasSession);
      var defaultPreset = opts && typeof opts.defaultPreset === "string" ? opts.defaultPreset : "";
      if ((isBlank || !hasSession) && defaultPreset) return defaultPreset === target;
      return false;
    }

    function Entry(props) {
      var store = useStore();
      var rootRef = React.useRef(null);
      var btnRef = React.useRef(null);
      var propSid = props && typeof props.sessionId === "string" ? props.sessionId : "";
      var entrySid = propSid || sessionOfElement(rootRef.current) || "";

      var recordedPreset = props && typeof props.useSessions === "function"
        ? props.useSessions(function (sessions) {
            var s = entrySid && sessions && sessions.byId ? sessions.byId[entrySid] : null;
            var val = s && s.projectionValues ? s.projectionValues.agentPreset : null;
            return typeof val === "string" ? val : "";
          })
        : "";

      var isBlankSession = props && typeof props.useSessions === "function"
        ? props.useSessions(function (sessions) {
            var s = entrySid && sessions && sessions.byId ? sessions.byId[entrySid] : null;
            return !!(s && s.blank);
          })
        : false;

      var view = viewFor(entrySid);
      var isActivePreset = resolveIsPresetActive({
        recordedPreset: recordedPreset,
        sessionPreset: view.sessionPreset || "",
        defaultPreset: store.defaultPreset || "",
        isBlank: isBlankSession,
        hasSession: !!entrySid,
        targetPresetId: PRESET_ID,
      });

      React.useEffect(function () {
        if (!isActivePreset) {
          if (S.open && (S.panelSid === entrySid || (S.anchorEl && btnRef.current && S.anchorEl === btnRef.current))) {
            S.anchorEl = null;
            S.open = false;
            notify();
          }
          if (!recordedPreset) {
            fetchState(entrySid, false);
          }
          return;
        }
        ensureCss();
        var rec = { rootRef: rootRef, btnRef: btnRef };
        mountedEntries.add(rec);
        fetchState(entrySid, false);
        return function () {
          mountedEntries.delete(rec);
          if (S.anchorEl && btnRef.current && S.anchorEl === btnRef.current) {
            S.anchorEl = null;
            S.open = false;
            notify();
          }
        };
      }, [entrySid, isActivePreset, recordedPreset, isBlankSession]);

      if (!isActivePreset) return null;

      var isRunning = !!(view.liveStatus && view.liveStatus.running);
      var hasRouteError = !!(view.resolved && view.resolved.ok === false);
      var isWarn = (store.binary && store.binary.found === false) || !store.hostSupportsDshCatalog || hasRouteError;
      var isOpenHere = store.open && store.panelSid === entrySid;

      return h("div", { className: "dcx-root", ref: rootRef },
        h("button", {
          type: "button",
          ref: btnRef,
          className: "dcx-btn" + (isOpenHere ? " is-open" : "") + (isRunning ? " is-running" : ""),
          title: "为本地 Codex CLI 主代理与子智能体选择 DSH 模型和思考强度",
          onClick: function () {
            var sidNow = propSid || sessionOfElement(rootRef.current) || "";
            if (S.open && S.panelSid === sidNow) {
              S.open = false;
              notify();
              return;
            }
            S.anchorEl = btnRef.current;
            S.rect = btnRef.current ? btnRef.current.getBoundingClientRect() : null;
            S.panelSid = sidNow;
            S.open = true;
            S.notice = "";
            notify();
            fetchState(sidNow, false);
          },
        },
          h("span", { className: "dcx-dot" + (isRunning ? " is-running" : (isWarn ? " is-warn" : "")) }),
          h("span", { className: "dcx-label" }, shortButtonText(view, store.dshCatalog))
        )
      );
    }

    function Panel() {
      var store = useStore();
      var panelRef = React.useRef(null);

      React.useEffect(function () {
        if (!store.open) return;
        var onKey = function (ev) {
          if (ev.key === "Escape") {
            S.open = false;
            notify();
          }
        };
        var onPointer = function (ev) {
          var t = ev.target;
          if (panelRef.current && panelRef.current.contains(t)) return;
          if (S.anchorEl && S.anchorEl.contains(t)) return;
          S.open = false;
          notify();
        };
        document.addEventListener("keydown", onKey, true);
        document.addEventListener("mousedown", onPointer, true);
        return function () {
          document.removeEventListener("keydown", onKey, true);
          document.removeEventListener("mousedown", onPointer, true);
        };
      }, [store.open]);

      if (!store.open) return null;

      var sid = store.panelSid || "";
      var view = viewFor(sid);
      var cfg = view.effective || store.defaultCfg;
      var cat = store.dshCatalog;
      var effPrimary = (view.resolved && view.resolved.primary) || effectivePrimaryRoute(cfg, cat);
      var effSub = (view.resolved && view.resolved.subagent) || effectiveSubagentRoute(cfg, cat);

      var rect = (S.anchorEl && typeof S.anchorEl.getBoundingClientRect === "function")
        ? S.anchorEl.getBoundingClientRect()
        : S.rect;
      var vw = typeof window !== "undefined" ? window.innerWidth : 1024;
      var vh = typeof window !== "undefined" ? window.innerHeight : 768;
      var left = rect ? Math.max(12, Math.min(rect.left, vw - 368)) : 16;
      var bottom = rect ? Math.max(12, vh - rect.top + 8) : 64;

      var scopeLabel = sid
        ? (view.source === "session" ? "当前会话覆盖" : "继承全局默认")
        : (view.source === "draft" ? "新会话草稿" : "全局默认");

      var binText = store.binary && store.binary.found
        ? ("Codex CLI" + (store.binary.version ? " " + store.binary.version : ""))
        : "未检测到本地 codex 命令";

      var defaultHint = cat && cat.defaultSelection
        ? ("跟随 DSH 默认 (" + modelDisplayName(cat, cat.defaultSelection.provider, cat.defaultSelection.model) + ")")
        : "跟随 DSH 默认模型";
      var inheritSubHint = effPrimary
        ? ("跟随主代理 (" + modelDisplayName(cat, effPrimary.provider, effPrimary.model) + ")")
        : "跟随主代理模型";

      var patch = function (p) {
        postState({ session: sid, scope: sid ? "session" : "draft", patch: p }, sid);
      };

      var modelCounts = countHiddenInCatalog(cat, store.modelMask);
      var modelCountText = modelCounts.hidden > 0
        ? ("DSH 模型 (" + modelCounts.visible + "/" + modelCounts.total + ")")
        : ("DSH 模型 (" + modelCounts.total + ")");

      return h("div", {
        ref: panelRef,
        className: "dcx-panel",
        style: { left: left + "px", bottom: bottom + "px" },
      },
        h("div", { className: "dcx-head" },
          h("div", { className: "dcx-title" },
            "Codex CLI",
            h("span", { className: "dcx-badge" }, scopeLabel)
          ),
          h("button", {
            type: "button",
            className: "dcx-act",
            disabled: store.saving,
            onClick: function () { fetchState(sid, true); },
          }, "刷新")
        ),
        h("div", { className: "dcx-meta" },
          h("span", { className: store.binary && !store.binary.found ? "dcx-badge is-warn" : "" }, binText),
          h("span", null, modelCountText)
        ),
        !store.hostSupportsDshCatalog ? h("div", { className: "dcx-warn" },
          "当前后端版本尚未加载 DSH 模型桥接服务，请完全重启 DSH 桌面端后再试。"
        ) : null,
        view.liveStatus && view.liveStatus.running ? h("div", { className: "dcx-live" },
          h("div", null, "执行中：" + (view.liveStatus.summary || "本地 Codex CLI 正在处理任务…")),
          Array.isArray(view.liveStatus.subagents) && view.liveStatus.subagents.length > 0
            ? h("div", { className: "dcx-live-subs" }, view.liveStatus.subagents.map(function (sub, idx) {
                var st = sub && sub.status ? String(sub.status) : "running";
                var stText = st === "running" ? "运行中" : (st === "completed" ? "完成" : (st === "failed" ? "失败" : "中断"));
                var cls = "dcx-live-sub" + (st === "running" ? " is-running" : (st === "failed" ? " is-failed" : ""));
                var meta = [];
                if (sub && sub.model) meta.push(sub.model);
                if (sub && sub.effort) meta.push(sub.effort);
                return h("span", { key: (sub && sub.name ? sub.name : "sub") + ":" + idx, className: cls },
                  (sub && sub.name ? sub.name : "subagent") + " · " + stText + (meta.length > 0 ? (" (" + meta.join("/") + ")") : "")
                );
              }))
            : null
        ) : null,
        view.resolved && view.resolved.ok === false ? h("div", { className: "dcx-warn" }, view.resolved.error) : null,
        store.notice ? h("div", { className: "dcx-notice" }, store.notice) : null,
        h("div", { className: "dcx-sec" },
          h("div", { className: "dcx-sec-head" }, h("span", null, "主代理")),
          h(DshModelPicker, {
            modelLabel: "模型（来自 DSH 已配置模型）",
            effortLabel: "思考强度",
            emptyLabel: defaultHint,
            catalog: cat,
            mask: store.modelMask,
            provider: cfg.provider,
            model: cfg.model,
            effectiveRoute: effPrimary,
            effortValue: cfg.reasoningEffort,
            onChangeRoute: function (p, m) {
              patch(buildPrimaryChangePatch(cfg, p, m, cat));
            },
            onChangeEffort: function (nextEffort) { patch({ reasoningEffort: nextEffort }); },
          })
        ),
        h("div", { className: "dcx-sec" },
          h("div", { className: "dcx-sec-head" },
            h("span", null, "子智能体"),
            h("label", { className: "dcx-toggle" },
              h("input", {
                type: "checkbox",
                checked: cfg.subagentsEnabled !== false,
                onChange: function (ev) { patch({ subagentsEnabled: ev.target.checked }); },
              }),
              "允许派生"
            )
          ),
          h(DshModelPicker, {
            modelLabel: "子智能体模型",
            effortLabel: "子智能体思考强度",
            emptyLabel: inheritSubHint,
            disabled: cfg.subagentsEnabled === false,
            catalog: cat,
            mask: store.modelMask,
            provider: cfg.subagentProvider,
            model: cfg.subagentModel,
            effectiveRoute: effSub,
            effortValue: cfg.subagentReasoningEffort,
            onChangeRoute: function (p, m) {
              patch(buildSubagentChangePatch(cfg, p, m, cat));
            },
            onChangeEffort: function (nextEffort) { patch({ subagentReasoningEffort: nextEffort }); },
          })
        ),
        h("div", { className: "dcx-foot" },
          h("button", {
            type: "button",
            className: "dcx-act is-primary",
            disabled: store.saving,
            onClick: function () {
              postState({ session: sid, saveAsDefault: true }, sid).then(function (ok) {
                if (ok) { S.notice = "已保存为全局默认配置"; notify(); }
              });
            },
          }, "设为全局默认"),
          (view.source === "session" || view.source === "draft") ? h("button", {
            type: "button",
            className: "dcx-act",
            disabled: store.saving,
            onClick: function () { postState({ session: sid, resetSession: true }, sid); },
          }, "恢复默认") : null,
          view.codexSessionId ? h("button", {
            type: "button",
            className: "dcx-act",
            disabled: store.saving,
            onClick: function () {
              postState({ session: sid, resetCodexThread: true }, sid).then(function (ok) {
                if (ok) { S.notice = "下次任务将新建 Codex 上下文"; notify(); }
              });
            },
          }, "重置上下文") : null
        ),
        store.error ? h("div", { className: "dcx-err" }, store.error) : null
      );
    }

    function ModelMaskManager(props) {
      var catalog = props.catalog || S.dshCatalog;
      var mask = props.mask || S.modelMask;
      var groups = Array.isArray(catalog.groups) ? catalog.groups : [];
      var expState = React.useState({});
      var expanded = expState[0];
      var setExpanded = expState[1];
      var counts = countHiddenInCatalog(catalog, mask);
      var hasAnyMask = counts.hidden > 0 || (mask.hiddenProviders && mask.hiddenProviders.length > 0) || (mask.hiddenModels && mask.hiddenModels.length > 0);

      var toggleExpand = function (pid) {
        setExpanded(function (prev) {
          var next = Object.assign({}, prev);
          next[pid] = !prev[pid];
          return next;
        });
      };

      return h("div", { className: "dcx-sec" },
        h("div", { className: "dcx-sec-head" },
          h("span", null,
            "模型遮罩",
            counts.hidden > 0 ? h("span", { className: "dcx-badge", style: { marginLeft: "6px" } }, "已隐藏 " + counts.hidden + " 个") : null
          ),
          hasAnyMask ? h("button", {
            type: "button",
            className: "dcx-act",
            disabled: props.saving,
            onClick: function () { props.onResetMask(); },
          }, "全部显示") : null
        ),
        props.hostSupportsModelMask === false ? h("div", { className: "dcx-warn" },
          "当前 DSH 后端进程尚未加载最新的「模型遮罩」接口（仅刷新页面不会重载后端代码），请完全退出并重启 DSH 桌面端后再勾选。"
        ) : null,
        h("div", { className: "dcx-hint", style: { marginTop: 0, marginBottom: "8px" } },
          "取消勾选即可从下拉列表中隐藏不需要的提供商或模型（仅降噪展示，不拦截已保存或跟随 DSH 默认的运行）。"
        ),
        groups.length === 0 ? h("div", { className: "dcx-hint" }, "当前暂无可管理的 DSH 模型。") : h("div", { className: "dcx-mask-list" },
          groups.map(function (g) {
            var models = Array.isArray(g.models) ? g.models : [];
            var total = models.length;
            var visible = 0;
            for (var i = 0; i < total; i++) {
              if (models[i] && !isModelHidden(g.id, models[i].id, mask)) visible++;
            }
            var allHidden = visible === 0;
            var partial = visible > 0 && visible < total;
            var isOpen = !!expanded[g.id];
            var countLabel = allHidden ? "已全部遮罩" : (partial ? (visible + "/" + total + " 显示") : (total + " 个全部显示"));

            return h("div", { key: g.id, className: "dcx-mask-group" },
              h("div", { className: "dcx-mask-group-head" },
                h("div", { className: "dcx-mask-group-left" },
                  h("input", {
                    type: "checkbox",
                    checked: !allHidden,
                    ref: function (el) { if (el) el.indeterminate = partial; },
                    disabled: props.saving,
                    title: allHidden ? "点击恢复显示整个提供商" : "点击遮罩整个提供商",
                    onChange: function () {
                      props.onChangeMask(toggleProviderMask(mask, g.id, !allHidden));
                    },
                  }),
                  h("button", {
                    type: "button",
                    className: "dcx-mask-group-btn",
                    onClick: function () { toggleExpand(g.id); },
                  },
                    h("span", { className: "dcx-mask-caret" }, isOpen ? "▾" : "▸"),
                    h("span", { className: "dcx-mask-group-name" }, g.name || g.id)
                  )
                ),
                h("span", { className: "dcx-mask-count" + (allHidden || partial ? " is-muted" : "") }, countLabel)
              ),
              isOpen ? h("div", { className: "dcx-mask-models" },
                models.map(function (m) {
                  var hidden = isModelHidden(g.id, m.id, mask);
                  var displayName = m.name && m.name !== m.id ? m.name : m.id;
                  return h("label", { key: m.id, className: "dcx-mask-row" + (hidden ? " is-hidden" : "") },
                    h("input", {
                      type: "checkbox",
                      checked: !hidden,
                      disabled: props.saving,
                      onChange: function () {
                        props.onChangeMask(toggleModelMask(mask, g.id, m.id, !hidden, catalog));
                      },
                    }),
                    h("span", null, displayName + (m.badge ? " · " + m.badge : "")),
                    m.name && m.name !== m.id ? h("span", { className: "dcx-mask-row-id" }, m.id) : null
                  );
                })
              ) : null
            );
          })
        )
      );
    }

    function CodexSettings() {
      var store = useStore();
      React.useEffect(function () {
        ensureCss();
        fetchState("", false);
      }, []);

      var cfg = store.defaultCfg;
      var cat = store.dshCatalog;
      var effPrimary = effectivePrimaryRoute(cfg, cat);
      var effSub = effectiveSubagentRoute(cfg, cat);
      var totalModels = countCatalogModels(cat);
      var groupCount = Array.isArray(cat.groups) ? cat.groups.length : 0;
      var binOk = !!(store.binary && store.binary.found);

      var defaultHint = cat && cat.defaultSelection
        ? ("跟随 DSH 默认 (" + modelDisplayName(cat, cat.defaultSelection.provider, cat.defaultSelection.model) + ")")
        : "跟随 DSH 默认模型";
      var inheritSubHint = effPrimary
        ? ("跟随主代理 (" + modelDisplayName(cat, effPrimary.provider, effPrimary.model) + ")")
        : "跟随主代理模型";

      var patchDefault = function (p) {
        postState({ scope: "default", patch: p }, "");
      };

      return h("div", { className: "dcx-settings" },
        h("h3", null, "Codex CLI 子智能体"),
        h("p", { className: "dcx-settings-sub" },
          "直接复用你在 DSH「设置 → 模型」中已配置的全部模型与提供商，经本地回环桥接驱动 Codex CLI，无需重复配置 API 密钥。"
        ),
        !store.hostSupportsDshCatalog ? h("div", { className: "dcx-warn" },
          "当前后端版本尚未加载 DSH 模型桥接服务，请完全重启 DSH 桌面端后再试。"
        ) : null,
        h("div", { className: "dcx-card" },
          h("div", { className: "dcx-card-main" },
            h("div", { className: "dcx-card-head" },
              h("span", { className: "dcx-card-title" }, "运行环境"),
              h("span", { className: "dcx-card-status " + (binOk ? "is-ok" : "is-err") },
                binOk ? ("Codex CLI 就绪" + (store.binary.version ? " · " + store.binary.version : "")) : "未检测到本地 codex 命令"
              )
            ),
            h("div", { className: "dcx-card-meta" },
              (binOk && store.binary.path ? store.binary.path + " · " : "") +
              "已接入 " + groupCount + " 个 DSH 提供商，共 " + totalModels + " 个模型"
            )
          ),
          h("button", {
            type: "button",
            className: "dcx-act",
            disabled: store.saving,
            onClick: function () { fetchState("", true); },
          }, "刷新模型")
        ),
        Array.isArray(cat.failures) && cat.failures.length > 0 ? h("div", { className: "dcx-warn" },
          "部分 DSH 提供商模型列表加载失败：" + cat.failures.map(function (f) { return (f.name || f.id) + " (" + f.message + ")"; }).join("；")
        ) : null,
        h("div", { className: "dcx-sec" },
          h("div", { className: "dcx-sec-head" }, h("span", null, "默认主代理")),
          h(DshModelPicker, {
            modelLabel: "默认模型",
            effortLabel: "默认思考强度",
            emptyLabel: defaultHint,
            catalog: cat,
            mask: store.modelMask,
            provider: cfg.provider,
            model: cfg.model,
            effectiveRoute: effPrimary,
            effortValue: cfg.reasoningEffort,
            onChangeRoute: function (p, m) {
              patchDefault(buildPrimaryChangePatch(cfg, p, m, cat));
            },
            onChangeEffort: function (nextEffort) { patchDefault({ reasoningEffort: nextEffort }); },
          })
        ),
        h("div", { className: "dcx-sec" },
          h("div", { className: "dcx-sec-head" },
            h("span", null, "默认子智能体"),
            h("label", { className: "dcx-toggle" },
              h("input", {
                type: "checkbox",
                checked: cfg.subagentsEnabled !== false,
                onChange: function (ev) { patchDefault({ subagentsEnabled: ev.target.checked }); },
              }),
              "允许 Codex 派生子智能体"
            )
          ),
          h(DshModelPicker, {
            modelLabel: "默认子智能体模型",
            effortLabel: "默认子智能体思考强度",
            emptyLabel: inheritSubHint,
            disabled: cfg.subagentsEnabled === false,
            catalog: cat,
            mask: store.modelMask,
            provider: cfg.subagentProvider,
            model: cfg.subagentModel,
            effectiveRoute: effSub,
            effortValue: cfg.subagentReasoningEffort,
            onChangeRoute: function (p, m) {
              patchDefault(buildSubagentChangePatch(cfg, p, m, cat));
            },
            onChangeEffort: function (nextEffort) { patchDefault({ subagentReasoningEffort: nextEffort }); },
          })
        ),
        h(ModelMaskManager, {
          catalog: cat,
          mask: store.modelMask,
          saving: store.saving,
          hostSupportsModelMask: !store.loaded || store.hostSupportsModelMask,
          onChangeMask: function (nextMask) { postState({ modelMask: nextMask }, ""); },
          onResetMask: function () { postState({ resetModelMask: true }, ""); },
        }),
        store.error ? h("div", { className: "dcx-err" }, store.error) : null
      );
    }

    function apply(ctx) {
      disposed = false;
      var slots = ctx.slots || (ctx.get && ctx.get("slots"));
      if (!slots) return;

      slots.inject("conversation.input.left", function () {
        return slots.register(
          { name: "conversation.input.left", id: "codex-subagent-entry", order: 6, label: "Codex CLI 模型" },
          Entry
        );
      });
      slots.inject("shell.overlay", function () {
        return slots.register(
          { name: "shell.overlay", id: "codex-subagent-panel", order: 905, label: "Codex CLI 模型面板" },
          Panel
        );
      });
      slots.inject("settings.section", function () {
        return slots.register(
          { name: "settings.section", id: "codex-subagent", order: 6, label: function () { return "Codex CLI"; } },
          CodexSettings
        );
      });
    }

    exports.inject = ["slots"];
    exports.apply = apply;
    exports.dispose = function () {
      disposed = true;
      S.open = false;
      S.anchorEl = null;
      S.rect = null;
      mountedEntries.clear();
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      try {
        if (typeof document !== "undefined") {
          var style = document.getElementById(STYLE_ID);
          if (style && style.parentNode) style.parentNode.removeChild(style);
        }
      } catch {}
    };
    exports.__encodeRoute = encodeRoute;
    exports.__decodeRoute = decodeRoute;
    exports.__effortsForRoute = effortsForRoute;
    exports.__shortButtonText = shortButtonText;
    exports.__buildPrimaryChangePatch = buildPrimaryChangePatch;
    exports.__buildSubagentChangePatch = buildSubagentChangePatch;
    exports.__isProviderHidden = isProviderHidden;
    exports.__isModelHidden = isModelHidden;
    exports.__filterCatalogByMask = filterCatalogByMask;
    exports.__toggleProviderMask = toggleProviderMask;
    exports.__toggleModelMask = toggleModelMask;
    exports.__resolveIsPresetActive = resolveIsPresetActive;
    exports.__store = S;

    return module.exports;
  },
});
