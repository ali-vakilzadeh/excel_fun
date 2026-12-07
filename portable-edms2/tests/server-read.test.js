"use strict";
// GET /api/edms/db (the caller's scoped db, spec 14: RF1 over HTTP) and
// GET /api/edms/status-changes (status rows, newest first; vendors read none).
const assert = require("node:assert");
const { describe, before, after } = require("node:test");
const { startServer, serverTest, hasExe } = require("./helpers/server");
const { load } = require("./helpers/load");
const { FILES } = require("./helpers/ops-fixture");

// Every value that belongs to vendor 2 carries the marker 'QQV2' (or is a vendor 2 party id).
const V2_MARK = "QQV2";

describe("server read routes", () => {
  let s, tok = {}, ids = {}, op;
  async function ok(token, name, args) {
    const r = await op(token, name, args);
    assert.equal(r.status, 200, name + " " + JSON.stringify(r.body));
    return r.body.result;
  }
  const getDb = (token) => s.api("GET", "/api/edms/db", undefined, token);

  // The T1.3 scope fixture, built through ops: two vendors; one TR-OUT to A carries a V1 and a
  // V2 document; A returned on a V1 document without forwarding (V1-002); a returned sheet on
  // another V1 document was forwarded (V1-003); reply sheets and addition requests of both.
  before(async () => {
    if (!hasExe()) return;
    s = await startServer();
    for (const u of ["dcc1", "admin1", "vendor1", "vendor2", "agent", "client", "viewer"]) tok[u] = await s.login(u, "0000");
    op = (token, name, args) => s.api("POST", "/api/edms/op", { name, args }, token);
    const dcc = tok.dcc1;
    await ok(dcc, "settings.updateParty", { args: ["p_V2", { name: "QQV2 Vendor Two", code: "QQV2CO" }] });
    ids.pX = (await ok(dcc, "settings.addParty", { args: [{ name: "QQV2 Other Party", kind: "other", code: "QQV2X" }] })).id;
    const doc = async (no, title, ven) => (await ok(dcc, "addDocument", { docNo: no, title, originatorId: ven, targetFinal: "AFC" })).id;
    ids.u1a = await doc("V1-001", "Pump datasheet", "p_V1");
    ids.u1b = await doc("V1-002", "Pump curves", "p_V1");
    ids.u1c = await doc("V1-003", "Pump GA", "p_V1");
    ids.v2a = await doc("QQV2-DOC-001", "QQV2 secret title", "p_V2");
    const recv = async (docId, ven, date, file, notes) => (await ok(dcc, "v1.receiveFromOriginator", {
      date, fromId: ven, file: file || null, notes: notes || "",
      items: [{ docId, rev: "A", purpose: "IFR", file: file ? file.replace(".pdf", "-A.pdf") : null }]
    })).revisions[0].id;
    ids.r1a = await recv(ids.u1a, "p_V1", "2026-02-01", "files/V1/tr-in-1.pdf", "vendor one notes");
    ids.r1b = await recv(ids.u1b, "p_V1", "2026-02-01");
    ids.r1c = await recv(ids.u1c, "p_V1", "2026-02-01");
    ids.r2a = await recv(ids.v2a, "p_V2", "2026-02-01", "files/QQV2CO/tr-in.pdf", "QQV2 notes");
    await ok(dcc, "v1.sendToReviewers", { reviewers: ["A"], date: "2026-02-03", file: "files/CTRL/QQV2-cover.pdf", notes: "QQV2 cover notes",
      items: [{ docId: ids.u1a, revId: ids.r1a }, { docId: ids.v2a, revId: ids.r2a }] });
    await ok(dcc, "v1.sendToReviewers", { reviewers: ["A"], date: "2026-02-03", items: [{ docId: ids.u1b, revId: ids.r1b }, { docId: ids.u1c, revId: ids.r1c }] });
    const back = await ok(dcc, "v1.receiveFromReviewer", { reviewer: "A", date: "2026-02-05", items: [
      { docId: ids.u1b, revId: ids.r1b, result: "CM" }, { docId: ids.u1c, revId: ids.r1c, result: "AN" }, { docId: ids.v2a, revId: ids.r2a, result: "CM" }
    ] });
    const crs = (d) => back.commentSheets.find((c) => c.docId === d);
    ids.crsB = crs(ids.u1b).id; ids.crsC = crs(ids.u1c).id; ids.crsV2 = crs(ids.v2a).id;
    await ok(dcc, "forwardComments", { date: "2026-02-06", crsIds: [ids.crsC] });
    const reply = (docId, ven, date, crsId, file) => ok(dcc, "v1.receiveFromOriginator", {
      date, fromId: ven, items: [{ docId, rev: "B", purpose: "IFR", reply: { answersCrsIds: [crsId], file } }] });
    await reply(ids.v2a, "p_V2", "2026-02-07", ids.crsV2, "files/QQV2CO/reply.pdf");
    await reply(ids.u1c, "p_V1", "2026-02-09", ids.crsC, "files/V1/reply.pdf");
    await ok(tok.vendor2, "requestAddition", { fields: { docNo: "QQV2-NEW-1", title: "QQV2 new doc" }, reason: "QQV2 reason" });
    await ok(tok.vendor1, "requestAddition", { fields: { docNo: "V1-NEW-1", title: "V1 new doc" }, reason: "missing" });
  });
  after(async () => { if (s) await s.stop(); });

  serverTest("GET /api/edms/db: 401 without login; {db, version, today, user} for every role, no runtime fields", async () => {
    assert.equal((await getDb(undefined)).status, 401);
    const v = await s.api("GET", "/api/edms/version", undefined, tok.viewer);
    for (const u of Object.keys(tok)) {
      const r = await getDb(tok[u]);
      assert.equal(r.status, 200, u + " " + JSON.stringify(r.body));
      assert.deepStrictEqual(Object.keys(r.body).sort(), ["db", "today", "user", "version"], u);
      assert.equal(r.body.user.username, u);
      assert.equal(r.body.version, v.body.version, u);
      assert.match(r.body.today, /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
      const text = JSON.stringify(r.body);
      assert.equal(text.includes("__journal") || text.includes("__numberFloor"), false, u + " got runtime fields");
    }
  });

  serverTest("the DCC's payload is the whole store, migrated, records in the order they were written", async () => {
    const E = load(FILES);
    const su = await s.superuserToken();
    const list = async (coll, filter) => {
      const r = await s.api("GET", "/api/collections/" + coll + "/records?perPage=500&sort=%40rowid" + (filter ? "&filter=" + encodeURIComponent(filter) : ""), undefined, su);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.items;
    };
    const meta = await list("edms_meta");
    const db = { schemaVersion: meta.find((x) => x.key === "meta").data.schemaVersion, settings: meta.find((x) => x.key === "settings").data };
    for (const c of ["documents", "revisions", "transmittals", "commentSheets", "replySheets", "additionRequests"]) db[c] = (await list(c)).map((x) => x.data);
    E.model.migrate(db);
    const r = await getDb(tok.dcc1);
    assert.match(r.headers.get("content-type"), /application[/]json/);
    assert.deepStrictEqual(r.body.db, JSON.parse(JSON.stringify(db)));
    assert.equal(r.body.db.documents.length, 4);
    assert.deepStrictEqual((await getDb(tok.viewer)).body.db, r.body.db);
  });

  serverTest("RF1: nothing of vendor 2 reaches vendor 1; own file and notes kept; the DCC gets everything", async () => {
    const r = await getDb(tok.vendor1);
    assert.equal(r.status, 200);
    const text = JSON.stringify(r.body);
    const at = (m) => text.slice(Math.max(0, text.indexOf(m) - 80), text.indexOf(m) + 40);
    for (const m of [V2_MARK, "p_V2", ids.v2a, ids.r2a, ids.crsV2, ids.pX, "p_V3", "p_V4", "p_V5"]) {
      assert.equal(text.includes(m), false, m + " leaked: " + at(m));
    }
    const db = r.body.db;
    assert.deepStrictEqual(db.documents.map((d) => d.docNo).sort(), ["V1-001", "V1-002", "V1-003"]);
    assert.deepStrictEqual(db.commentSheets.map((c) => c.id), [ids.crsC], "only the forwarded sheet");
    assert.deepStrictEqual(db.replySheets.map((x) => x.file), ["files/V1/reply.pdf"]);
    assert.deepStrictEqual(db.additionRequests.map((a) => a.fields.docNo), ["V1-NEW-1"]);
    const own = db.transmittals.find((t) => t.direction === "in" && t.items.some((it) => it.docId === ids.u1a));
    assert.deepStrictEqual([own.file, own.notes], ["files/V1/tr-in-1.pdf", "vendor one notes"]);
    const all = JSON.stringify((await getDb(tok.dcc1)).body);
    for (const m of [V2_MARK + "-DOC-001", "QQV2 secret title", "p_V2", ids.pX, "files/CTRL/QQV2-cover.pdf", "QQV2 cover notes", "files/QQV2CO/reply.pdf", "QQV2 reason", ids.crsV2]) {
      assert.ok(all.includes(m), "dcc misses " + m);
    }
  });

  serverTest("RF1: vendor 1 computes the same 'Under review', ball and days as the DCC from its own payload", async () => {
    const E = load(FILES);
    const mine = (await getDb(tok.vendor1)).body, full = (await getDb(tok.dcc1)).body;
    const a = E.status.of(full.db, ids.u1a, full.today), b = E.status.of(mine.db, ids.u1a, mine.today);
    assert.deepStrictEqual([a.state, a.ball], ["UNDER_REVIEW", "A"]);
    assert.deepStrictEqual([b.state, b.ball, b.sinceDate, b.daysWaiting], [a.state, a.ball, a.sinceDate, a.daysWaiting]);
    // The deliberate gap: returned, not forwarded.
    assert.deepStrictEqual([E.status.of(full.db, ids.u1b, full.today).state, E.status.of(mine.db, ids.u1b, mine.today).state], ["WITH_CTRL", "UNDER_REVIEW"]);
  });

  serverTest("status-changes: status rows newest first for every role but vendors; limit defaults to 50, capped at 200", async () => {
    const sc = (token, q) => s.api("GET", "/api/edms/status-changes" + (q || ""), undefined, token);
    assert.equal((await sc(undefined)).status, 401);
    for (const u of ["vendor1", "vendor2"]) {
      const r = await sc(tok[u]);
      assert.equal(r.status, 403, u);
      assert.equal(r.body.code, "FORBIDDEN");
    }
    const su = await s.superuserToken();
    const listed = await s.api("GET", "/api/collections/activity/records?perPage=500&sort=" + encodeURIComponent("-at,-@rowid") +
      "&filter=" + encodeURIComponent("action='status'"), undefined, su);
    const expected = listed.body.items.map((x) => x.id);
    assert.ok(expected.length >= 5, "the fixture made status rows: " + expected.length);
    for (const u of ["viewer", "agent", "client", "dcc1", "admin1"]) {
      const r = await sc(tok[u]);
      assert.equal(r.status, 200, u + " " + JSON.stringify(r.body));
      assert.deepStrictEqual(r.body.rows.map((x) => x.id), expected.slice(0, 50), u);
    }
    const row = (await sc(tok.viewer, "?limit=1")).body.rows;
    assert.equal(row.length, 1);
    assert.deepStrictEqual(Object.keys(row[0]).sort(), ["at", "details", "docNo", "id", "key", "role", "summary", "username"]);
    assert.equal(row[0].summary, row[0].docNo + ": " + row[0].details.from + " → " + row[0].details.to);
    assert.equal((await sc(tok.viewer, "?limit=x")).body.rows.length, Math.min(50, expected.length));
    // 210 more status rows: the default stays 50 and the cap is 200.
    for (let i = 0; i < 210; i++) {
      const c = await s.api("POST", "/api/collections/activity/records", { at: "2026-01-01T00:00:00", action: "status", username: "x", summary: "filler " + i }, su);
      assert.equal(c.status, 200, JSON.stringify(c.body));
    }
    assert.equal((await sc(tok.viewer)).body.rows.length, 50);
    assert.equal((await sc(tok.viewer, "?limit=1000")).body.rows.length, 200);
    assert.equal((await sc(tok.viewer, "?limit=0")).body.rows.length, 50);
  });
});
