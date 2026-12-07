"use strict";
// POST /api/edms/op over HTTP: one transaction per op, persisted from the journal, activity and
// status rows, refusals write nothing, concurrent ops serialise (RF2). Perf runs with EDMS_PERF=1.
const assert = require("node:assert");
const { describe, before, after } = require("node:test");
const { startServer, serverTest, hasExe } = require("./helpers/server");

const MDL_HEAD = ["Doc No", "Title", "Originator", "Final Status"];
const MAPPING = { "Doc No": "docNo", "Title": "title", "Originator": "originator", "Final Status": "targetFinal" };

async function su(s) { return s.superuserToken(); }

async function rows(s, coll, filter, sort) {
  const q = "/api/collections/" + coll + "/records?perPage=500&sort=" + encodeURIComponent(sort || "-at,-@rowid") +
    (filter ? "&filter=" + encodeURIComponent(filter) : "");
  const r = await s.api("GET", q, undefined, await su(s));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items;
}

async function docRow(s, docNo) {
  const list = await rows(s, "documents", "", "id");
  return list.find((r) => r.data && r.data.docNo === docNo);
}

async function version(s, token) {
  const r = await s.api("GET", "/api/edms/version", undefined, token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.version;
}

describe("server ops route", () => {
  let s, dcc, v1, op;
  before(async () => {
    if (!hasExe()) return;
    s = await startServer();
    dcc = await s.login("dcc1", "0000");
    v1 = await s.login("vendor1", "0000");
    op = (token, name, args) => s.api("POST", "/api/edms/op", { name, args }, token);
  });
  after(async () => { if (s) await s.stop(); });

  // Imports a small MDL once; returns {docNo: documents row}.
  let imported = null;
  async function importOnce() {
    if (imported) return imported;
    const r = await op(dcc, "importMdl", {
      rows: [MDL_HEAD, ["C-001", "One", "V1", "AFC"], ["C-002", "Two", "V1", "AFC"], ["C-003", "Three", "V1", "AFC"],
        ["C-004", "Four", "V1", "AFC"], ["C-005", "Five", "V1", "AFC"], ["C-006", "Six", "V1", "AFC"]],
      mapping: MAPPING
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    imported = {};
    for (const no of ["C-001", "C-002", "C-003", "C-004", "C-005", "C-006"]) imported[no] = await docRow(s, no);
    return imported;
  }
  async function receive(docRec, rev) {
    const r = await op(dcc, "v1.receiveFromOriginator", { date: "2026-03-01", fromId: "p_V1", items: [{ docId: docRec.key, rev: rev || "A", purpose: "IFR" }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.result.revisions[0];
  }

  serverTest("dcc1 adds a document: 200 {result, version:1}, a documents row, one op and one create activity row", async () => {
    assert.equal(await version(s, dcc), 0);
    const r = await op(dcc, "addDocument", { docNo: "D-001", title: "First", originatorId: "p_V1", targetFinal: "AFC" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.version, 1);
    assert.equal(r.body.result.docNo, "D-001");
    const row = await docRow(s, "D-001");
    assert.ok(row, "documents row exists");
    assert.equal(row.key, r.body.result.id);
    assert.equal(row.data.id, r.body.result.id);
    assert.equal(row.lastState, "Awaiting originator");
    const ops = await rows(s, "activity", "action='op'");
    assert.equal(ops.length, 1);
    assert.equal(ops[0].username, "dcc1");
    assert.equal(ops[0].role, "dcc");
    assert.match(ops[0].summary, /addDocument/);
    const creates = await rows(s, "activity", "action='create'");
    assert.equal(creates.length, 1);
    assert.equal(creates[0].coll, "documents");
    assert.equal(creates[0].key, r.body.result.id);
    assert.equal(creates[0].docNo, "D-001");
    assert.equal((await rows(s, "activity", "action='status'")).length, 0, "a new document is not a status change");
    assert.equal(await version(s, dcc), 1);
  });

  serverTest("vendor1 may not forward: 403 FORBIDDEN and nothing is written", async () => {
    const before = await version(s, v1);
    const acts = (await rows(s, "activity", "action!='login'")).length;
    const doc = await docRow(s, "D-001");
    const r = await op(v1, "forwardToReviewers", { items: [{ docId: doc.key, revId: "x" }], reviewers: ["A"] });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "FORBIDDEN");
    assert.equal(await version(s, v1), before);
    assert.equal((await rows(s, "activity", "action!='login'")).length, acts);
  });

  serverTest("an unknown op is 404, no token is 401, a validation error is 400 and writes nothing", async () => {
    const before = await version(s, dcc);
    const unknown = await op(dcc, "noSuchOp", {});
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, "NOT_FOUND");
    const anon = await s.api("POST", "/api/edms/op", { name: "addDocument", args: {} });
    assert.equal(anon.status, 401);
    const dup = await op(dcc, "addDocument", { docNo: "D-001", title: "Again", originatorId: "p_V1" });
    assert.equal(dup.status, 400);
    assert.equal(dup.body.code, "DUPLICATE");
    assert.equal(await version(s, dcc), before);
    assert.equal((await rows(s, "documents", "", "id")).length, 1);
  });

  serverTest("version needs a login and works for every role", async () => {
    assert.equal((await s.api("GET", "/api/edms/version")).status, 401);
    for (const u of ["admin1", "dcc2", "vendor2", "agent", "client", "viewer"]) {
      const t = await s.login(u, "0000");
      assert.equal(typeof (await version(s, t)), "number", u);
    }
  });

  serverTest("MDL errors come back with the row list; a second import is 409 MDL_DONE", async () => {
    const bad = await op(dcc, "importMdl", { rows: [MDL_HEAD, ["E-1", "x", "NOPE", "AFC"]], mapping: MAPPING });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    assert.equal(bad.body.code, "IMPORT_ERRORS");
    assert.ok(Array.isArray(bad.body.errors) && bad.body.errors.length === 1, JSON.stringify(bad.body));
    assert.equal(bad.body.errors[0].row, 2);
    await importOnce();
    const again = await op(dcc, "importMdl", { rows: [MDL_HEAD, ["E-2", "x", "V1", "AFC"]], mapping: MAPPING });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "MDL_DONE");
  });

  serverTest("full cycle: submit without files is REQUIRED; dcc records and forwards; status rows are logged", async () => {
    const docs = await importOnce();
    const c1 = docs["C-001"];
    assert.equal(c1.lastState, "Awaiting originator");
    const sub = await op(v1, "submit", { items: [{ docId: c1.key, rev: "A", purpose: "IFR", files: [] }] });
    assert.equal(sub.status, 400, JSON.stringify(sub.body));
    assert.equal(sub.body.code, "REQUIRED");
    const rev = await receive(c1);
    const fwd = await op(dcc, "forwardToReviewers", { items: [{ docId: c1.key, revId: rev.id }], reviewers: ["A", "B"] });
    assert.equal(fwd.status, 200, JSON.stringify(fwd.body));
    const st = await rows(s, "activity", "action='status' && docNo='C-001'", "at,@rowid");
    assert.deepStrictEqual(st.map((r) => [r.details.from, r.details.to]),
      [["Awaiting originator", "With controller"], ["With controller", "Under review"]]);
    assert.equal(st[0].summary, "C-001: Awaiting originator → With controller");
    assert.equal(st[1].username, "dcc1");
    assert.equal((await docRow(s, "C-001")).lastState, "Under review");
    const trs = await rows(s, "transmittals", "", "id");
    assert.ok(trs.some((t) => t.data.direction === "out" && /TR-OUT/.test(t.data.number)));
  });

  serverTest("RF2: two concurrent forwards of one submission: one 200, one 409 'already forwarded'; TR-OUT numbers never repeat", async () => {
    const docs = await importOnce();
    const revA = await receive(docs["C-002"]);
    const args = { items: [{ docId: docs["C-002"].key, revId: revA.id }], reviewers: ["A", "B"] };
    const [x, y] = await Promise.all([op(dcc, "forwardToReviewers", args), op(await s.login("dcc2", "0000"), "forwardToReviewers", args)]);
    const pair = [x, y].sort((p, q) => p.status - q.status);
    assert.deepStrictEqual(pair.map((p) => p.status), [200, 409], JSON.stringify(pair.map((p) => p.body)));
    assert.match(pair[1].body.message, /already forwarded/);
    // Two forwards of different documents at once: both succeed with different numbers.
    const r3 = await receive(docs["C-003"]), r4 = await receive(docs["C-004"]);
    const both = await Promise.all([
      op(dcc, "forwardToReviewers", { items: [{ docId: docs["C-003"].key, revId: r3.id }], reviewers: ["A"] }),
      op(dcc, "forwardToReviewers", { items: [{ docId: docs["C-004"].key, revId: r4.id }], reviewers: ["A"] })
    ]);
    both.forEach((b) => assert.equal(b.status, 200, JSON.stringify(b.body)));
    const nums = (await rows(s, "transmittals", "", "id")).map((t) => t.data.number);
    assert.equal(new Set(nums).size, nums.length, "numbers are unique: " + nums.join());
    const v = await version(s, dcc);
    const versions = both.map((b) => b.body.version).sort((p, q) => p - q);
    assert.equal(versions[1], v);
    assert.equal(versions[0], v - 1);
  });

  serverTest("a settings op recomputes lastState for every document", async () => {
    const docs = await importOnce();
    // C-005 under review with A and B; A has commented (CM), B still pending: disabling B leaves A's result.
    const rev = await receive(docs["C-005"]);
    assert.equal((await op(dcc, "forwardToReviewers", { items: [{ docId: docs["C-005"].key, revId: rev.id }], reviewers: ["A", "B"] })).status, 200);
    const cm = await op(dcc, "v1.receiveFromReviewer", { reviewer: "A", date: "2026-03-02", items: [{ docId: docs["C-005"].key, revId: rev.id, result: "CM" }] });
    assert.equal(cm.status, 200, JSON.stringify(cm.body));
    assert.equal((await docRow(s, "C-005")).lastState, "Under review");
    // A stale column on another document is corrected too.
    const c6 = await docRow(s, "C-006");
    const patch = await s.api("PATCH", "/api/collections/documents/records/" + c6.id, { lastState: "stale" }, await su(s));
    assert.equal(patch.status, 200, JSON.stringify(patch.body));
    const r = await op(dcc, "settings.setReviewerEnabled", { args: ["B", false] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await docRow(s, "C-005")).lastState, "Revise – CM");
    assert.equal((await docRow(s, "C-006")).lastState, "Awaiting originator");
    const st = await rows(s, "activity", "action='status' && docNo='C-005'", "at,@rowid");
    const moves = st.map((r) => r.details.from + " > " + r.details.to);
    assert.ok(moves.includes("Under review > Revise – CM"), moves.join("; "));
    const upd = await rows(s, "activity", "action='update' && coll='settings'");
    assert.deepStrictEqual(upd.map((r) => r.details.changed), [["reviewers"], ["mdlImportedAt"]]);
    // Every other document keeps its state and gets no status row.
    assert.equal((await docRow(s, "C-001")).lastState, "Under review");
  });
});

// Perf budgets on a big project (EDMS_PERF=1 only): one forward < 5 s, a settings op that
// recomputes every document < 15 s. Timings go to the test output for the executionLog.
describe("server ops route: perf on 10,000 documents", { skip: process.env.EDMS_PERF === "1" ? false : "set EDMS_PERF=1" }, () => {
  let s;
  before(async () => { if (hasExe()) s = await startServer(); });
  after(async () => { if (s) await s.stop(); });

  serverTest("forwardToReviewers < 5 s; settings.setReviewerEnabled < 15 s; GET /api/edms/db for the DCC < 3 s", async (t) => {
    const { build } = require("./fixtures/make-big");
    const d = new Date();
    const today = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    let counts = null;
    const b0 = Date.now();
    await s.restart(async (pbData) => { counts = build(pbData, today); });
    t.diagnostic("built " + JSON.stringify(counts) + " in " + (Date.now() - b0) + " ms");
    const dcc = await s.login("dcc1", "0000");
    const op = async (name, args) => {
      const t0 = Date.now();
      const r = await s.api("POST", "/api/edms/op", { name, args }, dcc);
      const ms = Date.now() - t0;
      assert.equal(r.status, 200, name + " " + JSON.stringify(r.body));
      t.diagnostic(name + ": " + ms + " ms");
      return { r, ms };
    };
    const add = await op("addDocument", { docNo: "PERF-1", title: "Perf", originatorId: "p_V1", targetFinal: "AFC" });
    const rec = await op("v1.receiveFromOriginator", { date: today, fromId: "p_V1", items: [{ docId: add.r.body.result.id, rev: "A", purpose: "IFR" }] });
    const fwd = await op("forwardToReviewers", { items: [{ docId: add.r.body.result.id, revId: rec.r.body.result.revisions[0].id }], reviewers: ["A", "B"] });
    assert.ok(fwd.ms < 5000, "forwardToReviewers took " + fwd.ms + " ms");
    const set = await op("settings.setReviewerEnabled", { args: ["B", false] });
    assert.ok(set.ms < 15000, "setReviewerEnabled took " + set.ms + " ms");
    // Every BIG document moved (A's CM stands alone once B is off): one status row and the new
    // lastState each, written in bulk.
    const total = async (coll, filter) => {
      const r = await s.api("GET", "/api/collections/" + coll + "/records?perPage=1&filter=" + encodeURIComponent(filter), undefined, await su(s));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.totalItems;
    };
    assert.equal(await total("activity", "action='status' && docNo~'BIG-' && details.to='Revise – CM'"), 10000);
    assert.equal(await total("documents", "lastState='Revise – CM'"), 10000);
    // The DCC's read of the whole project (T3.2) < 3 s, and a vendor's scoped read.
    for (const [who, token] of [["dcc1", dcc], ["vendor1", await s.login("vendor1", "0000")]]) {
      const t0 = Date.now();
      const r = await s.api("GET", "/api/edms/db", undefined, token);
      const ms = Date.now() - t0;
      assert.equal(r.status, 200);
      t.diagnostic("GET /api/edms/db " + who + ": " + ms + " ms, " + r.body.db.documents.length + " documents, " + JSON.stringify(r.body).length + " chars");
      if (who === "dcc1") {
        assert.equal(r.body.db.documents.length, 10001);
        assert.ok(ms < 3000, "GET /api/edms/db took " + ms + " ms");
      }
    }
    const one = await rows(s, "activity", "action='status' && docNo='BIG-09999'");
    assert.deepStrictEqual(one.map((r) => [r.summary, r.username, r.role, r.coll, r.key, r.id.length]),
      [["BIG-09999: Under review → Revise – CM", "dcc1", "dcc", "documents", "doc_big009998", 15]]);
  });
});
