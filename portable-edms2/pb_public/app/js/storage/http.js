// HTTP client for the PortableEDMS 2 server (EDMS.http). The auth token lives in localStorage
// under 'edms2.token' and goes in the Authorization header. Every failure is an
// Error{code, message, status}: errors are mapped by status and route, never by message text.
// A 401 forgets the token. No DOM access (loads in Node with a fake fetch).
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  var TOKEN_KEY = "edms2.token";
  var deps = { store: null, fetch: null };
  var memToken = null;

  function fail(code, message, status, extra) {
    var e = new Error(message);
    e.code = code;
    e.status = status || 0;
    if (extra && Array.isArray(extra.errors)) e.errors = extra.errors;
    if (extra && Array.isArray(extra.fatal)) e.fatal = extra.fatal;
    return e;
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
  function store() { return deps.store || (deps.store = defaultStore()); }

  function init(d) {
    d = d || {};
    deps.store = d.store || null;
    deps.fetch = d.fetch || null;
    memToken = null;
  }

  function token() {
    var t = store().get(TOKEN_KEY);
    return t == null || t === "" ? memToken : t;
  }
  function setToken(t) {
    memToken = t || null;
    if (t) store().set(TOKEN_KEY, t);
    else if (store().remove) store().remove(TOKEN_KEY);
    else store().set(TOKEN_KEY, "");
  }

  // One request. opts: {method, body (object -> JSON, FormData as is), auth (default true), route}.
  async function request(path, opts) {
    opts = opts || {};
    var headers = {};
    var init = { method: opts.method || "GET", headers: headers };
    var tok = opts.auth === false ? null : (opts.token || token());
    if (tok) headers.Authorization = tok;
    if (opts.body !== undefined) {
      if (g.FormData && opts.body instanceof g.FormData) init.body = opts.body;
      else { headers["Content-Type"] = "application/json"; init.body = JSON.stringify(opts.body); }
    }
    var res;
    try {
      res = deps.fetch ? await deps.fetch(path, init) : await g.fetch.call(g, path, init);
    } catch (e) {
      throw fail("NETWORK", "Cannot reach the server. Check that the host PC is on and try again.", 0);
    }
    var text = "";
    try { text = await res.text(); } catch (e) { text = ""; }
    var body = null;
    if (text) { try { body = JSON.parse(text); } catch (e) { body = null; } }
    if (res.status >= 200 && res.status < 300) return body;
    throw mapError(res.status, body || {}, opts.route);
  }

  function mapError(status, body, route) {
    var msg = typeof body.message === "string" && body.message ? body.message : "";
    if (route === "login") {
      // PocketBase's own shape {status, message, data}: 400 wrong name or PIN, 403 disabled.
      if (status === 400) return fail("BAD_LOGIN", "Wrong name or PIN", 400);
      if (status === 403) return fail("DISABLED", msg || "Your account is disabled", 403);
      if (status === 429) return fail("TOO_MANY", "Too many tries. Wait a minute and try again.", 429);
    }
    if (status === 401) {
      setToken(null);
      return fail("AUTH", "Please log in again", 401);
    }
    var code = typeof body.code === "string" && body.code ? body.code
      : status === 403 ? "FORBIDDEN" : status === 404 ? "NOT_FOUND" : status === 409 ? "CONFLICT"
      : status >= 500 ? "SERVER" : "BAD_REQUEST";
    if (!msg) msg = status >= 500 ? "The server had a problem (" + status + "). Try again." : "The request was refused (" + status + ")";
    return fail(code, msg, status, body);
  }

  function loginNames() { return request("/api/edms/login-names", { auth: false }); }

  async function login(username, pin) {
    var r = await request("/api/collections/users/auth-with-password",
      { method: "POST", auth: false, route: "login", body: { identity: String(username), password: String(pin) } });
    if (!r || !r.token) throw fail("BAD_LOGIN", "Wrong name or PIN", 400);
    setToken(r.token);
    return me();
  }
  function me() { return request("/api/edms/me"); }

  async function changePin(oldPin, pin) {
    var r = await request("/api/edms/pin", { method: "POST", body: { old: String(oldPin), pin: String(pin) } });
    if (r && r.token) setToken(r.token);
    return r;
  }

  async function logout() {
    try { return await request("/api/edms/logout", { method: "POST" }); }
    finally { setToken(null); }
  }

  function getDb() { return request("/api/edms/db"); }
  async function version() { return (await request("/api/edms/version")).version; }
  function op(name, args) { return request("/api/edms/op", { method: "POST", body: { name: name, args: args || {} } }); }

  // files: {f1: File|Blob, ...}; args refer to them as {upload: 'f1'}.
  function send(name, args, files) {
    var fd = new g.FormData();
    fd.append("op", JSON.stringify({ name: name, args: args || {} }));
    Object.keys(files || {}).forEach(function (k) {
      var f = files[k];
      if (f && f.name) fd.append(k, f, f.name); else fd.append(k, f);
    });
    return request("/api/edms/op", { method: "POST", body: fd });
  }

  // A link to a stored file. Links cannot carry the header, so each one gets a fresh
  // short-lived file token (180 s by default).
  async function fileUrl(path) {
    var r = await request("/api/edms/file-token", { method: "POST" });
    return "/api/edms/file?path=" + encodeURIComponent(path) + "&token=" + encodeURIComponent(r.token);
  }

  function admin(method, path, body) {
    return request(path, { method: method || "GET", body: body });
  }

  EDMS.http = {
    TOKEN_KEY: TOKEN_KEY,
    init: init, token: token, setToken: setToken, request: request,
    loginNames: loginNames, login: login, me: me, changePin: changePin, logout: logout,
    getDb: getDb, version: version, op: op, send: send, fileUrl: fileUrl, admin: admin
  };
})(typeof window !== "undefined" ? window : globalThis);
