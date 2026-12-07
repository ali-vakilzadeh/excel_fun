// App controller and boot.
// - EDMS.config: the storage mode knob (set here and nowhere else).
// - EDMS.app: state, commit(), autosave, edit mode (name, connect, lock, load), save with
//   conflict handling, reload, "Download my version", Done editing.
// The controller is DOM-free; it talks to the page only through EDMS.ui (or the ui given to
// init) at call time. boot() is the only DOM code, and it runs only in a browser.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  // Decided by the shared-folder feasibility test: 'fs-access-primary' | 'download-fallback-primary'.
  EDMS.config = { storageMode: "fs-access-primary" };

  var AUTOSAVE_MS = 3000;
  var USER_KEY = "edms.user";
  var DEFAULT_DATA = "data/data.js";
  var BACKSLASH = String.fromCharCode(92);

  function fail(code, message) { var e = new Error(message); e.code = code; return e; }
  function noop() {}

  var deps = {};
  var state = {
    db: null, info: null, adapter: null, mode: "read", dirty: false,
    asOf: EDMS.util ? EDMS.util.today() : "", userName: "",
    status: { kind: "clean", at: null, message: "" },
    conflict: null, params: null, dataUrl: DEFAULT_DATA
  };
  var gen = 0, timer = null, inFlight = null, again = false, offChanged = null;

  function ui() { return deps.ui || EDMS.ui || {}; }
  function uiCall(name) {
    var u = ui(), args = Array.prototype.slice.call(arguments, 1);
    return typeof u[name] === "function" ? u[name].apply(u, args) : undefined;
  }
  function emit(ev, payload) { if (EDMS.bus) EDMS.bus.emit(ev, payload); }
  function setStatus(kind, extra) {
    state.status = { kind: kind, at: (extra && extra.at) || null, message: (extra && extra.message) || "", download: !!(extra && extra.download) };
    emit("app:state", state.status);
  }
  function setMode(mode) {
    if (state.mode === mode) return;
    state.mode = mode;
    emit("app:mode", mode);
  }

  function defaultStore() {
    var ls = null;
    try { ls = g.localStorage || null; } catch (e) { ls = null; }
    var mem = {};
    return {
      get: function (k) { try { if (ls) return ls.getItem(k); } catch (e) { /* blocked */ } return k in mem ? mem[k] : null; },
      set: function (k, v) { try { if (ls) { ls.setItem(k, v); return; } } catch (e) { /* blocked */ } mem[k] = String(v); }
    };
  }

  function clearTimer() { if (timer) { deps.clearTimer(timer); timer = null; } }
  function autosaveOn() {
    return state.mode === "edit" && !state.conflict && !!state.adapter && state.adapter.kind !== "download";
  }
  function scheduleAutosave() {
    clearTimer();
    if (!autosaveOn()) return;
    timer = deps.setTimer(function () { timer = null; save(); }, AUTOSAVE_MS);
  }

  // Any 'db:changed' while editing (single changes and batches alike) marks the session dirty.
  function onChanged() {
    if (state.mode !== "edit") return;
    gen++;
    state.dirty = true;
    if (inFlight) { again = true; emit("app:state", state.status); return; }
    if (!state.conflict && state.status.kind !== "dirty") setStatus("dirty");
    scheduleAutosave();
  }

  function init(opts) {
    opts = opts || {};
    deps = {
      ui: opts.ui || null,
      store: opts.store || defaultStore(),
      setTimer: opts.setTimer || function (fn, ms) { return setTimeout(fn, ms); },
      clearTimer: opts.clearTimer || function (t) { clearTimeout(t); },
      download: opts.download || null,
      now: opts.now || null
    };
    clearTimer();
    gen = 0; inFlight = null; again = false;
    state.adapter = opts.adapter || null;
    state.db = null; state.info = null; state.mode = "read"; state.dirty = false; state.conflict = null;
    state.userName = deps.store.get(USER_KEY) || "";
    state.status = { kind: "clean", at: null, message: "" };
    if (offChanged) offChanged();
    offChanged = EDMS.bus.on("db:changed", onChanged);
  }

  // The only way the UI changes data. Model calls emit 'db:changed' themselves; a direct change
  // (no model call) gets one emitted here, so listeners always see exactly one event per change.
  function commit(fn) {
    if (state.mode !== "edit" || !state.db) throw fail("READ_ONLY", "Switch to Edit mode to change data");
    var before = gen;
    var result = fn(state.db);
    if (gen === before) emit("db:changed", { op: "commit" });
    return result;
  }

  function loadErrorText(e) {
    if (e && e.code === "SCHEMA_TOO_NEW") return "This data was made by a newer version of PortableEDMS. Update the app files.";
    return (e && e.message) || String(e);
  }

  async function load() {
    var res = await state.adapter.load();
    state.db = res.db;
    state.info = res.info;
    emit("app:loaded", state.db);
    return state.db;
  }

  // ---- saving ---------------------------------------------------------------------------
  function saveFailed(e) {
    var code = e && e.code;
    if (code === "CONFLICT" || code === "LOCK_LOST") {
      state.conflict = { code: code, holder: e.holder || null, message: e.message };
      clearTimer();
      setStatus("conflict", { message: e.message });
    } else if (code === "INVALID") {
      setStatus("error", { message: e.message });
      uiCall("showError", "Not saved: the data has errors", e.errors || [e.message]);
    } else {
      setStatus("error", { message: (e && e.message) || String(e) });
      uiCall("showError", "Save failed", [(e && e.message) || String(e)]);
    }
  }

  async function saveOnce() {
    var startGen = gen;
    setStatus("saving");
    try {
      var r = await state.adapter.save(state.db);
      if (gen === startGen) state.dirty = false;
      var download = state.adapter.kind === "download";
      if (download) uiCall("toast", "Downloaded data.js. Copy it over the data.js in the project's data folder.", "warn");
      setStatus(state.dirty ? "dirty" : "saved", { at: r && r.savedAt, download: download });
      return true;
    } catch (e) {
      saveFailed(e);
      return false;
    }
  }

  // One save at a time. A change made while a save runs is saved by the same call afterwards.
  // Resolves true when everything is saved, false when a save failed (the UI was told why).
  function save() {
    if (inFlight) { again = true; return inFlight; }
    if (state.mode !== "edit" || !state.dirty) return Promise.resolve(true);
    if (state.conflict) return Promise.resolve(false);
    inFlight = (async function () {
      var ok = true;
      try {
        do {
          again = false;
          clearTimer();
          ok = await saveOnce();
        } while (ok && again && state.dirty && state.mode === "edit");
      } finally {
        inFlight = null;
      }
      return ok;
    })();
    return inFlight;
  }

  function whenIdle() { return inFlight ? inFlight.then(noop, noop) : Promise.resolve(); }

  // ---- edit mode ---------------------------------------------------------------------------
  function connectFailed(e) {
    if (e && e.name === "AbortError") return "cancelled";
    if (e && e.name === "SecurityError") {
      uiCall("toast", "The browser needs a fresh click to open the folder: press Edit again.", "warn");
    } else if (e && e.code === "WRONG_FOLDER") {
      uiCall("showError", "Wrong folder", [e.message || "Pick the PortableEDMS folder: the one with a data folder that contains data.js."]);
    } else if (e && e.code === "NO_FS_ACCESS") {
      uiCall("showError", "This browser cannot edit the shared folder", [e.message,
        "Open the app in Chrome or Edge, or ask the controller to switch to download mode."]);
    } else {
      uiCall("showError", "Could not open the folder", [(e && e.message) || String(e)]);
    }
    return "cancelled";
  }

  async function enterEdit() {
    if (state.mode === "edit") return "edit";
    var adapter = state.adapter;
    if (!adapter) return "cancelled";
    var name = deps.store.get(USER_KEY);
    if (!name) {
      name = await uiCall("askUserName", "");
      name = name == null ? "" : String(name).trim();
      if (!name) return "cancelled";
      deps.store.set(USER_KEY, name);
    }
    state.userName = name;

    try { await adapter.connect(); } catch (e) { return connectFailed(e); }

    var r;
    try { r = await adapter.acquireLock({ user: name }); } catch (e) {
      uiCall("showError", "Could not write the edit lock", [(e && e.message) || String(e)]);
      return "read";
    }
    if (!r.ok) {
      var holder = r.holder || {};
      var sameUser = !!holder.user && holder.user === name;
      var canTakeOver = !!r.stale || sameUser;
      var choice = await uiCall("lockHeld", { holder: holder, stale: !!r.stale, sameUser: sameUser, canTakeOver: canTakeOver });
      if (choice !== "takeover" || !canTakeOver) return "read";
      try { await adapter.acquireLock({ user: name, force: true }); } catch (e) {
        uiCall("showError", "Could not write the edit lock", [(e && e.message) || String(e)]);
        return "read";
      }
    }

    var res;
    try { res = await adapter.load(); } catch (e) {
      try { await adapter.releaseLock(); } catch (ignore) { /* keep the first error */ }
      uiCall("showError", "Could not load the data", [loadErrorText(e)]);
      return "read";
    }
    state.db = res.db;
    state.info = res.info;
    state.dirty = false;
    state.conflict = null;
    setMode("edit");
    setStatus("clean");
    if (adapter.kind === "download") {
      uiCall("toast", "Download mode: Save downloads a new data.js, which the controller copies over the one in the data folder.", "warn");
    }
    emit("app:loaded", state.db);
    return "edit";
  }

  async function doneEditing() {
    if (state.mode !== "edit") return true;
    clearTimer();
    await whenIdle();
    if (state.conflict) {
      uiCall("toast", "Resolve the conflict first: Reload, or Download my version.", "warn");
      return false;
    }
    if (state.dirty && !(await save())) return false;
    try { await state.adapter.releaseLock(); } catch (e) {
      uiCall("toast", "Could not remove the edit lock: " + ((e && e.message) || e), "warn");
    }
    setMode("read");
    setStatus("clean");
    return true;
  }

  // Re-reads the data file. Unsaved changes are lost, so ask first.
  async function reload() {
    if (state.dirty && !(await uiCall("confirm", "Discard your unsaved changes and reload the data from the file?"))) return false;
    clearTimer();
    await whenIdle();
    var adapter = state.adapter;
    if (state.mode === "edit" && state.conflict && state.conflict.code === "LOCK_LOST") {
      var r = null;
      try { r = await adapter.acquireLock({ user: state.userName }); } catch (e) { r = null; }
      if (!r || !r.ok) {
        var who = r && r.holder && r.holder.user ? r.holder.user : "Someone else";
        setMode("read");
        uiCall("toast", who + " is editing now. You are in read-only mode.", "warn");
      }
    }
    var res;
    try { res = await adapter.load(); } catch (e) {
      uiCall("showError", "Could not reload the data", [loadErrorText(e), "The data on screen is unchanged."]);
      return false;
    }
    state.db = res.db;
    state.info = res.info;
    state.dirty = false;
    state.conflict = null;
    setStatus("clean");
    emit("app:loaded", state.db);
    return true;
  }

  // Saves the session's data as a download, whatever the storage mode (used on a conflict).
  function downloadMine() {
    var a = new EDMS.storage.DownloadAdapter({ download: deps.download || undefined });
    return a.save(state.db).then(function () {
      uiCall("toast", "Downloaded your version as data.js.", "info");
      return true;
    }, function (e) {
      uiCall("showError", "Could not download", e.errors || [e.message]);
      return false;
    });
  }

  // ---- small helpers for the UI ------------------------------------------------------
  // ?data= becomes a <script src>: only relative paths are accepted.
  function safeDataUrl(s) {
    if (s == null) return DEFAULT_DATA;
    s = String(s).trim();
    if (!s) return DEFAULT_DATA;
    // Browsers drop tabs/newlines inside URLs ('ht<TAB>tp:' becomes 'http:'): refuse any control char.
    for (var i = 0; i < s.length; i++) if (s.charCodeAt(i) < 32 || s.charCodeAt(i) === 127) return null;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
    var c = s.charAt(0);
    if (c === "/" || c === BACKSLASH) return null;
    return s;
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function statusText(st) {
    st = st || {};
    switch (st.kind) {
      case "dirty": return "Unsaved changes";
      case "saving": return "Saving…";
      case "conflict": return "Conflict – reload";
      case "error": return "Save failed";
      case "saved": {
        var d = st.at ? new Date(st.at) : null;
        var hm = d && !isNaN(d.getTime()) ? " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes()) : "";
        return (st.download ? "Downloaded" : "Saved") + hm;
      }
      default: return "";
    }
  }

  // ---- boot (browser only) ------------------------------------------------------------
  function markError(msg) {
    var body = g.document && g.document.body;
    if (body) body.setAttribute("data-edms-error", String(msg));
    if (EDMS.ui && EDMS.ui.shell && EDMS.ui.shell.errorBanner) {
      try { EDMS.ui.shell.errorBanner(String(msg)); } catch (e) { /* the banner is best effort */ }
    }
  }

  async function boot() {
    var doc = g.document;
    g.addEventListener("error", function (ev) { markError(ev && ev.message ? ev.message : "Script error"); });
    g.addEventListener("unhandledrejection", function (ev) {
      var r = ev && ev.reason;
      markError(r && r.message ? r.message : String(r));
    });
    g.addEventListener("beforeunload", function (ev) {
      if (state.dirty) { ev.preventDefault(); ev.returnValue = ""; }
    });

    var params = new g.URLSearchParams(g.location.search);
    state.params = params;
    var shell = EDMS.ui.shell;
    var dataUrl = safeDataUrl(params.get("data"));
    if (!dataUrl) {
      init({});
      shell.mount();
      shell.showMessage("Invalid data path", ["?data= must be a relative path to a data.js file."]);
      doc.body.setAttribute("data-edms-ready", "1");
      return;
    }
    state.dataUrl = dataUrl;
    init({ adapter: EDMS.storage.select({ dataUrl: dataUrl }) });
    shell.mount();
    try {
      await load();
    } catch (e) {
      if (e && e.code === "LOAD_FAILED") shell.showNoDatabase(dataUrl);
      else shell.showMessage("Could not load the data", [loadErrorText(e)]);
      doc.body.setAttribute("data-edms-ready", "1");
      return;
    }
    await shell.start(params);
    doc.body.setAttribute("data-edms-ready", "1");
  }

  EDMS.app = {
    state: state,
    AUTOSAVE_MS: AUTOSAVE_MS,
    init: init, load: load, commit: commit, save: save, whenIdle: whenIdle,
    enterEdit: enterEdit, doneEditing: doneEditing, reload: reload, downloadMine: downloadMine,
    safeDataUrl: safeDataUrl, statusText: statusText, boot: boot
  };

  if (g.document && g.document.body && !g.EDMS_NO_BOOT) {
    boot().catch(function (e) { markError((e && e.message) || String(e)); });
  }
})(typeof window !== "undefined" ? window : globalThis);
