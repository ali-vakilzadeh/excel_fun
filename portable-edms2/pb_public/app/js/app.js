// App controller and boot for PortableEDMS 2 (server mode).
// - EDMS.app: the session (login, forced PIN change, who am I), the db as the server last sent it,
//   op() = apply locally at once, then send; the server's db replaces the local one when it
//   answers. send() = ops with files (no local apply). Polls the version every 20 s.
// - One reload gate (refresh): when a form is open the db is not replaced under it; the shell
//   shows 'New changes - Reload' instead (state.stale).
// The controller is DOM-free; it talks to the page only through EDMS.ui (or the ui given to
// init) and to the server only through EDMS.http (or the http given to init). start() is the
// only DOM code, and it runs only in a browser.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  var POLL_MS = 20000;
  var VIEWS_KEY = "edms2.views.";

  function fail(code, message, status) { var e = new Error(message); e.code = code; if (status) e.status = status; return e; }
  function noop() {}

  var deps = {};
  var state = {
    user: null, db: null, version: 0, today: "", asOf: "", mode: "read",
    status: { kind: "clean", message: "" }, stale: false
  };
  var timer = null, busy = false, disabled = false, pendingLogin = null, sessionGen = 0;

  function http() { return deps.http || EDMS.http; }
  function ui() { return deps.ui || EDMS.ui || {}; }
  function uiCall(name) {
    var u = ui(), args = Array.prototype.slice.call(arguments, 1);
    return typeof u[name] === "function" ? u[name].apply(u, args) : undefined;
  }
  function formOpen() { return !!uiCall("isFormOpen"); }
  function emit(ev, payload) { if (EDMS.bus) EDMS.bus.emit(ev, payload); }
  function setStatus(kind, message) {
    state.status = { kind: kind, message: message || "" };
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
      set: function (k, v) { try { if (ls) { ls.setItem(k, v); return; } } catch (e) { /* blocked */ } mem[k] = String(v); },
      remove: function (k) { try { if (ls) { ls.removeItem(k); return; } } catch (e) { /* blocked */ } delete mem[k]; }
    };
  }

  function init(d) {
    d = d || {};
    clearPoll();
    deps = {
      http: d.http || null,
      ui: d.ui || null,
      store: d.store || defaultStore(),
      setTimer: d.setTimer || function (fn, ms) { return setTimeout(fn, ms); },
      clearTimer: d.clearTimer || function (t) { clearTimeout(t); },
      now: d.now || function () { return Date.now(); }
    };
    state.user = null; state.db = null; state.version = 0; state.today = ""; state.asOf = "";
    state.mode = "read"; state.status = { kind: "clean", message: "" }; state.stale = false;
    busy = false; disabled = false; pendingLogin = null; sessionGen++;
  }

  // ---- session -------------------------------------------------------------------------
  // A forced PIN change comes before anything else is shown.
  async function ensurePin(user) {
    if (user && user.mustChangePin) {
      var l = ui().login;
      if (l && l.changePin) await l.changePin(true);
    }
    return user;
  }

  // One login screen at a time: every caller that meets a 401 waits on the same promise.
  function loginOnce() {
    if (pendingLogin) return pendingLogin;
    var l = ui().login;
    if (!l || !l.show) return Promise.reject(fail("AUTH", "Please log in again", 401));
    pendingLogin = Promise.resolve(l.show()).then(ensurePin).then(function (u) {
      pendingLogin = null;
      disabled = false;
      return u;
    }, function (e) { pendingLogin = null; throw e; });
    return pendingLogin;
  }

  async function whoAmI() {
    try { return await http().me(); } catch (e) {
      if (!e || e.code !== "AUTH") throw e;
      await loginOnce();
      return http().me();
    }
  }

  // The testable session flow: login when there is no token, forced PIN change, then the db.
  async function boot() {
    if (!http().token()) await loginOnce();
    await ensurePin(await whoAmI());
    await load();
    schedulePoll();
    return state;
  }

  // Loads the caller's db, version, today and user from the server.
  async function load() {
    var gen = sessionGen;
    var r = await http().getDb();
    if (gen !== sessionGen) return state;
    state.db = r.db;
    state.version = r.version;
    state.today = r.today || state.today;
    if (!state.asOf) state.asOf = state.today;
    var prevUser = state.user && state.user.username;
    state.user = r.user || state.user;
    state.stale = false;
    setMode(state.user && state.user.role === "dcc" ? "edit" : "read");
    if (prevUser && state.user && prevUser !== state.user.username) emit("app:user", state.user);
    emit("app:loaded", state);
    emit("app:state", state.status);
    return state;
  }

  // The reload gate: never replace the db under an open form.
  function refresh() {
    if (formOpen()) {
      state.stale = true;
      emit("app:state", state.status);
      return Promise.resolve(false);
    }
    return load().then(function () { return true; });
  }
  // The user asked for it ('Reload'): load now.
  function reload() { return load(); }

  function markDisabled(e) {
    if (!disabled) uiCall("showError", "Your account is disabled", [(e && e.message) || "Your account is disabled"]);
    disabled = true;
    setStatus("error", "Your account is disabled");
  }

  // ---- writes ---------------------------------------------------------------------------
  // Applies the op to the local db at once (throws on a validation or role error, nothing sent),
  // then sends it. Returns {result, saved}: saved resolves true when the server took it (the db is
  // then the server's), false when the server refused it (message shown, db reloaded), and
  // rejects with code AUTH after a new login (the caller's form stays open).
  function op(name, args) {
    if (busy) throw fail("BUSY", "Saving, please wait");
    if (!state.db || !state.user) throw fail("AUTH", "Please log in again", 401);
    var db = state.db;
    var payload = JSON.parse(JSON.stringify(args || {}));
    var settingsBefore = JSON.stringify(db.settings);
    var result, error = null, touched = false;
    db.__journal = [];
    try {
      result = EDMS.ops.run(db, state.user, name, args || {}, { today: state.today || undefined });
    } catch (e) {
      error = e;
    } finally {
      touched = (db.__journal && db.__journal.length > 0) || JSON.stringify(db.settings) !== settingsBefore;
      delete db.__journal;
    }
    if (error) {
      // model.batch rolls back added records only: a half-applied op is undone by a reload.
      if (touched) refresh().catch(noop);
      throw error;
    }
    busy = true;
    setStatus("saving");
    emit("db:changed", { op: name });
    var saved = http().op(name, payload).then(function () {
      busy = false;
      return refresh().then(function () { setStatus("clean"); return true; });
    }, function (e) {
      busy = false;
      return refused(e, true);
    });
    saved.catch(noop);   // v1-style callers may ignore it
    return { result: result, saved: saved };
  }

  // After a failed op or send. show: op refusals are shown here; send errors go to the form.
  function refused(e, show) {
    var code = e && e.code;
    if (code === "AUTH") {
      setStatus("clean");
      // An op's form has usually closed already: say the change is gone once the user is back.
      return loginOnce().then(function () { return refresh(); }).then(function () {
        if (show) uiCall("showError", "Not saved", ["You were logged out before this change reached the server, so it was not saved. Please enter it again."]);
        throw e;
      });
    }
    if (code === "DISABLED") {
      markDisabled(e);
      if (show) return false;
      throw e;
    }
    if (!show) { setStatus("clean"); return Promise.reject(e); }   // a send changed nothing locally
    var lines = [(e && e.message) || "The change was not saved"];
    if (e && Array.isArray(e.errors)) e.errors.slice(0, 20).forEach(function (x) { lines.push(x && x.msg ? (x.row ? "Row " + x.row + ": " : "") + x.msg : String(x)); });
    uiCall("showError", "Not saved", lines);
    return refresh().then(function () {
      setStatus("clean");
      return false;
    }, function (e2) {
      setStatus("error", (e2 && e2.message) || "Could not reload");
      return false;
    });
  }

  // An op with files (submit, returnComments): not applied locally. Resolves the op's result
  // after the db is reloaded; rejects with the server's error for the form to show.
  function send(name, args, files) {
    return serverOnly(function () { return http().send(name, args || {}, files || {}); });
  }
  // An op run on the server only, as JSON (the MDR migration: the server's result carries the
  // snapshot name, and running it here first would only repeat the work). Like send otherwise.
  function call(name, args) {
    return serverOnly(function () { return http().op(name, args || {}); });
  }
  function serverOnly(request) {
    if (busy) throw fail("BUSY", "Saving, please wait");
    if (!state.user) throw fail("AUTH", "Please log in again", 401);
    busy = true;
    setStatus("saving");
    return request().then(function (r) {
      busy = false;
      return refresh().then(function () { setStatus("clean"); return r ? r.result : undefined; });
    }, function (e) {
      busy = false;
      return refused(e, false);
    });
  }

  // ---- polling ---------------------------------------------------------------------------
  function clearPoll() { if (timer && deps.clearTimer) { deps.clearTimer(timer); } timer = null; }
  function schedulePoll() {
    clearPoll();
    if (!state.user || disabled) return;
    timer = deps.setTimer(function () { timer = null; poll(); }, POLL_MS);
  }
  function poll() {
    if (!state.user || disabled) return Promise.resolve();
    if (busy || pendingLogin) { schedulePoll(); return Promise.resolve(); }
    var gen = sessionGen;
    return http().version().then(function (v) {
      if (gen !== sessionGen) return null;
      if (v !== state.version) return refresh();
      return null;
    }).catch(function (e) {
      if (gen !== sessionGen) return null;
      if (e && e.code === "AUTH") return loginOnce().then(function () { return refresh(); });
      if (e && e.code === "DISABLED") { markDisabled(e); return null; }
      return null;   // the server is away for a moment: try again next time
    }).catch(noop).then(function () {
      if (gen === sessionGen) schedulePoll();
    });
  }

  async function logout() {
    clearPoll();
    try { await http().logout(); } catch (e) { /* the token goes anyway */ }
    if (http().setToken) http().setToken(null);
    sessionGen++;
    busy = false; disabled = false; pendingLogin = null;
    state.user = null; state.db = null; state.version = 0; state.stale = false;
    state.status = { kind: "clean", message: "" };
    emit("app:logout");
  }

  // ---- saved register views, per user in localStorage -------------------------------------
  var views = {
    get: function () {
      if (!state.user) return [];
      var raw = deps.store.get(VIEWS_KEY + state.user.username);
      if (!raw) return [];
      try { var v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch (e) { return []; }
    },
    set: function (list) {
      if (!state.user) return;
      deps.store.set(VIEWS_KEY + state.user.username, JSON.stringify(list || []));
      emit("views:changed", list);
    }
  };

  function statusText(st) {
    st = st || state.status;
    switch (st.kind) {
      case "saving": return "Saving…";
      case "error": return st.message || "Not saved";
      default: return "";
    }
  }

  // ---- start (browser only) -------------------------------------------------------------
  function markError(msg) {
    var body = g.document && g.document.body;
    if (body) body.setAttribute("data-edms-error", String(msg));
    if (EDMS.ui && EDMS.ui.shell && EDMS.ui.shell.errorBanner) {
      try { EDMS.ui.shell.errorBanner(String(msg)); } catch (e) { /* the banner is best effort */ }
    }
  }

  async function start() {
    var doc = g.document;
    g.addEventListener("error", function (ev) { markError(ev && ev.message ? ev.message : "Script error"); });
    g.addEventListener("unhandledrejection", function (ev) {
      var r = ev && ev.reason;
      markError(r && r.message ? r.message : String(r));
    });
    g.addEventListener("beforeunload", function (ev) {
      if (busy) { ev.preventDefault(); ev.returnValue = ""; }
    });
    init({});
    EDMS.bus.on("app:logout", function () { g.location.reload(); });
    var shell = EDMS.ui.shell;
    try {
      await boot();
    } catch (e) {
      if (shell && shell.mount) shell.mount();
      if (shell && shell.showMessage) shell.showMessage("Could not start", [(e && e.message) || String(e)]);
      doc.body.setAttribute("data-edms-ready", "1");
      return;
    }
    if (shell && shell.mount) shell.mount();
    if (shell && shell.start) await shell.start(new g.URLSearchParams(g.location.search));
    doc.body.setAttribute("data-edms-ready", "1");
  }

  EDMS.app = {
    state: state,
    POLL_MS: POLL_MS,
    init: init, boot: boot, load: load, reload: reload, refresh: refresh, poll: poll,
    op: op, send: send, call: call, logout: logout, views: views,
    deps: function () { return deps; },
    statusText: statusText, start: start
  };

  if (g.document && g.document.body && !g.EDMS_NO_BOOT) {
    start().catch(function (e) { markError((e && e.message) || String(e)); });
  }
})(typeof window !== "undefined" ? window : globalThis);
