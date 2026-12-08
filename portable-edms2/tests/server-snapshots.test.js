// Daily snapshots and restore (spec 13): GET /api/edms/snapshots, POST /api/edms/restore (sys admin),
// the hidden superuser-only POST /api/edms/snapshot-now that runs the daily job.
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { describe, before, after } = require("node:test");
const { startServer, serverTest, hasExe } = require("./helpers/server");

const MDL_HEAD = ["Doc No", "Title", "Originator", "Final Status"];
const MAPPING = { "Doc No": "docNo", "Title": "title", "Originator": "originator", "Final Status": "targetFinal" };
const DAILY_RE = /^edms-[0-9]{8}[.]json$/;
const BEFORE_RE = /^before-restore-[0-9]{8}-[0-9]{6}(-[0-9]+)?[.]json$/;

function pad(n) { return (n < 10 ? "0" : "") + n; }
function todayName() {
  const d = new Date();
  return "edms-" + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + ".json";
}

describe("server snapshots", () => {
  let s, admin, dcc, su, op, dir;
  before(async () => {
    if (!hasExe()) return;
    s = await startServer();
    admin = await s.login("admin1", "0000");
    dcc = await s.login("dcc1", "0000");
    su = await s.superuserToken();
    op = (token, name, args) => s.api("POST", "/api/edms/op", { name, args }, token);
    dir = path.join(s.root, "snapshots");
  });
  after(async () => { if (s) await s.stop(); });

  const files = () => fs.readdirSync(dir).filter((n) => DAILY_RE.test(n) || BEFORE_RE.test(n)).sort();
  async function list(token) {
    const r = await s.api("GET", "/api/edms/snapshots", undefined, token || admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  }
  async function rows(coll, filter, sort) {
    const q = "/api/collections/" + coll + "/records?perPage=500&sort=" + encodeURIComponent(sort || "@rowid") +
      (filter ? "&filter=" + encodeURIComponent(filter) : "");
    const r = await s.api("GET", q, undefined, su);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.items;
  }
  async function activityCount() {
    const r = await s.api("GET", "/api/collections/activity/records?perPage=1", undefined, su);
    return r.body.totalItems;
  }
  async function docs() {
    const out = {};
    (await rows("documents")).forEach((r) => { out[r.data.docNo] = r; });
    return out;
  }
  async function receiveAndForward(docNo) {
    const d = (await docs())[docNo];
    const rec = await op(dcc, "v1.receiveFromOriginator", { date: "2026-03-01", fromId: "p_V1", items: [{ docId: d.key, rev: "A", purpose: "IFR" }] });
    assert.equal(rec.status, 200, JSON.stringify(rec.body));
    const fwd = await op(dcc, "forwardToReviewers", { items: [{ docId: d.key, revId: rec.body.result.revisions[0].id }], reviewers: ["A"] });
    assert.equal(fwd.status, 200, JSON.stringify(fwd.body));
    const out = (await rows("transmittals")).filter((t) => t.data.direction === "out" && t.data.items.some((i) => i.docId === d.key));
    return out[out.length - 1].data.number;
  }
  async function restore(name, token) {
    return s.api("POST", "/api/edms/restore", { name }, token || admin);
  }

  serverTest("start takes today's daily snapshot; it is listed with its date and document count", async () => {
    assert.ok(fs.existsSync(path.join(dir, todayName())), "today's file exists: " + fs.readdirSync(dir).join());
    const l = await list();
    const today = l.filter((x) => x.name === todayName())[0];
    assert.ok(today, JSON.stringify(l));
    assert.equal(today.kind, "daily");
    assert.equal(today.documents, 0);
    assert.match(today.takenAt, /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}$/);
    assert.equal(today.takenAt.slice(0, 10).replace(/-/g, ""), todayName().slice(5, 13));
    const snaps = await rows("activity", "action='snapshot'");
    assert.equal(snaps.length, 1);
    assert.equal(snaps[0].details.name, todayName());
  });

  serverTest("the routes: snapshots and restore are the sys admin's, snapshot-now the superuser's", async () => {
    assert.equal((await s.api("GET", "/api/edms/snapshots")).status, 401);
    assert.equal((await s.api("GET", "/api/edms/snapshots", undefined, dcc)).status, 403);
    const r = await restore(todayName(), dcc);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.ok([401, 403].includes((await s.api("POST", "/api/edms/snapshot-now", {}, admin)).status));
    for (const bad of ["../pb_data/data.db", "edms-2026.json", "x.json", ""]) {
      const b = await restore(bad);
      assert.equal(b.status, 400, bad + " " + JSON.stringify(b.body));
      assert.equal(b.body.code, "BAD_SNAPSHOT");
    }
    const missing = await restore("edms-19990101.json");
    assert.equal(missing.status, 404, JSON.stringify(missing.body));
  });

  serverTest("the daily job skips a day that has its file and keeps the newest 7 daily files", async () => {
    const text = fs.readFileSync(path.join(dir, todayName()));
    for (let d = 1; d <= 9; d++) fs.writeFileSync(path.join(dir, "edms-2025010" + d + ".json"), text);
    const before = await activityCount();
    const r = await s.api("POST", "/api/edms/snapshot-now", {}, su);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.name, todayName());
    assert.equal(r.body.taken, false);
    assert.equal(await activityCount(), before, "a skipped day logs nothing");
    assert.deepStrictEqual(files().filter((n) => DAILY_RE.test(n)),
      ["edms-20250104.json", "edms-20250105.json", "edms-20250106.json", "edms-20250107.json", "edms-20250108.json", "edms-20250109.json", todayName()]);
    // An old placed file is listed from its own header.
    assert.equal((await list()).filter((x) => x.name === "edms-20250109.json")[0].documents, 0);
  });

  serverTest("RF3: restore goes back to the snapshot; TR numbers sent out are never reused; users, PINs and the log stay", async () => {
    const imp = await op(dcc, "importMdl", {
      rows: [MDL_HEAD, ["C-001", "One", "V1", "AFC"], ["C-002", "Two", "V1", "AFC"], ["C-003", "Three", "V1", "AFC"], ["C-004", "Four", "V1", "AFC"]],
      mapping: MAPPING
    });
    assert.equal(imp.status, 200, JSON.stringify(imp.body));
    assert.equal(await receiveAndForward("C-001"), "TR-OUT-0001");
    assert.equal(await receiveAndForward("C-002"), "TR-OUT-0002");
    // Today's snapshot, now: remove the start one so the daily job takes it again.
    fs.unlinkSync(path.join(dir, todayName()));
    const snap = await s.api("POST", "/api/edms/snapshot-now", {}, su);
    assert.equal(snap.status, 200, JSON.stringify(snap.body));
    assert.equal(snap.body.taken, true);
    assert.equal((await list()).filter((x) => x.name === todayName())[0].documents, 4);
    // After the snapshot: a PIN change, two more forwards.
    const v1 = await s.login("vendor1", "0000");
    assert.equal((await s.api("POST", "/api/edms/pin", { old: "0000", pin: "1357" }, v1)).status, 200);
    assert.equal(await receiveAndForward("C-003"), "TR-OUT-0003");
    assert.equal(await receiveAndForward("C-004"), "TR-OUT-0004");
    const usersBefore = (await rows("users", "", "username")).map((u) => u.username + ":" + u.role + ":" + u.partyId);
    const actsBefore = await activityCount();

    const r = await restore(todayName());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.beforeRestore, BEFORE_RE);
    assert.ok(fs.existsSync(path.join(dir, r.body.beforeRestore)));

    const nums = (await rows("transmittals")).map((t) => t.data.number).sort();
    assert.deepStrictEqual(nums.filter((n) => /TR-OUT/.test(n)), ["TR-OUT-0001", "TR-OUT-0002"]);
    const d = await docs();
    assert.deepStrictEqual(Object.keys(d).sort(), ["C-001", "C-002", "C-003", "C-004"]);
    assert.equal(d["C-001"].lastState, "Under review");
    assert.equal(d["C-002"].lastState, "Under review");
    assert.equal(d["C-003"].lastState, "Awaiting originator");
    assert.equal(d["C-004"].lastState, "Awaiting originator");
    // The log: exactly the before-restore snapshot row and one restore row; no status or record rows.
    assert.equal(await activityCount(), actsBefore + 2);
    const last = await rows("activity", "", "-@rowid");
    assert.deepStrictEqual(last.slice(0, 2).map((a) => a.action).sort(), ["restore", "snapshot"]);
    const rr = last.filter((a) => a.action === "restore")[0];
    assert.equal(rr.username, "admin1");
    assert.equal(rr.details.name, todayName());
    assert.equal(rr.details.beforeRestore, r.body.beforeRestore);
    assert.equal(rr.details.before.transmittals, 8);
    assert.equal(rr.details.after.transmittals, 4);
    assert.equal(rr.details.after.documents, 4);
    // Users and PINs are not rolled back.
    assert.deepStrictEqual((await rows("users", "", "username")).map((u) => u.username + ":" + u.role + ":" + u.partyId), usersBefore);
    await s.login("vendor1", "1357");
    await assert.rejects(s.login("vendor1", "0000"));
    // The next forward gets a new number.
    assert.equal(await receiveAndForward("C-003"), "TR-OUT-0005");
  });

  serverTest("restoring the before-restore file brings the data back; 3 before-restore files are kept", async () => {
    const br = (await list()).filter((x) => x.kind === "before-restore");
    assert.equal(br.length, 1, JSON.stringify(br));
    assert.equal(br[0].documents, 4);
    const text = fs.readFileSync(path.join(dir, br[0].name));
    for (const t of ["010101", "010102", "010103"]) fs.writeFileSync(path.join(dir, "before-restore-20250101-" + t + ".json"), text);
    const r = await restore(br[0].name);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const nums = (await rows("transmittals")).map((t) => t.data.number).filter((n) => /TR-OUT/.test(n)).sort();
    assert.deepStrictEqual(nums, ["TR-OUT-0001", "TR-OUT-0002", "TR-OUT-0003", "TR-OUT-0004"]);
    const d = await docs();
    assert.equal(d["C-003"].lastState, "Under review");
    assert.equal(d["C-004"].lastState, "Under review");
    const kept = files().filter((n) => BEFORE_RE.test(n));
    assert.equal(kept.length, 3, kept.join());
    assert.ok(kept.includes(br[0].name) && kept.includes(r.body.beforeRestore), kept.join());
    // The floor holds after a second restore too.
    const c2 = await op(dcc, "addDocument", { docNo: "C-009", title: "Nine", originatorId: "p_V1", targetFinal: "AFC" });
    assert.equal(c2.status, 200, JSON.stringify(c2.body));
    assert.equal(await receiveAndForward("C-009"), "TR-OUT-0006");
  });
});
