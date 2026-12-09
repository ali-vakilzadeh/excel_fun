// T4.1: the browser controller (EDMS.app) against a fake http and a fake ui, and the
// HTTP client (EDMS.http) against a fake fetch. No DOM, no server.
const { test } = require("node:test");
const assert = require("node:assert");
const { loadWithContext, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/journal.js", "core/status.js", "core/query.js",
  "core/progress.js", "core/roles.js", "core/scope.js", "core/actions.js", "io/csv.js", "io/import.js", "core/ops.js",
  "storage/http.js", "app.js"];

const USERS = {
  dcc: { id: "u1", username: "dcc1", name: "DCC One", role: "dcc", partyId: "p_CTRL", active: true, mustChangePin: false },
  viewer: { id: "u2", username: "viewer", name: "Viewer", role: "viewer", partyId: "", active: true, mustChangePin: false },
  vendor: { id: "u6", username: "vendor1", name: "Vendor One", role: "vendor", partyId: "p_V1", active: true, mustChangePin: false }
};
const TODAY = "2026-03-10";

function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
function httpError(status, code, message) {
  const e = new Error(message);
  e.status = status; e.code = code;
  return e;
}
const flush = () => new Promise((r) => setImmediate(r));

// One loaded app with a fake http, fake ui and fake timers. log records the order of calls.
function world(opts) {
  opts = opts || {};
  const { EDMS: E } = loadWithContext(FILES);
  const base = E.model.createEmptyDb("P");
  E.model.add(base, "parties", { id: "p_V1", name: "Vendor One", kind: "originator", code: "V1" });
  const baseJson = JSON.stringify(base);
  const log = [];
  let version = 1, dbLoads = 0;
  let user = Object.assign({}, opts.user || USERS.dcc);
  const http = {
    tok: opts.token === undefined ? "t1" : opts.token,
    token() { return this.tok; },
    setToken(t) { this.tok = t; },
    me() { log.push("me"); return Promise.resolve(Object.assign({}, user)); },
    getDb() {
      log.push("getDb"); dbLoads++;
      if (http.failGetDb) return Promise.reject(http.failGetDb);
      return Promise.resolve({ db: JSON.parse(baseJson), version, today: TODAY, user: Object.assign({}, user) });
    },
    version() { log.push("version"); return Promise.resolve(version); },
    opCalls: [], next: null,
    op(name, args) { log.push("op:" + name); this.opCalls.push({ name, args: plain(args) }); this.next = deferred(); return this.next.promise; },
    sendCalls: [],
    send(name, args, files) { log.push("send:" + name); this.sendCalls.push({ name, args: plain(args), files }); this.next = deferred(); return this.next.promise; },
    logout() { log.push("logout"); return Promise.resolve({ ok: true }); }
  };
  const ui = {
    errors: [], formOpen: false, closed: 0,
    showError(title, lines) { log.push("showError"); this.errors.push({ title, lines: plain(lines) }); },
    isFormOpen() { return this.formOpen; },
    closeForm() { this.closed++; },
    toast() {},
    login: {
      shows: 0,
      show() { log.push("login.show"); this.shows++; http.tok = "t2"; return Promise.resolve(Object.assign({}, user)); },
      changePin(force) { log.push("changePin:" + force); user.mustChangePin = false; return Promise.resolve(); }
    }
  };
  const timers = [];
  E.app.init({
    http, ui, store: memStore(),
    setTimer(fn, ms) { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer(t) { if (t) t.live = false; }
  });
  return {
    E, app: E.app, http, ui, log, timers,
    setUser(u) { user = Object.assign({}, u); },
    bumpVersion() { version++; },
    loads: () => dbLoads,
    // runs the live poll timer once
    async tick() {
      const t = timers.filter((x) => x.live && x.ms === E.app.POLL_MS).pop();
      assert.ok(t, "a poll timer is set");
      t.live = false;
      t.fn();
      await flush(); await flush();
    }
  };
}
function memStore() {
  const m = {};
  return { get: (k) => (k in m ? m[k] : null), set: (k, v) => { m[k] = String(v); }, remove: (k) => { delete m[k]; }, m };
}
async function booted(opts) {
  const w = world(opts);
  await w.app.boot();
  return w;
}
const ADD = { docNo: "X-001", title: "Pump", originatorId: "p_V1" };

test("boot without a token shows the login; a forced PIN change comes before the db loads", async () => {
  const w = world({ token: null, user: Object.assign({}, USERS.dcc, { mustChangePin: true }) });
  await w.app.boot();
  assert.deepStrictEqual(w.log.slice(0, 4), ["login.show", "changePin:true", "me", "getDb"]);
  assert.equal(w.app.state.user.username, "dcc1");
  assert.equal(w.app.state.user.mustChangePin, false);
  assert.equal(w.app.state.today, TODAY);
  assert.equal(w.app.state.asOf, TODAY);
  assert.equal(w.app.state.version, 1);
});

test("boot with a token asks the server who it is; no login screen", async () => {
  const w = await booted();
  assert.deepStrictEqual(w.log.slice(0, 2), ["me", "getDb"]);
  assert.equal(w.ui.login.shows, 0);
});

test("mode is 'edit' only for the DCC", async () => {
  assert.equal((await booted()).app.state.mode, "edit");
  assert.equal((await booted({ user: USERS.viewer })).app.state.mode, "read");
  assert.equal((await booted({ user: USERS.vendor })).app.state.mode, "read");
});

test("op: a validation error throws at once and sends nothing", async () => {
  const w = await booted();
  assert.throws(() => w.app.op("addDocument", { title: "no number", originatorId: "p_V1" }), (e) => e.code === "REQUIRED" || e.status === 400);
  assert.equal(w.http.opCalls.length, 0);
  assert.equal(w.app.state.status.kind, "clean");
  assert.throws(() => w.app.op("no.such.op", {}), (e) => e.code === "NOT_FOUND");
  const v = await booted({ user: USERS.viewer });
  assert.throws(() => v.app.op("addDocument", ADD), (e) => e.code === "FORBIDDEN");
  assert.equal(v.http.opCalls.length, 0);
});

test("op: applied at once, 'saving', then the db is replaced by the server's and 'clean'", async () => {
  const w = await booted();
  const before = w.app.state.db;
  let changed = 0;
  w.E.bus.on("db:changed", () => changed++);
  const r = w.app.op("addDocument", ADD);
  assert.equal(r.result.docNo, "X-001");
  assert.ok(w.app.state.db.documents.some((d) => d.docNo === "X-001"), "applied locally at once");
  assert.ok(changed >= 1, "db:changed emitted");
  assert.equal(w.app.state.status.kind, "saving");
  assert.deepStrictEqual(w.http.opCalls, [{ name: "addDocument", args: ADD }]);
  assert.ok(!("__journal" in w.app.state.db), "no journal left on the browser db");
  w.bumpVersion();
  w.http.next.resolve({ result: { id: "doc_server" }, version: 2 });
  assert.equal(await r.saved, true);
  assert.notStrictEqual(w.app.state.db, before);
  assert.equal(w.app.state.status.kind, "clean");
  assert.equal(w.app.state.version, 2);
  assert.equal(w.log.filter((x) => x === "getDb").length, 2);
});

test("op: a second op while saving is refused with BUSY", async () => {
  const w = await booted();
  w.app.op("addDocument", ADD);
  assert.throws(() => w.app.op("addDocument", Object.assign({}, ADD, { docNo: "X-002" })),
    (e) => e.code === "BUSY" && e.message === "Saving, please wait");
  assert.equal(w.http.opCalls.length, 1);
  assert.throws(() => w.app.send("submit", {}, {}), (e) => e.code === "BUSY");
});

test("op: the server refuses (409): the message is shown and the db reloaded", async () => {
  const w = await booted();
  const r = w.app.op("addDocument", ADD);
  w.http.next.reject(httpError(409, "BAD_STATE", "X-001 was already forwarded"));
  assert.equal(await r.saved, false);
  assert.equal(w.ui.errors.length, 1);
  assert.ok(JSON.stringify(w.ui.errors[0]).includes("X-001 was already forwarded"));
  assert.equal(w.log.filter((x) => x === "getDb").length, 2, "reloaded");
  assert.ok(!w.app.state.db.documents.some((d) => d.docNo === "X-001"), "the local change is gone");
  assert.equal(w.app.state.status.kind, "clean");
  w.app.op("addDocument", ADD);   // not busy any more
});

test("RF5: op gets 401: login again, the promise rejects AUTH, the open form stays open", async () => {
  const w = await booted();
  w.ui.formOpen = true;
  const r = w.app.op("addDocument", ADD);
  w.http.next.reject(httpError(401, "AUTH", "Please log in again"));
  await assert.rejects(r.saved, (e) => e.code === "AUTH");
  assert.equal(w.ui.login.shows, 1);
  assert.equal(w.ui.closed, 0, "closeForm not called");
  assert.equal(w.app.state.stale, true, "the form is open: no reload under it, a stale flag instead");
  assert.equal(w.app.state.status.kind, "clean");
  w.app.op("addDocument", Object.assign({}, ADD, { docNo: "X-009" }));   // the user can press Send again
});

test("RF5: op gets 401 after its form closed: login again, then 'Not saved' is shown and the change is gone", async () => {
  const w = await booted();
  const r = w.app.op("addDocument", ADD);
  w.http.next.reject(httpError(401, "AUTH", "Please log in again"));
  await assert.rejects(r.saved, (e) => e.code === "AUTH");
  assert.equal(w.ui.login.shows, 1);
  assert.equal(w.ui.errors.length, 1, "the user is told the change was not saved");
  assert.equal(w.ui.errors[0].title, "Not saved");
  assert.match(w.ui.errors[0].lines.join(" "), /logged out/);
  assert.ok(w.log.indexOf("showError") > w.log.lastIndexOf("getDb"), "shown after the reload");
  assert.ok(!w.app.state.db.documents.some((d) => d.docNo === ADD.docNo), "the local change is gone");
});

test("RF5: send gets 401: login again and the promise rejects AUTH; form not closed", async () => {
  const w = await booted({ user: USERS.vendor });
  w.ui.formOpen = true;
  const p = w.app.send("submit", { items: [] }, { f1: "file" });
  assert.equal(w.http.sendCalls.length, 1);
  w.http.next.reject(httpError(401, "AUTH", "Please log in again"));
  await assert.rejects(p, (e) => e.code === "AUTH");
  assert.equal(w.ui.login.shows, 1);
  assert.equal(w.ui.closed, 0);
  assert.equal(w.ui.errors.length, 0, "the form shows send errors itself");
});

test("send: other refusals reject to the caller; success reloads and resolves the result", async () => {
  const w = await booted({ user: USERS.vendor });
  const p = w.app.send("submit", { items: [] }, {});
  w.http.next.reject(httpError(400, "BAD_FILE", "x.pdf is not a real PDF"));
  await assert.rejects(p, (e) => e.code === "BAD_FILE");
  assert.equal(w.ui.errors.length, 0);
  const q = w.app.send("submit", { items: [] }, {});
  w.http.next.resolve({ result: { tr: { number: "TR-IN-0001" } }, version: 2 });
  assert.equal((await q).tr.number, "TR-IN-0001");
  assert.equal(w.log.filter((x) => x === "getDb").length, 2);
});

test("a 403 'Your account is disabled' shows the message once and does not reload", async () => {
  const w = await booted();
  const r = w.app.op("addDocument", ADD);
  w.http.next.reject(httpError(403, "DISABLED", "Your account is disabled"));
  assert.equal(await r.saved, false);
  assert.equal(w.ui.errors.length, 1);
  assert.equal(w.log.filter((x) => x === "getDb").length, 1, "no reload");
  assert.equal(w.app.state.status.kind, "error");
  await w.tick();
  assert.equal(w.log.filter((x) => x === "version").length, 0, "polling stops for a disabled account");
});

test("one login at a time: two 401s at once show one login screen", async () => {
  const w = await booted();
  let release;
  w.ui.login.show = function () { w.log.push("login.show"); this.shows++; return new Promise((r) => { release = () => r(Object.assign({}, USERS.dcc)); }); };
  w.ui.login.shows = 0;
  const r = w.app.op("addDocument", ADD);
  w.http.next.reject(httpError(401, "AUTH", "Please log in again"));
  await flush();
  w.http.version = () => Promise.reject(httpError(401, "AUTH", "Please log in again"));
  w.app.poll();
  await flush(); await flush();
  assert.equal(w.ui.login.shows, 1);
  release();
  await assert.rejects(r.saved, (e) => e.code === "AUTH");
});

test("polling: same version no reload; newer version reloads; with a form open only the stale flag", async () => {
  const w = await booted();
  assert.equal(w.app.POLL_MS, 20000);
  await w.tick();
  assert.equal(w.loads(), 1);
  w.bumpVersion();
  await w.tick();
  assert.equal(w.loads(), 2);
  assert.equal(w.app.state.version, 2);
  w.bumpVersion();
  w.ui.formOpen = true;
  let states = 0;
  w.E.bus.on("app:state", () => states++);
  await w.tick();
  assert.equal(w.loads(), 2, "no reload under an open form");
  assert.equal(w.app.state.stale, true);
  assert.ok(states >= 1, "the shell hears about it");
  w.ui.formOpen = false;
  await w.app.reload();
  assert.equal(w.loads(), 3);
  assert.equal(w.app.state.stale, false);
});

test("polling waits while an op is saving", async () => {
  const w = await booted();
  w.app.op("addDocument", ADD);
  w.bumpVersion();
  await w.tick();
  assert.equal(w.log.filter((x) => x === "version").length, 0);
});

test("views live in localStorage per user", async () => {
  const w = await booted();
  assert.deepStrictEqual(plain(w.app.views.get()), []);
  w.app.views.set([{ name: "Mine", columns: ["docNo"] }]);
  assert.deepStrictEqual(plain(w.app.views.get()), [{ name: "Mine", columns: ["docNo"] }]);
  const raw = w.app.deps().store.get("edms2.views.dcc1");
  assert.deepStrictEqual(JSON.parse(raw), [{ name: "Mine", columns: ["docNo"] }]);
});

test("logout tells the server, forgets the token and stops polling", async () => {
  const w = await booted();
  await w.app.logout();
  assert.ok(w.log.includes("logout"));
  assert.equal(w.http.tok, null);
  assert.equal(w.app.state.user, null);
  assert.equal(w.app.state.db, null);
  assert.equal(w.timers.filter((t) => t.live).length, 0);
});

// ---- EDMS.http -------------------------------------------------------------------------
function httpWorld(responses) {
  const { EDMS: E, ctx } = loadWithContext(["core/ns.js", "storage/http.js"]);
  const store = memStore();
  const calls = [];
  ctx.FormData = FormData;
  ctx.Blob = Blob;
  ctx.fetch = async (url, init) => {
    init = init || {};
    calls.push({ url, method: init.method || "GET", headers: init.headers || {}, body: init.body });
    const r = responses.shift() || { status: 200, body: {} };
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
  };
  E.http.init({ store });
  return { E, H: E.http, calls, store };
}

test("http: the token is kept in localStorage and sent; a 401 forgets it", async () => {
  const { H, calls, store } = httpWorld([{ status: 200, body: { db: {}, version: 3, today: TODAY, user: USERS.dcc } },
    { status: 401, body: { code: "AUTH", message: "Please log in again" } }]);
  H.setToken("abc");
  assert.equal(store.get("edms2.token"), "abc");
  assert.equal((await H.getDb()).version, 3);
  assert.equal(calls[0].url, "/api/edms/db");
  assert.equal(calls[0].headers.Authorization, "abc");
  await assert.rejects(H.version(), (e) => e.status === 401 && e.code === "AUTH" && e.message === "Please log in again");
  assert.equal(H.token(), null);
  assert.equal(store.get("edms2.token"), null);
});

test("http: login maps PocketBase's errors to codes; success stores the token and returns the user", async () => {
  const bad = httpWorld([{ status: 400, body: { status: 400, message: "Failed to authenticate.", data: {} } }]);
  await assert.rejects(bad.H.login("vendor1", "1234"), (e) => e.code === "BAD_LOGIN" && e.status === 400 && /PIN/.test(e.message));
  const off = httpWorld([{ status: 403, body: { status: 403, message: "Your account is disabled", data: {} } }]);
  await assert.rejects(off.H.login("vendor2", "0000"), (e) => e.code === "DISABLED" && e.message === "Your account is disabled");
  const ok = httpWorld([{ status: 200, body: { token: "tok9", record: { id: "u1" } } }, { status: 200, body: USERS.dcc }]);
  const u = await ok.H.login("dcc1", "0000");
  assert.equal(u.username, "dcc1");
  assert.equal(ok.H.token(), "tok9");
  assert.equal(ok.calls[0].url, "/api/collections/users/auth-with-password");
  assert.deepStrictEqual(JSON.parse(ok.calls[0].body), { identity: "dcc1", password: "0000" });
  assert.equal(ok.calls[1].url, "/api/edms/me");
  assert.equal(ok.calls[1].headers.Authorization, "tok9");
});

test("http: a 403 on any route with 'disabled' is code DISABLED; op errors keep their code", async () => {
  const { H } = httpWorld([{ status: 403, body: { code: "DISABLED", message: "Your account is disabled" } },
    { status: 409, body: { code: "BAD_STATE", message: "X was already forwarded" } },
    { status: 400, body: { code: "IMPORT_ERRORS", message: "Row 2: bad", errors: [{ row: 2, msg: "bad" }] } }]);
  H.setToken("t");
  await assert.rejects(H.me(), (e) => e.code === "DISABLED" && e.status === 403);
  await assert.rejects(H.op("forwardToReviewers", {}), (e) => e.code === "BAD_STATE" && e.status === 409);
  await assert.rejects(H.op("importMdl", {}), (e) => e.code === "IMPORT_ERRORS" && e.errors.length === 1);
  assert.equal(H.token(), "t", "only a 401 forgets the token");
});

test("http: changePin stores the new token the server returns", async () => {
  const { H, calls } = httpWorld([{ status: 200, body: { ok: true, token: "fresh" } }]);
  H.setToken("old");
  await H.changePin("0000", "4821");
  assert.equal(H.token(), "fresh");
  assert.deepStrictEqual(JSON.parse(calls[0].body), { old: "0000", pin: "4821" });
});

test("http: op posts JSON; send posts multipart with the op part and the files", async () => {
  const { H, calls } = httpWorld([{ status: 200, body: { result: 1, version: 2 } }, { status: 200, body: { result: 2, version: 3 } }]);
  H.setToken("t");
  assert.deepStrictEqual(plain(await H.op("addDocument", { docNo: "A" })), { result: 1, version: 2 });
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.deepStrictEqual(JSON.parse(calls[0].body), { name: "addDocument", args: { docNo: "A" } });
  const f = new Blob(["%PDF-1.4"], { type: "application/pdf" });
  await H.send("submit", { items: [{ files: [{ upload: "f1" }] }] }, { f1: f });
  const body = calls[1].body;
  assert.ok(body instanceof FormData);
  assert.deepStrictEqual(JSON.parse(body.get("op")), { name: "submit", args: { items: [{ files: [{ upload: "f1" }] }] } });
  assert.ok(body.get("f1"));
  assert.equal(calls[1].headers["Content-Type"], undefined, "the browser sets the multipart boundary");
});

test("http: fileUrl fetches a fresh file token each time", async () => {
  const { H, calls } = httpWorld([{ status: 200, body: { token: "ft1" } }, { status: 200, body: { token: "ft2" } }]);
  H.setToken("t");
  assert.equal(await H.fileUrl("V1/V1-001/A/a b#c.pdf"), "/api/edms/file?path=" + encodeURIComponent("V1/V1-001/A/a b#c.pdf") + "&token=ft1");
  assert.equal(await H.fileUrl("x.pdf"), "/api/edms/file?path=x.pdf&token=ft2");
  assert.equal(calls[0].url, "/api/edms/file-token");
  assert.equal(calls[0].method, "POST");
});

test("http: loginNames needs no token; a network failure is code NETWORK", async () => {
  const { H, calls } = httpWorld([{ status: 200, body: [{ username: "dcc1", name: "DCC One" }] }]);
  assert.deepStrictEqual(plain(await H.loginNames()), [{ username: "dcc1", name: "DCC One" }]);
  assert.equal(calls[0].headers.Authorization, undefined);
  const w2 = httpWorld([]);
  w2.E.http.init({ store: memStore(), fetch: () => Promise.reject(new TypeError("Failed to fetch")) });
  await assert.rejects(w2.H.version(), (e) => e.code === "NETWORK" && /server/i.test(e.message));
});

test("index.html loads every script that exists, the shared core in the hooks' order", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..");
  const html = fs.readFileSync(path.join(root, "pb_public", "index.html"), "utf8");
  const srcs = [...html.matchAll(/<script src="app\/js\/([^"]+)"><\/script>/g)].map((m) => m[1]);
  srcs.forEach((s) => assert.ok(fs.existsSync(path.join(root, "pb_public", "app", "js", s)), s + " exists"));
  assert.ok(html.includes("data-edms-error"), "the early error catcher stays");
  const core = [...fs.readFileSync(path.join(root, "pb_hooks", "lib", "core.js"), "utf8").matchAll(/"((?:core|io)\/[a-z-]+\.js)"/g)].map((m) => m[1]);
  const at = core.map((f) => srcs.indexOf(f));
  at.forEach((i, k) => assert.ok(i >= 0, core[k] + " is in index.html"));
  assert.deepStrictEqual(at.slice().sort((a, b) => a - b), at, "same relative order as the hooks");
  assert.equal(srcs[srcs.length - 1], "app.js");
  ["storage/http.js", "ui/login.js", "ui/dom.js"].forEach((f) => assert.ok(srcs.indexOf(f) >= 0 && srcs.indexOf(f) < srcs.indexOf("app.js"), f));
});

test("call: a server-only op as JSON (http.op, not run locally); BUSY while it runs; success reloads and resolves the server's result", async () => {
  const w = await booted();
  const dbBefore = w.app.state.db;
  const p = w.app.call("importMdr", { rows: [["Doc No"]], profile: {} });
  assert.equal(w.http.opCalls.length, 1);
  assert.equal(w.http.opCalls[0].name, "importMdr");
  assert.equal(w.http.sendCalls.length, 0);
  assert.strictEqual(w.app.state.db, dbBefore, "nothing applied locally");
  assert.throws(() => w.app.call("importMdr", {}), (e) => e.code === "BUSY");
  assert.throws(() => w.app.op("addDocument", ADD), (e) => e.code === "BUSY");
  w.http.next.resolve({ result: { counts: { documents: 3 }, snapshot: "before-import-20261209-120000.json" }, version: 2 });
  assert.equal((await p).snapshot, "before-import-20261209-120000.json");
  assert.equal(w.log.filter((x) => x === "getDb").length, 2);
  assert.equal(w.app.state.status.kind, "clean");
});

test("call: a refusal rejects to the caller with its fatal list; no dialog", async () => {
  const w = await booted();
  const p = w.app.call("importMdr", {});
  const e = httpError(400, "IMPORT_FATAL", "Doc No is not mapped");
  e.fatal = ["Doc No is not mapped"];
  w.http.next.reject(e);
  await assert.rejects(p, (x) => x.code === "IMPORT_FATAL" && x.fatal[0] === "Doc No is not mapped");
  assert.equal(w.ui.errors.length, 0);
  assert.equal(w.app.state.status.kind, "clean");
});

test("http: an error body's fatal list is kept on the error", async () => {
  const { H } = httpWorld([{ status: 400, body: { code: "IMPORT_FATAL", message: "x", fatal: ["Doc No is not mapped", "y"] } }]);
  H.setToken("t");
  await assert.rejects(H.op("importMdr", {}), (e) => e.code === "IMPORT_FATAL" && e.fatal.length === 2 && e.fatal[0] === "Doc No is not mapped");
});
