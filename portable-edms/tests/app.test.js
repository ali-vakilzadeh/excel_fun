// EDMS.app controller: commit, autosave, edit mode, lock, save, conflict and reload.
// Runs the real FileFolderAdapter over the in-memory folder (helpers/fake-fs.js); the UI is a fake.
const { test } = require("node:test");
const assert = require("node:assert");
const { loadWithContext, plain } = require("./helpers/load");
const ffs = require("./helpers/fake-fs");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js",
  "storage/serialize.js", "storage/file-folder.js", "storage/download.js", "app.js"];
const HOUR = 3600 * 1000;

function settle() {
  let p = Promise.resolve();
  for (let i = 0; i < 30; i++) p = p.then(() => new Promise((r) => setImmediate(r)));
  return p;
}

function fakeTimers() {
  const t = { list: [] };
  t.set = (fn, ms) => { const x = { fn, ms }; t.list.push(x); return x; };
  t.clear = (x) => { t.list = t.list.filter((y) => y !== x); };
  t.fire = () => { const l = t.list; t.list = []; l.forEach((x) => x.fn()); };
  return t;
}

function fakeUi() {
  const ui = { names: ["Sam"], lockChoice: "readonly", confirmAnswer: true, asked: 0,
    lockInfo: null, confirms: [], toasts: [], errors: [] };
  ui.askUserName = async () => { ui.asked++; return ui.names.length ? ui.names.shift() : null; };
  ui.lockHeld = async (info) => { ui.lockInfo = info; return ui.lockChoice; };
  ui.confirm = async (msg) => { ui.confirms.push(msg); return ui.confirmAnswer; };
  ui.toast = (msg, kind) => { ui.toasts.push({ msg, kind: kind || "info" }); };
  ui.showError = (title, lines) => { ui.errors.push({ title, lines: lines || [] }); };
  return ui;
}

function memStore(init) {
  const m = Object.assign({}, init || {});
  return { get: (k) => (k in m ? m[k] : null), set: (k, v) => { m[k] = String(v); }, m };
}

// A shared folder with one project; each tab() is a separate browser tab (own EDMS, own session).
function world() {
  const base = loadWithContext(["core/ns.js", "core/model.js", "storage/serialize.js"]).EDMS;
  const db = base.model.createEmptyDb("App test");
  const root = ffs.makeRoot({ "data/data.js": base.serialize.toDataJs(db), "data/backups/.keep": "" });
  const clock = { t: new Date(2026, 11, 6, 9, 0, 0).getTime() };
  clock.now = () => new Date(clock.t);
  function tab(opts) {
    opts = opts || {};
    const { EDMS: E, ctx } = loadWithContext(FILES);
    const timers = fakeTimers(), ui = fakeUi(), store = opts.store || memStore();
    const downloads = [];
    const adapter = opts.download
      ? new E.storage.DownloadAdapter({ now: clock.now, download: (n, t) => downloads.push({ n, t }),
        injectScript: async () => { E.__inject(); } })
      : new E.storage.FileFolderAdapter({ now: clock.now, idb: null, pickDirectory: async () => opts.pick ? opts.pick() : root,
        injectScript: async () => { E.__inject(); } });
    // Reader load: what the <script> tag would do (window.EDMS_DATA = {...} in the page's global).
    E.__inject = () => { ctx.EDMS_DATA = JSON.parse(JSON.stringify(base.serialize.fromDataJs(ffs.readText(root, "data/data.js")))); };
    const app = E.app;
    app.init({ adapter, ui, store, setTimer: timers.set, clearTimer: timers.clear,
      download: (n, t) => downloads.push({ n, t }) });
    return { E, app, ui, timers, store, adapter, downloads };
  }
  return { base, root, clock, tab };
}

async function openTab(w, opts) {
  const t = w.tab(opts);
  await t.app.load();
  return t;
}

const readDb = (w) => w.base.serialize.fromDataJs(ffs.readText(w.root, "data/data.js"));
const backups = (root) => ffs.list(root, "data/backups").filter((n) => n !== ".keep");

// ---- read mode ---------------------------------------------------------------
test("app: load() fills state.db in read mode; commit() refuses with READ_ONLY", async () => {
  const w = world();
  const t = await openTab(w);
  assert.equal(t.app.state.mode, "read");
  assert.equal(t.app.state.db.settings.projectName, "App test");
  assert.equal(t.app.state.dirty, false);
  assert.throws(() => t.app.commit((db) => { db.settings.projectName = "x"; }), (e) => e.code === "READ_ONLY");
  assert.equal(t.app.state.db.settings.projectName, "App test");
});

test("app: safeDataUrl accepts relative paths only", () => {
  const w = world();
  const t = w.tab();
  const f = t.app.safeDataUrl;
  assert.equal(f(null), "data/data.js");
  assert.equal(f(""), "data/data.js");
  assert.equal(f("tests/fixtures/sample-data.js"), "tests/fixtures/sample-data.js");
  assert.equal(f("../other/data/data.js"), "../other/data/data.js");
  for (const bad of ["http://x/a.js", "//x/a.js", "/a.js", "javascript:alert(1)", "C:/a.js", "data:text/javascript,1",
    String.fromCharCode(92) + String.fromCharCode(92) + "srv" + String.fromCharCode(92) + "a.js",
    // browsers drop tabs and newlines inside URLs, so these would load http://evil/x.js
    "ht" + String.fromCharCode(9) + "tp://evil/x.js", "java" + String.fromCharCode(10) + "script:x", "/" + String.fromCharCode(13) + "/evil/x.js"]) {
    assert.equal(f(bad), null, bad);
  }
});

// ---- entering edit mode ------------------------------------------------------------
test("app: enterEdit asks the user name once, connects, locks and reloads through the folder", async () => {
  const w = world();
  const t = await openTab(w);
  assert.equal(await t.app.enterEdit(), "edit");
  assert.equal(t.app.state.mode, "edit");
  assert.equal(t.app.state.userName, "Sam");
  assert.equal(t.store.get("edms.user"), "Sam");
  assert.equal(JSON.parse(ffs.readText(w.root, "data/edit.lock")).user, "Sam");
  // A save right away works: load() went through the folder handle (no NOT_LOADED).
  t.app.commit((db) => { db.settings.projectName = "Renamed"; });
  assert.equal(await t.app.save(), true);
  assert.equal(readDb(w).settings.projectName, "Renamed");

  assert.equal(await t.app.doneEditing(), true);
  assert.equal(t.app.state.mode, "read");
  assert.equal(ffs.exists(w.root, "data/edit.lock"), false);
  t.ui.names = [];
  assert.equal(await t.app.enterEdit(), "edit", "second time uses the stored name");
  assert.equal(t.ui.asked, 1);
});

test("app: enterEdit stays read-only when the name prompt or the folder picker is cancelled", async () => {
  const w = world();
  const t = await openTab(w);
  t.ui.names = [];
  assert.equal(await t.app.enterEdit(), "cancelled");
  assert.equal(t.app.state.mode, "read");

  const abort = new Error("The user aborted a request."); abort.name = "AbortError";
  const t2 = await openTab(w, { pick: async () => { throw abort; } });
  assert.equal(await t2.app.enterEdit(), "cancelled");
  assert.equal(t2.app.state.mode, "read");
  assert.equal(t2.ui.errors.length, 0, "a cancelled picker is silent");
  assert.equal(ffs.exists(w.root, "data/edit.lock"), false);
});

test("app: WRONG_FOLDER and SecurityError from connect are shown and keep read mode", async () => {
  const w = world();
  const t = await openTab(w, { pick: async () => ffs.makeRoot({ "other.txt": "" }) });
  assert.equal(await t.app.enterEdit(), "cancelled");
  assert.equal(t.app.state.mode, "read");
  assert.match(t.ui.errors.map((e) => e.title + " " + e.lines.join(" ")).join(" "), /data\.js/);

  const picked = await w.root.getDirectoryHandle("data"); // the data folder itself
  const t3 = await openTab(w, { pick: async () => picked });
  assert.equal(await t3.app.enterEdit(), "cancelled");
  assert.match(t3.ui.errors.map((e) => e.lines.join(" ")).join(" "), /folder above/,
    "the app shows the adapter's specific reason, not one generic line");

  const sec = new Error("Must be handling a user gesture"); sec.name = "SecurityError";
  const t2 = await openTab(w, { pick: async () => { throw sec; } });
  assert.equal(await t2.app.enterEdit(), "cancelled");
  assert.match(t2.ui.toasts.concat(t2.ui.errors.map((e) => ({ msg: e.title }))).map((x) => x.msg).join(" "), /Edit again/);
});

test("app: a lock held by another user offers read-only; choosing take-over is refused unless stale", async () => {
  const w = world();
  const a = await openTab(w);
  await a.app.enterEdit();
  const b = await openTab(w);
  b.ui.names = ["Kim"];
  b.ui.lockChoice = "takeover"; // the UI would not offer it; the controller must not obey it either
  assert.equal(await b.app.enterEdit(), "read");
  assert.equal(b.app.state.mode, "read");
  assert.equal(b.ui.lockInfo.holder.user, "Sam");
  assert.equal(b.ui.lockInfo.stale, false);
  assert.equal(b.ui.lockInfo.canTakeOver, false);
  assert.equal(JSON.parse(ffs.readText(w.root, "data/edit.lock")).user, "Sam");
});

test("app: a stale lock can be taken over; the old editor's next save gets LOCK_LOST naming the new holder", async () => {
  const w = world();
  const a = await openTab(w);
  await a.app.enterEdit();
  w.clock.t += 13 * HOUR;
  const b = await openTab(w);
  b.ui.names = ["Kim"];
  b.ui.lockChoice = "takeover";
  assert.equal(await b.app.enterEdit(), "edit");
  assert.equal(b.ui.lockInfo.stale, true);
  assert.equal(b.ui.lockInfo.canTakeOver, true);

  a.app.commit((db) => { db.settings.projectName = "From A"; });
  assert.equal(await a.app.save(), false);
  assert.equal(a.app.state.conflict.code, "LOCK_LOST");
  assert.equal(a.app.state.conflict.holder.user, "Kim");
  assert.equal(a.app.state.status.kind, "conflict");
  assert.equal(a.app.state.dirty, true);
  assert.equal(readDb(w).settings.projectName, "App test", "nothing overwritten");
});

test("app: the same user's own left-over lock can be taken over after a confirm", async () => {
  const w = world();
  const a = await openTab(w);
  await a.app.enterEdit(); // tab closed without Done editing: the lock stays
  const b = await openTab(w, { store: memStore({ "edms.user": "Sam" }) });
  b.ui.lockChoice = "takeover";
  assert.equal(await b.app.enterEdit(), "edit");
  assert.equal(b.ui.lockInfo.sameUser, true);
  assert.equal(b.ui.lockInfo.canTakeOver, true);
});

// ---- commit, dirty, autosave -------------------------------------------------------
test("app: commit marks dirty, emits one db:changed per change, and autosave saves after the delay", async () => {
  const w = world();
  const t = await openTab(w);
  await t.app.enterEdit();
  let events = 0;
  t.E.bus.on("db:changed", () => { events++; });
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-1", title: "One" }));
  assert.equal(events, 1, "model.add already emitted; commit must not emit again");
  t.app.commit((db) => { db.settings.projectName = "Direct"; });
  assert.equal(events, 2, "a direct change emits once from commit");
  assert.equal(t.app.state.dirty, true);
  assert.equal(t.app.state.status.kind, "dirty");
  assert.equal(t.timers.list.length, 1, "one pending autosave (debounced)");
  assert.equal(t.timers.list[0].ms, 3000);

  t.timers.fire();
  await t.app.whenIdle();
  assert.equal(t.app.state.dirty, false);
  assert.equal(t.app.state.status.kind, "saved");
  assert.equal(readDb(w).documents.length, 1);
  assert.equal(backups(w.root).length, 1, "first save of the session makes a backup");
});

test("app: a batch (no coll/id in the event) marks dirty too", async () => {
  const w = world();
  const t = await openTab(w);
  await t.app.enterEdit();
  t.app.commit((db) => t.E.model.batch(db, () => {
    t.E.model.add(db, "documents", { docNo: "D-1" });
    t.E.model.add(db, "documents", { docNo: "D-2" });
  }));
  assert.equal(t.app.state.dirty, true);
});

test("app: overlapping saves run one at a time and do not raise a false CONFLICT", async () => {
  const w = world();
  const t = await openTab(w);
  await t.app.enterEdit();
  // Two adapter saves at once can raise a false CONFLICT on a real disk (the second checks
  // lastModified after the first wrote but before it recorded the new time).
  let active = 0, maxActive = 0;
  const realSave = t.adapter.save.bind(t.adapter);
  t.adapter.save = async (db) => {
    active++; maxActive = Math.max(maxActive, active);
    try { return await realSave(db); } finally { active--; }
  };
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-1" }));
  const p1 = t.app.save();
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-2" })); // lands while p1 runs
  const p2 = t.app.save();
  assert.deepStrictEqual([await p1, await p2].map(Boolean), [true, true]);
  assert.equal(maxActive, 1, "never two adapter saves at once");
  await t.app.whenIdle();
  assert.equal(t.app.state.conflict, null);
  assert.equal(t.app.state.dirty, false);
  assert.deepStrictEqual(plain(readDb(w).documents.map((d) => d.docNo).sort()), ["D-1", "D-2"]);
});

test("app: a change made during a save keeps the session dirty and is saved afterwards", async () => {
  const w = world();
  const t = await openTab(w);
  await t.app.enterEdit();
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-1" }));
  const p = t.app.save();
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-2" }));
  await p;
  await t.app.whenIdle();
  t.timers.fire();
  await t.app.whenIdle();
  assert.equal(t.app.state.dirty, false);
  assert.equal(readDb(w).documents.length, 2);
});

// ---- conflict and reload ------------------------------------------------------------
test("app: RF4 - data.js changed by someone else: save refused, conflict state, nothing overwritten", async () => {
  const w = world();
  const t = await openTab(w);
  await t.app.enterEdit();
  const other = readDb(w); other.settings.projectName = "Other editor";
  ffs.touchExternal(w.root, "data/data.js", w.base.serialize.toDataJs(other));
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-1" }));
  assert.equal(await t.app.save(), false);
  assert.equal(t.app.state.conflict.code, "CONFLICT");
  assert.equal(t.app.state.status.kind, "conflict");
  assert.equal(readDb(w).settings.projectName, "Other editor");
  assert.equal(readDb(w).documents.length, 0);
  // No autosave is scheduled while in conflict.
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-2" }));
  assert.equal(t.timers.list.length, 0);

  // Download my version, then Reload (confirm first, because there are unsaved changes).
  await t.app.downloadMine();
  assert.equal(t.downloads.length, 1);
  assert.equal(t.downloads[0].n, "data.js");
  assert.equal(w.base.serialize.fromDataJs(t.downloads[0].t).documents.length, 2);
  t.ui.confirmAnswer = false;
  assert.equal(await t.app.reload(), false);
  assert.equal(t.app.state.dirty, true, "declined: keeps the unsaved changes");
  t.ui.confirmAnswer = true;
  assert.equal(await t.app.reload(), true);
  assert.equal(t.app.state.conflict, null);
  assert.equal(t.app.state.dirty, false);
  assert.equal(t.app.state.db.settings.projectName, "Other editor");
  assert.equal(t.app.state.mode, "edit");
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-3" }));
  assert.equal(await t.app.save(), true, "saves again after reload");
});

test("app: after LOCK_LOST, Reload re-checks the lock and drops to read mode when it is held", async () => {
  const w = world();
  const a = await openTab(w);
  await a.app.enterEdit();
  w.clock.t += 13 * HOUR;
  const b = await openTab(w);
  b.ui.names = ["Kim"]; b.ui.lockChoice = "takeover";
  await b.app.enterEdit();
  a.app.commit((db) => { db.settings.projectName = "A"; });
  await a.app.save();
  assert.equal(await a.app.reload(), true);
  assert.equal(a.app.state.mode, "read");
  assert.equal(a.app.state.conflict, null);
});

test("app: a reload that fails (bad file) keeps the current data and says why", async () => {
  const w = world();
  const t = await openTab(w);
  ffs.writeText(w.root, "data/data.js", "not a data file");
  t.E.__inject = () => {}; // the script defines nothing
  assert.equal(await t.app.reload(), false);
  assert.equal(t.app.state.db.settings.projectName, "App test");
  assert.equal(t.ui.errors.length + t.ui.toasts.filter((x) => x.kind === "error").length > 0, true);
});

test("app: INVALID on save lists the problems", async () => {
  const w = world();
  const t = await openTab(w);
  await t.app.enterEdit();
  t.app.commit((db) => { db.settings.reviewers.A.enabled = false; db.settings.reviewers.B.enabled = false; });
  assert.equal(await t.app.save(), false);
  assert.equal(t.app.state.status.kind, "error");
  assert.ok(t.ui.errors.some((e) => e.lines.some((l) => /reviewer/i.test(l))));
});

// ---- done editing --------------------------------------------------------------------
test("app: doneEditing saves pending changes, then releases the lock", async () => {
  const w = world();
  const t = await openTab(w);
  await t.app.enterEdit();
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-1" }));
  assert.equal(await t.app.doneEditing(), true);
  assert.equal(t.timers.list.length, 0, "the autosave timer is cancelled");
  assert.equal(readDb(w).documents.length, 1);
  assert.equal(ffs.exists(w.root, "data/edit.lock"), false);
  assert.equal(t.app.state.mode, "read");
});

test("app: doneEditing keeps the lock and edit mode when the save fails", async () => {
  const w = world();
  const t = await openTab(w);
  await t.app.enterEdit();
  ffs.touchExternal(w.root, "data/data.js", ffs.readText(w.root, "data/data.js"));
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-1" }));
  assert.equal(await t.app.doneEditing(), false);
  assert.equal(t.app.state.mode, "edit");
  assert.equal(ffs.exists(w.root, "data/edit.lock"), true);
});

// ---- download mode ------------------------------------------------------------------
test("app: download mode never autosaves; Save downloads data.js", async () => {
  const w = world();
  const t = await openTab(w, { download: true });
  assert.equal(await t.app.enterEdit(), "edit");
  t.app.commit((db) => t.E.model.add(db, "documents", { docNo: "D-1" }));
  assert.equal(t.timers.list.length, 0);
  assert.equal(t.app.state.dirty, true);
  assert.equal(await t.app.save(), true);
  assert.equal(t.downloads.length, 1);
  assert.equal(t.downloads[0].n, "data.js");
  assert.equal(t.app.state.dirty, false);
  assert.ok(t.ui.toasts.some((x) => /download/i.test(x.msg)), "tells the user saves are downloads");
});

// ---- view helpers ---------------------------------------------------------------------
test("app: status text for the header", async () => {
  const w = world();
  const t = await openTab(w);
  const S = t.app.statusText;
  assert.equal(S({ kind: "clean" }), "");
  assert.equal(S({ kind: "dirty" }), "Unsaved changes");
  assert.equal(S({ kind: "saving" }), "Saving…");
  assert.equal(S({ kind: "conflict" }), "Conflict – reload");
  assert.match(S({ kind: "saved", at: new Date(2026, 11, 6, 14, 2, 0).toISOString() }), /^Saved 14:02$/);
});
