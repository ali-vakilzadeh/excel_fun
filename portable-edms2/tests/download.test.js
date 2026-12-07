const { test } = require("node:test");
const assert = require("node:assert");
const { loadWithContext, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "storage/serialize.js", "storage/file-folder.js", "storage/download.js"];
const NOW = () => new Date(2026, 11, 6, 14, 2, 3);

function world() {
  const { EDMS: E, ctx } = loadWithContext(FILES);
  return { E, ctx, db: E.model.createEmptyDb("Download test") };
}

test("DownloadAdapter: save hands toDataJs(db) to the download as data.js, no backup", async () => {
  const { E, db } = world();
  const got = [];
  const a = new E.storage.DownloadAdapter({ now: NOW, download: (name, text) => got.push([name, text]) });
  assert.equal(a.kind, "download");
  assert.equal(a.canWrite, true);
  await a.connect();
  assert.deepStrictEqual(plain(await a.acquireLock({ user: "Ali" })), { ok: true });
  const r = plain(await a.save(db));
  assert.deepStrictEqual(r, { savedAt: NOW().toISOString(), backup: null });
  assert.deepStrictEqual(got, [["data.js", E.serialize.toDataJs(db)]]);
  await a.releaseLock();
});

test("DownloadAdapter: refuses an invalid database with INVALID and downloads nothing", async () => {
  const { E, db } = world();
  const got = [];
  const a = new E.storage.DownloadAdapter({ now: NOW, download: (name, text) => got.push(name) });
  db.settings.reviewers.A.enabled = false;
  db.settings.reviewers.B.enabled = false;
  await assert.rejects(a.save(db), (e) => e.code === "INVALID");
  assert.equal(got.length, 0);
});

test("DownloadAdapter: load is the reader script load", async () => {
  const { E, ctx, db } = world();
  const urls = [];
  const a = new E.storage.DownloadAdapter({ now: NOW, injectScript: async (u) => { urls.push(u); ctx.EDMS_DATA = plain(db); } });
  const r = await a.load();
  assert.deepStrictEqual(plain(r.info), { source: "script", lastModified: null });
  assert.equal(r.db.settings.projectName, "Download test");
  assert.deepStrictEqual(urls, ["data/data.js?t=" + NOW().getTime()]);
});

test("select: folder adapter when the picker exists, download when it does not or the mode says so", () => {
  const { E } = world();
  const S = E.storage;
  assert.equal(S.select({ hasPicker: true, idb: null }).kind, "folder");
  assert.equal(S.select({ hasPicker: true, mode: "fs-access-primary", idb: null }).kind, "folder");
  assert.equal(S.select({ hasPicker: false }).kind, "download");
  assert.equal(S.select({ hasPicker: true, mode: "download-fallback-primary" }).kind, "download");
  // In Node there is no showDirectoryPicker, so the default is the download adapter.
  assert.equal(S.select({}).kind, "download");
  // EDMS.config.storageMode is the runtime knob when no mode is passed.
  E.config = { storageMode: "download-fallback-primary" };
  assert.equal(S.select({ hasPicker: true }).kind, "download");
  assert.throws(() => S.select({ hasPicker: true, mode: "nonsense" }), (e) => e.code === "BAD_MODE");
});
