const { test } = require("node:test");
const assert = require("node:assert");
const { loadWithContext, plain } = require("./helpers/load");
const ffs = require("./helpers/fake-fs");

const FILES = ["core/ns.js", "core/model.js", "storage/serialize.js", "storage/file-folder.js"];

// Local-time clock the tests can move.
function clock(y, mo, d, h, mi, s) {
  const c = { t: new Date(y, mo - 1, d, h || 0, mi || 0, s || 0) };
  c.now = () => new Date(c.t.getTime());
  c.add = (ms) => { c.t = new Date(c.t.getTime() + ms); };
  c.set = (y2, mo2, d2, h2, mi2, s2) => { c.t = new Date(y2, mo2 - 1, d2, h2 || 0, mi2 || 0, s2 || 0); };
  return c;
}
const HOUR = 3600 * 1000;

function world() {
  const { EDMS: E, ctx } = loadWithContext(FILES);
  const db = E.model.createEmptyDb("Storage test");
  const root = ffs.makeRoot({ "data/data.js": E.serialize.toDataJs(db), "data/backups/.keep": "" });
  const c = clock(2026, 12, 6, 14, 2, 3);
  const adapter = (sessionId, extra) => new E.storage.FileFolderAdapter(
    Object.assign({ dirHandle: root, now: c.now, sessionId: sessionId || "s1", idb: null }, extra || {}));
  return { E, ctx, db, root, c, adapter };
}
async function rejectsCode(p, code) {
  let err = null;
  try { await p; } catch (e) { err = e; }
  assert.ok(err, "expected a rejection with code " + code);
  assert.equal(err.code, code, "got " + (err && (err.code || err.message)));
  return err;
}
const backups = (root) => ffs.list(root, "data/backups").filter((n) => n !== ".keep");

// ---- serialize -------------------------------------------------------------
test("serialize: fromDataJs(toDataJs(db)) round-trips", () => {
  const { E, db } = world();
  db.settings.projectName = "Ünïcode – پروژه ; \"quotes\"";
  const text = E.serialize.toDataJs(db);
  assert.ok(text.startsWith("window.EDMS_DATA = {"));
  assert.ok(text.endsWith(";\n"));
  assert.deepStrictEqual(plain(E.serialize.fromDataJs(text)), plain(db));
});

test("serialize: accepts CRLF, no trailing newline and a BOM", () => {
  const { E, db } = world();
  const text = E.serialize.toDataJs(db);
  const want = plain(db);
  assert.deepStrictEqual(plain(E.serialize.fromDataJs(text.replace(/\n/g, "\r\n"))), want);
  assert.deepStrictEqual(plain(E.serialize.fromDataJs(text.replace(/\n$/, ""))), want);
  assert.deepStrictEqual(plain(E.serialize.fromDataJs(String.fromCharCode(0xFEFF) + text)), want);
});

test("serialize: anything that is not window.EDMS_DATA = {json}; throws BAD_FILE", () => {
  const { E } = world();
  for (const bad of ["alert(1)", "", "window.EDMS_DATA = {bad json};", "window.EDMS_DATA = [1,2];",
    "window.EDMS_DATA = null;", "window.EDMS_DATA = {}; alert(1);", "window.EDMS_DATA = {}"]) {
    assert.throws(() => E.serialize.fromDataJs(bad), (e) => e.code === "BAD_FILE", JSON.stringify(bad));
  }
  assert.throws(() => E.serialize.fromDataJs(null), (e) => e.code === "BAD_FILE");
});

test("data/data.js in the repo is exactly toDataJs(createEmptyDb('New project'))", () => {
  const fs = require("node:fs"), path = require("node:path");
  const { E } = world();
  const onDisk = fs.readFileSync(path.join(__dirname, "..", "data", "data.js"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(onDisk, E.serialize.toDataJs(E.model.createEmptyDb("New project")));
});

// ---- reader load -----------------------------------------------------------
test("reader load: injects data/data.js with a cache-busting query, reads EDMS_DATA, migrates", async () => {
  const { E, ctx, db, c } = world();
  const urls = [];
  const a = new E.storage.FileFolderAdapter({
    now: c.now, idb: null,
    injectScript: async (url) => { urls.push(url); ctx.EDMS_DATA = JSON.parse(JSON.stringify(db)); delete ctx.EDMS_DATA.settings.numbering; }
  });
  assert.equal(a.canWrite, false);
  const r = await a.load();
  assert.deepStrictEqual(urls, ["data/data.js?t=" + c.now().getTime()]);
  assert.deepStrictEqual(plain(r.info), { source: "script", lastModified: null });
  assert.equal(r.db.settings.projectName, "Storage test");
  assert.ok(r.db.settings.numbering.trIn, "migrate filled the missing numbering defaults");
  assert.equal(ctx.EDMS_DATA, undefined, "the global is cleared after reading");
});

test("reader load: a script that did not set EDMS_DATA rejects LOAD_FAILED (no stale data)", async () => {
  const { E, ctx, db, c } = world();
  ctx.EDMS_DATA = plain(db); // left over from an earlier load
  const a = new E.storage.FileFolderAdapter({ now: c.now, idb: null, injectScript: async () => {} });
  await rejectsCode(a.load(), "LOAD_FAILED");
});

test("reader load: dataUrl option is used and a newer schema rejects SCHEMA_TOO_NEW", async () => {
  const { E, ctx, db, c } = world();
  const urls = [];
  const a = new E.storage.FileFolderAdapter({
    now: c.now, idb: null, dataUrl: "tests/fixtures/sample-data.js",
    injectScript: async (url) => { urls.push(url); ctx.EDMS_DATA = Object.assign(plain(db), { schemaVersion: 99 }); }
  });
  await rejectsCode(a.load(), "SCHEMA_TOO_NEW");
  assert.ok(urls[0].startsWith("tests/fixtures/sample-data.js?t="));
});

// ---- editor connect / load ---------------------------------------------------
test("connect: a folder without data/data.js throws WRONG_FOLDER; the right one is remembered", async () => {
  const { E, root, c } = world();
  const saved = [];
  const idb = { getHandle: async () => null, setHandle: async (h) => { saved.push(h); } };
  const wrong = ffs.makeRoot({ "readme.txt": "x" });
  const a = new E.storage.FileFolderAdapter({ now: c.now, idb, pickDirectory: async () => wrong });
  await rejectsCode(a.connect(), "WRONG_FOLDER");
  assert.equal(a.canWrite, false);
  assert.equal(saved.length, 0);

  const b = new E.storage.FileFolderAdapter({ now: c.now, idb, pickDirectory: async () => root });
  await b.connect();
  assert.equal(b.canWrite, true);
  assert.deepStrictEqual(saved, [root]);
});

test("connect: reuses the remembered handle when permission is granted, else asks the picker", async () => {
  const { E, root, c } = world();
  let picks = 0;
  const idb = { getHandle: async () => root, setHandle: async () => {} };
  const a = new E.storage.FileFolderAdapter({ now: c.now, idb, pickDirectory: async () => { picks++; return root; } });
  await a.connect();
  assert.equal(picks, 0);
  root.permission = "denied";
  const b = new E.storage.FileFolderAdapter({ now: c.now, idb, pickDirectory: async () => { picks++; return root; } });
  await b.connect();
  assert.equal(picks, 1);
});

test("connect: picking the data folder itself says so and names the folder above", async () => {
  const { E, root, c } = world();
  const dataDir = await root.getDirectoryHandle("data");
  const idb = { getHandle: async () => null, setHandle: async () => {} };
  const a = new E.storage.FileFolderAdapter({ now: c.now, idb, pickDirectory: async () => dataDir });
  const err = await rejectsCode(a.connect(), "WRONG_FOLDER");
  assert.equal(err.reason, "PICKED_DATA_FOLDER");
  assert.match(err.message, /folder above/);
  assert.equal(a.canWrite, false);
});

test("connect: a wrong folder's message names the folder that was picked", async () => {
  const { E, c } = world();
  const wrong = new (ffs.FakeDir)("Downloads");
  const a = new E.storage.FileFolderAdapter({ now: c.now, idb: null, pickDirectory: async () => wrong });
  const err = await rejectsCode(a.connect(), "WRONG_FOLDER");
  assert.equal(err.reason, "NO_DATA_FILE");
  assert.match(err.message, /Downloads/);
});

test("connect: a remembered folder that no longer holds data/data.js is forgotten and the picker is shown", async () => {
  const { E, root, c } = world();
  const gone = ffs.makeRoot({ "readme.txt": "x" }); // e.g. the copy was moved, or another copy was opened
  let stored = gone, picks = 0;
  const idb = {
    getHandle: async () => stored,
    setHandle: async (h) => { stored = h; },
    clearHandle: async () => { stored = null; }
  };
  const a = new E.storage.FileFolderAdapter({ now: c.now, idb, pickDirectory: async () => { picks++; return root; } });
  await a.connect();
  assert.equal(picks, 1);
  assert.equal(a.canWrite, true);
  assert.equal(stored, root);
});

test("connect: when the picker refuses after a bad remembered folder, that folder is still forgotten", async () => {
  const { E, root, c } = world();
  const gone = ffs.makeRoot({ "readme.txt": "x" });
  let stored = gone;
  const idb = { getHandle: async () => stored, setHandle: async (h) => { stored = h; }, clearHandle: async () => { stored = null; } };
  const sec = new Error("Must be handling a user gesture"); sec.name = "SecurityError";
  const a = new E.storage.FileFolderAdapter({ now: c.now, idb, pickDirectory: async () => { throw sec; } });
  let err = null;
  try { await a.connect(); } catch (e) { err = e; }
  assert.equal(err && err.name, "SecurityError");
  assert.equal(stored, null);
  // the next press of Edit goes straight to the picker
  const b = new E.storage.FileFolderAdapter({ now: c.now, idb, pickDirectory: async () => root });
  await b.connect();
  assert.equal(stored, root);
});

test("editor load: reads data/data.js through the handle and records lastModified", async () => {
  const { db, adapter } = world();
  const a = adapter();
  assert.equal(a.canWrite, true);
  const r = await a.load();
  assert.deepStrictEqual(plain(r.db), plain(db));
  assert.equal(r.info.source, "folder");
  assert.equal(typeof r.info.lastModified, "number");
});

// ---- lock ----------------------------------------------------------------------
test("lock: a second session is refused, stale after 12 h, force takes over", async () => {
  const { root, c, adapter } = world();
  const a1 = adapter("s1"), a2 = adapter("s2");
  assert.deepStrictEqual(plain(await a1.acquireLock({ user: "Ali" })), { ok: true });
  const lock = JSON.parse(ffs.readText(root, "data/edit.lock"));
  assert.equal(lock.user, "Ali");
  assert.equal(lock.sessionId, "s1");
  assert.equal(lock.since, c.now().toISOString());

  const r = plain(await a2.acquireLock({ user: "Bob" }));
  assert.equal(r.ok, false);
  assert.equal(r.stale, false);
  assert.equal(r.holder.user, "Ali");
  assert.equal(r.holder.sessionId, "s1");
  assert.equal(r.holder.since, lock.since);

  c.add(13 * HOUR);
  const r2 = plain(await a2.acquireLock({ user: "Bob" }));
  assert.equal(r2.ok, false);
  assert.equal(r2.stale, true);

  assert.deepStrictEqual(plain(await a2.acquireLock({ user: "Bob", force: true })), { ok: true });
  assert.equal(JSON.parse(ffs.readText(root, "data/edit.lock")).sessionId, "s2");
});

test("lock: the same session re-acquires; an unreadable lock counts as stale", async () => {
  const { root, adapter } = world();
  const a1 = adapter("s1");
  await a1.acquireLock({ user: "Ali" });
  assert.deepStrictEqual(plain(await a1.acquireLock({ user: "Ali" })), { ok: true });
  ffs.writeText(root, "data/edit.lock", "{not json");
  const r = plain(await adapter("s2").acquireLock({ user: "Bob" }));
  assert.equal(r.ok, false);
  assert.equal(r.stale, true);
  assert.equal(r.holder.user, null);
});

test("releaseLock: removes our own lock, leaves another session's lock, no lock is a no-op", async () => {
  const { root, adapter } = world();
  const a1 = adapter("s1"), a2 = adapter("s2");
  await a1.releaseLock(); // nothing there
  await a1.acquireLock({ user: "Ali" });
  await a2.releaseLock();
  assert.ok(ffs.exists(root, "data/edit.lock"), "another session's lock stays");
  await a1.releaseLock();
  assert.ok(!ffs.exists(root, "data/edit.lock"));
});

// ---- save ------------------------------------------------------------------------
test("save before load rejects NOT_LOADED", async () => {
  const { db, adapter } = world();
  await rejectsCode(adapter().save(db), "NOT_LOADED");
});

test("save writes data.js and makes exactly one backup on the first save; none on the second save today", async () => {
  const { E, root, c, adapter } = world();
  const before = ffs.readText(root, "data/data.js");
  const a = adapter();
  const { db } = await a.load();
  db.settings.projectName = "Changed once";
  const r1 = await a.save(db);
  assert.equal(r1.backup, "data/backups/data-20261206-140203.js");
  assert.equal(r1.savedAt, c.now().toISOString());
  assert.equal(ffs.readText(root, "data/data.js"), E.serialize.toDataJs(db));
  assert.deepStrictEqual(backups(root), ["data-20261206-140203.js"]);
  assert.equal(ffs.readText(root, "data/backups/data-20261206-140203.js"), before, "the backup holds the old file");

  c.add(HOUR);
  db.settings.projectName = "Changed twice";
  const r2 = await a.save(db);
  assert.equal(r2.backup, null);
  assert.deepStrictEqual(backups(root), ["data-20261206-140203.js"]);
  assert.equal(ffs.readText(root, "data/data.js"), E.serialize.toDataJs(db));
});

test("save: a new session the same day makes its own first backup; a long session backs up again next day", async () => {
  const { root, c, adapter } = world();
  const a = adapter("s1");
  const { db } = await a.load();
  await a.save(db);
  c.set(2026, 12, 6, 16, 0, 0);
  const b = adapter("s2");
  const loaded = await b.load();
  assert.equal((await b.save(loaded.db)).backup, "data/backups/data-20261206-160000.js");
  c.set(2026, 12, 7, 8, 30, 0);
  assert.equal((await b.save(loaded.db)).backup, "data/backups/data-20261207-083000.js");
  assert.deepStrictEqual(backups(root), ["data-20261206-140203.js", "data-20261206-160000.js", "data-20261207-083000.js"]);
});

test("RF4: data.js changed since load -> save rejects CONFLICT, nothing written, no backup", async () => {
  const { root, adapter } = world();
  const a = adapter();
  const { db } = await a.load();
  ffs.touchExternal(root, "data/data.js");
  const external = ffs.readText(root, "data/data.js");
  db.settings.projectName = "Mine";
  await rejectsCode(a.save(db), "CONFLICT");
  assert.equal(ffs.readText(root, "data/data.js"), external);
  assert.deepStrictEqual(backups(root), []);
});

test("RF4: data.js deleted since load -> CONFLICT", async () => {
  const { root, adapter } = world();
  const a = adapter();
  const { db } = await a.load();
  ffs.remove(root, "data/data.js");
  await rejectsCode(a.save(db), "CONFLICT");
  assert.ok(!ffs.exists(root, "data/data.js"));
});

test("save: lock taken over by another session -> LOCK_LOST, nothing written", async () => {
  const { root, c, adapter } = world();
  const a1 = adapter("s1"), a2 = adapter("s2");
  await a1.acquireLock({ user: "Ali" });
  const { db } = await a1.load();
  c.add(13 * HOUR);
  await a2.acquireLock({ user: "Bob", force: true });
  const before = ffs.readText(root, "data/data.js");
  await rejectsCode(a1.save(db), "LOCK_LOST");
  assert.equal(ffs.readText(root, "data/data.js"), before);
});

test("save: an invalid database is refused with INVALID and the errors, nothing written", async () => {
  const { root, adapter } = world();
  const a = adapter();
  const { db } = await a.load();
  const before = ffs.readText(root, "data/data.js");
  db.settings.reviewers.A.enabled = false;
  db.settings.reviewers.B.enabled = false;
  const e = await rejectsCode(a.save(db), "INVALID");
  assert.ok(Array.isArray(e.errors) && e.errors.length > 0);
  assert.equal(ffs.readText(root, "data/data.js"), before);
});

test("backups: keep the newest 30 dated backups; other files in the folder are left alone", async () => {
  const { root, adapter } = world();
  const seeded = [];
  for (let i = 0; i < 31; i++) {
    const d = new Date(2026, 9, 1 + i); // 2026-10-01 .. 2026-10-31
    const name = "data-2026" + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0") + "-090000.js";
    seeded.push(name);
    ffs.writeText(root, "data/backups/" + name, "old " + i);
  }
  ffs.writeText(root, "data/backups/notes.txt", "keep me");
  const a = adapter();
  const { db } = await a.load();
  const r = await a.save(db);
  assert.equal(r.backup, "data/backups/data-20261206-140203.js");
  const left = backups(root).filter((n) => /^data-\d{8}-\d{6}\.js$/.test(n));
  assert.equal(left.length, 30);
  assert.deepStrictEqual(left, seeded.slice(2).concat(["data-20261206-140203.js"]));
  assert.ok(ffs.exists(root, "data/backups/.keep"));
  assert.ok(ffs.exists(root, "data/backups/notes.txt"));
});

test("save creates data/backups when it is missing", async () => {
  const { E, db, c } = world();
  const root = ffs.makeRoot({ "data/data.js": E.serialize.toDataJs(db) });
  const a = new E.storage.FileFolderAdapter({ dirHandle: root, now: c.now, sessionId: "s1", idb: null });
  const loaded = await a.load();
  const r = await a.save(loaded.db);
  assert.equal(r.backup, "data/backups/data-20261206-140203.js");
});

test("listBackups: dated backup names, oldest first; none when the folder is missing", async () => {
  const { E, db, root, c, adapter } = world();
  ffs.writeText(root, "data/backups/data-20261101-090000.js", "x");
  ffs.writeText(root, "data/backups/notes.txt", "x");
  ffs.writeText(root, "data/backups/data-20261001-090000.js", "x");
  const a = adapter();
  await a.load();
  assert.deepStrictEqual(plain(await a.listBackups()), ["data-20261001-090000.js", "data-20261101-090000.js"]);
  const bare = new E.storage.FileFolderAdapter({ dirHandle: ffs.makeRoot({ "data/data.js": E.serialize.toDataJs(db) }), now: c.now, sessionId: "s2", idb: null });
  assert.deepStrictEqual(plain(await bare.listBackups()), []);
});
