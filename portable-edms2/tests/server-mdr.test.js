"use strict";
// importMdr over POST /api/edms/op (advanced importer MI2): refusals before the snapshot, a
// before-import snapshot, one transaction, one summary activity row and no status rows, and the
// vendor's read of the migrated records. The 2,000-row run must finish in under 10 s.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { describe, before, after } = require("node:test");
const { startServer, serverTest, hasExe } = require("./helpers/server");
const { load } = require("./helpers/load");

const E = load(["core/ns.js", "core/model.js", "core/numbering.js", "core/status.js", "io/csv.js", "io/mdr-values.js", "io/mdr-import.js"]);

function fixtureRows() {
  const d = E.csv.decode(fs.readFileSync(path.join(__dirname, "fixtures", "mdr-messy.csv")));
  return JSON.parse(JSON.stringify(E.csv.parse(typeof d === "string" ? d : d.text)));
}

// The fixture's data rows repeated with new doc numbers until there are n of them.
function bigRows(n) {
  const rows = fixtureRows();
  const H = rows[0], body = rows.slice(1).filter((r) => r.some((c) => String(c).trim() !== ""));
  const no = H.indexOf("Document No.");
  const out = [H];
  for (let k = 0; out.length <= n; k++) {
    body.forEach((r) => { if (out.length <= n) { const c = r.slice(); c[no] = String(c[no]) + "-X" + k; out.push(c); } });
  }
  return out;
}

async function su(s) { return s.superuserToken(); }
async function rows(s, coll, filter) {
  const q = "/api/collections/" + coll + "/records?perPage=500&sort=-@rowid" + (filter ? "&filter=" + encodeURIComponent(filter) : "");
  const r = await s.api("GET", q, undefined, await su(s));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items;
}
async function snapshotNames(s, token) {
  const r = await s.api("GET", "/api/edms/snapshots", undefined, token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.map((x) => x.name).filter((n) => /^before-import-/.test(n));
}
// The server's db as the DCC reads it, and a profile for rows with vendor 1 as the originator.
async function argsFor(s, token, data) {
  const r = await s.api("GET", "/api/edms/db", undefined, token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const profile = JSON.parse(JSON.stringify(E.mdrImport.suggest(r.body.db, data)));
  profile.defaults.originatorId = "p_V1";
  return { rows: data, profile };
}

describe("server importMdr", () => {
  let s, dcc, v1, admin, op;
  before(async () => {
    if (!hasExe()) return;
    s = await startServer();
    dcc = await s.login("dcc1", "0000");
    v1 = await s.login("vendor1", "0000");
    admin = await s.login("admin1", "0000");
    op = (token, name, args) => s.api("POST", "/api/edms/op", { name, args }, token);
  });
  after(async () => { if (s) await s.stop(); });

  serverTest("DCC migrates the MDR: a before-import snapshot, one summary row, no status rows; a second run is refused", async () => {
    const args = await argsFor(s, dcc, fixtureRows());
    const v0 = (await s.api("GET", "/api/edms/version", undefined, v1)).body.version;
    const r = await op(dcc, "importMdr", args);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.result.counts.documents > 0);
    assert.notEqual((await s.api("GET", "/api/edms/version", undefined, v1)).body.version, v0, "other sessions see a new version and reload");
    assert.match(r.body.result.snapshot, /^before-import-[0-9]{8}-[0-9]{6}(-[0-9]+)?[.]json$/);
    assert.deepStrictEqual(await snapshotNames(s, admin), [r.body.result.snapshot]);

    const migration = (await rows(s, "activity")).filter((a) => /^MDR migration:/.test(a.summary));
    assert.equal(migration.length, 1);
    assert.match(migration[0].summary, new RegExp("^MDR migration: " + r.body.result.counts.documents + " documents, " +
      r.body.result.counts.revisions + " revisions, [0-9]+ transmittals, [0-9]+ returns [(]snapshot " + r.body.result.snapshot.replace(/[.]/g, "[.]") + "[)]$"));
    assert.equal(migration[0].username, "dcc1");
    assert.equal((await rows(s, "activity", "action='status'")).length, 0, "no status rows");
    assert.equal((await rows(s, "activity", "action='create'")).length, 0, "no per-record rows");
    assert.equal((await rows(s, "activity", "action='op'")).length, 1, "the summary is the op's one row");
    // lastState is still written for every migrated document
    const docs = await rows(s, "documents");
    assert.equal(docs.length, r.body.result.counts.documents);
    docs.forEach((d) => assert.ok(d.lastState, d.data.docNo + " has a lastState"));

    const again = await op(dcc, "importMdr", args);
    assert.equal(again.status, 409, JSON.stringify(again.body));
    assert.equal(again.body.code, "MDL_DONE");
    assert.equal((await snapshotNames(s, admin)).length, 1, "no snapshot for a refused run");
  });

  serverTest("vendor1 reads the migrated sheets on its documents and the revision notes", async () => {
    const r = await s.api("GET", "/api/edms/db", undefined, v1);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const db = r.body.db;
    assert.ok(db.documents.length > 0);
    assert.ok(db.commentSheets.length > 0, "migrated sheets are released to the vendor");
    const mine = new Set(db.documents.map((d) => d.id));
    db.commentSheets.forEach((c) => assert.ok(mine.has(c.docId)));
    assert.ok(db.revisions.some((v) => /MDR row [0-9]+/.test(v.note || "")), "revision notes are read");
  });

  serverTest("a fatal profile is refused with its reasons and no snapshot; after an MDL import the documents are updated", async () => {
    const t = await startServer();
    try {
      const d = await t.login("dcc1", "0000");
      const a = await t.login("admin1", "0000");
      const args = await argsFor(t, d, fixtureRows());
      args.profile.defaults.originatorId = null;
      const r = await t.api("POST", "/api/edms/op", { name: "importMdr", args }, d);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.code, "IMPORT_FATAL");
      assert.deepStrictEqual(r.body.fatal, ["Choose a default originator"]);
      assert.deepStrictEqual(await snapshotNames(t, a), []);
      // after a plain MDL import the migration updates those documents in place
      const mdl = await t.api("POST", "/api/edms/op", { name: "importMdl", args: {
        rows: [["Doc No", "Title", "Originator", "Final Status"], ["AC-GEN-DW-0001", "From the MDL", "V1", "AFC"]],
        mapping: { "Doc No": "docNo", "Title": "title", "Originator": "originator", "Final Status": "targetFinal" } } }, d);
      assert.equal(mdl.status, 200, JSON.stringify(mdl.body));
      const before = (await rows(t, "documents")).find((x) => x.data.docNo === "AC-GEN-DW-0001");
      const ok = await t.api("POST", "/api/edms/op", { name: "importMdr", args: await argsFor(t, d, fixtureRows()) }, d);
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(ok.body.result.counts.updates, 1);
      const same = (await rows(t, "documents")).filter((x) => x.data.docNo === "AC-GEN-DW-0001");
      assert.equal(same.length, 1, "updated, not duplicated");
      assert.equal(same[0].id, before.id);
      assert.ok(same[0].lastState);
    } finally { await t.stop(); }
  });

  serverTest("a project with a revision is refused with NOT_EMPTY and no snapshot", async () => {
    const t = await startServer();
    try {
      const d = await t.login("dcc1", "0000");
      const a = await t.login("admin1", "0000");
      const post = (name, args) => t.api("POST", "/api/edms/op", { name, args }, d);
      const doc = await post("addDocument", { docNo: "Z-001", title: "One", originatorId: "p_V1", targetFinal: "AFC" });
      assert.equal(doc.status, 200, JSON.stringify(doc.body));
      const rec = await post("v1.receiveFromOriginator", { date: "2026-03-01", fromId: "p_V1", items: [{ docId: doc.body.result.id, rev: "A", purpose: "IFR" }] });
      assert.equal(rec.status, 200, JSON.stringify(rec.body));
      const r = await post("importMdr", await argsFor(t, d, fixtureRows()));
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(r.body.code, "NOT_EMPTY");
      assert.deepStrictEqual(await snapshotNames(t, a), []);
    } finally { await t.stop(); }
  });

  // Wall time of the request. The spec's 10 s budget is checked with EDMS_PERF_STRICT=1 on a quiet
  // machine; the full suite runs many servers and Chromes at once, so it allows 30 s.
  serverTest("2,000 MDR rows migrate in under 10 s (30 s in the loaded suite)", async () => {
    const t = await startServer();
    try {
      const d = await t.login("dcc1", "0000");
      const args = await argsFor(t, d, bigRows(2000));
      const t0 = Date.now();
      const r = await t.api("POST", "/api/edms/op", { name: "importMdr", args }, d);
      const ms = Date.now() - t0;
      assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 2000));
      console.log("MDR 2,000 rows: " + ms + " ms, counts " + JSON.stringify(r.body.result.counts));
      assert.ok(r.body.result.counts.documents > 1000);
      const budget = process.env.EDMS_PERF_STRICT ? 10000 : 30000;
      assert.ok(ms < budget, "took " + ms + " ms (budget " + budget + " ms)");
    } finally { await t.stop(); }
  });
});
