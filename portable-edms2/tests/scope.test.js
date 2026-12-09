const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js", "core/roles.js", "core/scope.js"];

const U = {
  dcc: { id: "u1", username: "dcc1", role: "dcc", partyId: "p_CTRL" },
  viewer: { id: "u2", username: "viewer", role: "viewer", partyId: "" },
  agent: { id: "u3", username: "agent", role: "agent", partyId: "p_A" },
  client: { id: "u4", username: "client", role: "client", partyId: "p_B" },
  admin: { id: "u5", username: "admin1", role: "sysadmin", partyId: "" },
  vendor1: { id: "u6", username: "vendor1", role: "vendor", partyId: "p_V1" },
  vendor2: { id: "u7", username: "vendor2", role: "vendor", partyId: "p_V2" }
};

// Every value that belongs to vendor 2 carries the marker 'QQV2' (or is vendor 2's party id).
const V2_MARK = "QQV2";

// Two vendors; one TR-OUT to A carries a V1 and a V2 document; A has returned on a V1 document
// without forwarding (u1b); a returned CRS on another V1 document was forwarded (u1c).
function fixture() {
  const E = load(FILES);
  const M = E.model, A = E.actions;
  const db = M.createEmptyDb("P");
  M.add(db, "parties", { id: "p_V1", name: "Alpha Vendor", kind: "originator", code: "V1" });
  M.add(db, "parties", { id: "p_V2", name: "QQV2 Vendor Two", kind: "originator", code: "QQV2CO" });
  M.add(db, "parties", { id: "p_X", name: "QQV2 Other Party", kind: "other", code: "QQV2X" });
  const doc = (no, title, ven) => M.add(db, "documents", { docNo: no, title, targetFinal: "AFC", originatorId: ven, createdAt: "2026-01-01" });
  const recv = (d, ven, date, file, notes) => A.receiveFromOriginator(db, {
    date, fromId: ven, file: file || null, notes: notes || "",
    items: [{ docId: d.id, rev: "A", purpose: "IFR", file: file ? file.replace(".pdf", "-A.pdf") : null }]
  }).revisions[0];

  const u1a = doc("V1-001", "Pump datasheet", "p_V1");
  const u1b = doc("V1-002", "Pump curves", "p_V1");
  const u1c = doc("V1-003", "Pump GA", "p_V1");
  const v2a = doc("QQV2-DOC-001", "QQV2 secret title", "p_V2");
  const r1a = recv(u1a, "p_V1", "2026-02-01", "files/V1/tr-in-1.pdf", "vendor one notes");
  const r1b = recv(u1b, "p_V1", "2026-02-01");
  const r1c = recv(u1c, "p_V1", "2026-02-01");
  const r2a = recv(v2a, "p_V2", "2026-02-01", "files/QQV2CO/tr-in.pdf", "QQV2 notes");

  // One TR-OUT to A carries u1a and v2a.
  const shared = A.sendToReviewers(db, { reviewers: ["A"], date: "2026-02-03", file: "files/CTRL/QQV2-cover.pdf", notes: "QQV2 cover notes",
    items: [{ docId: u1a.id, revId: r1a.id }, { docId: v2a.id, revId: r2a.id }] })[0];
  A.sendToReviewers(db, { reviewers: ["A"], date: "2026-02-03", items: [{ docId: u1b.id, revId: r1b.id }, { docId: u1c.id, revId: r1c.id }] });
  // A returns on u1b (not forwarded) and on u1c (forwarded below) and on v2a.
  const back = A.receiveFromReviewer(db, { reviewer: "A", date: "2026-02-05", items: [
    { docId: u1b.id, revId: r1b.id, result: "CM" }, { docId: u1c.id, revId: r1c.id, result: "AN" }, { docId: v2a.id, revId: r2a.id, result: "CM" }
  ] });
  const fwd = A.forwardToOriginator(db, { date: "2026-02-06", toId: "p_V1", items: [{ docId: u1c.id, revId: r1c.id }] });
  const crsB = back.commentSheets.find((c) => c.docId === u1b.id);
  const crsC = back.commentSheets.find((c) => c.docId === u1c.id);
  M.update(db, "commentSheets", crsC.id, { forwardedTrId: fwd.id });
  M.add(db, "replySheets", { number: "RPL-0001", docId: v2a.id, revId: r2a.id, date: "2026-02-07", file: "files/QQV2CO/reply.pdf" });
  M.add(db, "replySheets", { number: "RPL-0002", docId: u1c.id, revId: r1c.id, date: "2026-02-09", file: "files/V1/reply.pdf" });
  M.add(db, "additionRequests", { number: "AR-0001", date: "2026-02-08", partyId: "p_V2", requestedBy: "vendor2",
    fields: { docNo: "QQV2-NEW-1", title: "QQV2 new doc" }, reason: "QQV2 reason" });
  M.add(db, "additionRequests", { number: "AR-0002", date: "2026-02-08", partyId: "p_V1", requestedBy: "vendor1",
    fields: { docNo: "V1-NEW-1", title: "V1 new doc" }, reason: "missing" });
  return { E, M, A, db, u1a, u1b, u1c, v2a, r1a, r1b, r1c, shared, back, crsB, crsC, fwd };
}

test("roles: the six roles; reviewerKey, isOriginatorRole, readsAll", () => {
  const { E, db } = fixture();
  const R = E.roles;
  assert.deepStrictEqual(plain(R.ROLES), ["sysadmin", "dcc", "vendor", "agent", "client", "viewer"]);
  assert.equal(R.reviewerKey(db, U.agent), "A");
  assert.equal(R.reviewerKey(db, U.client), "B");
  assert.equal(R.reviewerKey(db, U.vendor1), null);
  assert.equal(R.reviewerKey(db, U.dcc), null);
  assert.equal(R.reviewerKey(db, { role: "vendor", partyId: "p_A" }), null, "only agent and client review");
  assert.deepStrictEqual(Object.keys(U).filter((k) => R.isOriginatorRole(U[k])), ["agent", "vendor1", "vendor2"]);
  assert.deepStrictEqual(Object.keys(U).filter((k) => !R.readsAll(U[k])), ["vendor1", "vendor2"]);
});

test("vendor scope: nothing of vendor 2 reaches vendor 1", () => {
  const { E, db } = fixture();
  const json = JSON.stringify(E.scope.forUser(db, U.vendor1));
  assert.equal(json.includes(V2_MARK), false, "a QQV2 value leaked: " + json.slice(Math.max(0, json.indexOf(V2_MARK) - 80), json.indexOf(V2_MARK) + 40));
  assert.equal(json.includes("p_V2"), false);
  assert.equal(json.includes("p_X"), false);
  // The fixture really contains them.
  assert.ok(JSON.stringify(db).includes(V2_MARK) && JSON.stringify(db).includes("p_V2"));
});

test("vendor scope: own records kept, shared TR-OUT trimmed, CRS only once forwarded", () => {
  const { E, db, u1a, u1b, u1c, r1a, r1b, r1c, shared, back, crsB, crsC, fwd } = fixture();
  const v = plain(E.scope.forUser(db, U.vendor1));
  assert.deepStrictEqual(v.documents.map((d) => d.docNo).sort(), ["V1-001", "V1-002", "V1-003"]);
  assert.ok(v.revisions.every((r) => [u1a.id, u1b.id, u1c.id].includes(r.docId)));
  assert.equal(v.revisions.length, 3);
  const tr = v.transmittals.find((t) => t.id === shared.id);
  assert.ok(tr, "the shared TR-OUT is present");
  assert.deepStrictEqual(tr.items, [{ docId: u1a.id, revId: r1a.id }]);
  assert.equal(tr.toId, "p_A");
  assert.equal(tr.fromId, "p_CTRL");
  assert.equal(tr.file, null);
  assert.equal(tr.notes, null);
  const own = v.transmittals.find((t) => t.direction === "in" && t.fromId === "p_V1" && t.items.some((it) => it.docId === u1a.id));
  assert.equal(own.file, "files/V1/tr-in-1.pdf", "a vendor's own transmittal keeps file and notes");
  assert.equal(own.notes, "vendor one notes");
  assert.equal(v.transmittals.find((t) => t.id === fwd.id).toId, "p_V1");
  assert.deepStrictEqual(v.commentSheets.map((c) => c.id), [crsC.id]);
  assert.equal(v.commentSheets.some((c) => c.id === crsB.id), false);
  assert.deepStrictEqual(v.replySheets.map((r) => r.number), ["RPL-0002"]);
  // The reviewer's return shows only the documents whose comments the DCC has forwarded (owner,
  // WP8): u1b came back but is not forwarded, so the vendor does not even see that it came in.
  const ret = v.transmittals.find((t) => t.id === back.tr.id);
  assert.deepStrictEqual(ret.items, [{ docId: u1c.id, revId: r1c.id }]);
  assert.deepStrictEqual([ret.fromId, ret.toId, ret.file, ret.notes], ["p_A", "p_CTRL", null, null]);
  v.transmittals.forEach((t) => t.items.forEach((it) => assert.deepStrictEqual(Object.keys(it).sort(), ["docId", "revId"])));
  assert.deepStrictEqual(v.additionRequests.map((a) => a.number), ["AR-0002"]);
  assert.deepStrictEqual(v.settings.parties.map((p) => p.id).sort(), ["p_A", "p_B", "p_CTRL", "p_V1"]);
  assert.deepStrictEqual(v.settings.progress, plain(db.settings.progress));
  assert.deepStrictEqual(v.settings.lists, plain(db.settings.lists));
});

test("RF1: a vendor sees the same review status as the DCC while the reviewer holds the document", () => {
  const { E, db, u1a } = fixture();
  const full = E.status.of(db, u1a.id, "2026-02-10");
  const mine = E.status.of(E.scope.forUser(db, U.vendor1), u1a.id, "2026-02-10");
  assert.equal(full.state, "UNDER_REVIEW");
  assert.equal(full.ball, "A");
  assert.deepStrictEqual([mine.state, mine.ball, mine.sinceDate, mine.daysWaiting], [full.state, full.ball, full.sinceDate, full.daysWaiting]);
});

test("deliberate gap (spec 14): returned but not forwarded -> DCC sees With controller, the vendor still Under review", () => {
  const { E, db, u1b } = fixture();
  const full = E.status.of(db, u1b.id, "2026-02-10");
  const mine = E.status.of(E.scope.forUser(db, U.vendor1), u1b.id, "2026-02-10");
  assert.deepStrictEqual([full.state, full.ball], ["WITH_CTRL", "Controller"]);
  assert.deepStrictEqual([mine.state, mine.ball], ["UNDER_REVIEW", "A"]);
  // Nothing tells the vendor that A answered: no transmittal from A lists u1b.
  const v = plain(E.scope.forUser(db, U.vendor1));
  assert.equal(v.transmittals.some((t) => t.fromId === "p_A" && t.items.some((it) => it.docId === u1b.id)), false);
});

test("a reviewer's return with nothing forwarded yet is not in the vendor's copy at all; it appears once forwarded", () => {
  const { E, M, A, db, u1b, r1b, crsB, back } = fixture();
  // A second return from B on u1b only.
  const ret2 = A.receiveFromReviewer(db, { reviewer: "B", date: "2026-02-07", items: [{ docId: u1b.id, revId: r1b.id, result: "CM" }] });
  let v = plain(E.scope.forUser(db, U.vendor1));
  assert.equal(v.transmittals.some((t) => t.id === ret2.tr.id), false);
  // The DCC forwards A's sheet: A's return now lists u1b; B's return stays hidden.
  const fwd = A.forwardToOriginator(db, { date: "2026-02-08", toId: "p_V1", items: [{ docId: u1b.id, revId: r1b.id }] });
  M.update(db, "commentSheets", crsB.id, { forwardedTrId: fwd.id });
  v = plain(E.scope.forUser(db, U.vendor1));
  assert.ok(v.transmittals.find((t) => t.id === back.tr.id).items.some((it) => it.docId === u1b.id));
  assert.equal(v.transmittals.some((t) => t.id === ret2.tr.id), false);
});

test("non-vendors get a deep copy without runtime fields; forUser never mutates its input", () => {
  const { E, db } = fixture();
  db.__journal = [{ op: "add", coll: "documents", id: "x", docIds: ["x"] }];
  db.__numberFloor = { trOut: 9 };
  const before = JSON.stringify(db);
  const clean = JSON.parse(before);
  delete clean.__journal; delete clean.__numberFloor;
  ["dcc", "viewer", "agent", "client", "admin"].forEach((k) => {
    const out = E.scope.forUser(db, U[k]);
    assert.notStrictEqual(out, db);
    assert.deepStrictEqual(plain(out), clean, k);
    out.documents[0].title = "changed";
    out.settings.parties.push({ id: "p_new" });
  });
  const v = E.scope.forUser(db, U.vendor1);
  assert.equal("__journal" in v, false);
  assert.equal("__numberFloor" in v, false);
  v.documents[0].title = "changed";
  v.transmittals[0].items.length = 0;
  assert.equal(JSON.stringify(db), before);
});

test("a vendor without a party sees no documents and only the controller and reviewers", () => {
  const { E, db } = fixture();
  const v = plain(E.scope.forUser(db, { role: "vendor", partyId: "" }));
  assert.deepStrictEqual([v.documents.length, v.revisions.length, v.transmittals.length, v.commentSheets.length, v.additionRequests.length], [0, 0, 0, 0, 0]);
  assert.deepStrictEqual(v.settings.parties.map((p) => p.id).sort(), ["p_A", "p_B", "p_CTRL"]);
});

test("vendor scope keeps only known data: unknown keys, settings, collections and TR fields never pass", () => {
  const { E, db, shared } = fixture();
  db.meta = { note: V2_MARK + " top" };
  db.inventedColl = [{ id: "x1", docId: "y", note: V2_MARK + " coll" }];
  db.settings.extra = { v2: V2_MARK + " settings" };
  const tr = db.transmittals.find((t) => t.id === shared.id);
  tr.secret = V2_MARK + " field";
  tr.items[0].extra = V2_MARK + " item";
  const json = JSON.stringify(E.scope.forUser(db, U.vendor1));
  assert.equal(json.includes(V2_MARK), false, json.slice(Math.max(0, json.indexOf(V2_MARK) - 80), json.indexOf(V2_MARK) + 40));
  const v = plain(E.scope.forUser(db, U.vendor1));
  assert.deepStrictEqual(Object.keys(v.settings).sort(), Object.keys(plain(E.model.createEmptyDb("x").settings)).sort());
  assert.ok(v.transmittals.some((t) => t.id === shared.id), "the shared TR-OUT is still there");
});

test("readers of the whole project never receive runtime (__) fields", () => {
  const { E, db } = fixture();
  db.__journal = []; db.__numberFloor = {}; db.__other = { x: 1 };
  const out = E.scope.forUser(db, U.dcc);
  assert.deepStrictEqual(Object.keys(out).filter((k) => k.startsWith("__")), []);
});

// MI1: records made by the MDR migration count as already circulated for the vendor.
function migratedFixture() {
  const E = load(FILES);
  const M = E.model;
  const db = M.createEmptyDb("P");
  M.add(db, "parties", { id: "p_V1", name: "Alpha Vendor", kind: "originator", code: "V1" });
  const d1 = M.add(db, "documents", { docNo: "V1-001", title: "Migrated doc", originatorId: "p_V1", migrated: true });
  const d2 = M.add(db, "documents", { docNo: "V1-002", title: "Live doc", originatorId: "p_V1" });
  const r1 = M.add(db, "revisions", { docId: d1.id, rev: "A", date: "2026-01-01", migrated: true });
  const r2 = M.add(db, "revisions", { docId: d2.id, rev: "A", date: "2026-01-01" });
  const outM = M.add(db, "transmittals", { number: "TR-M-1", direction: "out", date: "2026-01-02", toId: "p_A", migrated: true,
    notes: "Created by the MDR migration", items: [{ docId: d1.id, revId: r1.id }] });
  const outL = M.add(db, "transmittals", { number: "TR-L-1", direction: "out", date: "2026-01-02", toId: "p_A",
    notes: "live cover notes", items: [{ docId: d2.id, revId: r2.id }] });
  const inM = M.add(db, "transmittals", { number: "TR-M-2", direction: "in", date: "2026-01-05", fromId: "p_A", migrated: true,
    notes: "Created by the MDR migration", items: [{ docId: d1.id, revId: r1.id }] });
  const inL = M.add(db, "transmittals", { number: "TR-L-2", direction: "in", date: "2026-01-05", fromId: "p_A",
    items: [{ docId: d2.id, revId: r2.id }] });
  const cM = M.add(db, "commentSheets", { docId: d1.id, revId: r1.id, reviewer: "A", result: "CM", date: "2026-01-05", trId: inM.id, migrated: true });
  const cL = M.add(db, "commentSheets", { docId: d2.id, revId: r2.id, reviewer: "A", result: "CM", date: "2026-01-05", trId: inL.id });
  return { E, db, ids: { outM: outM.id, outL: outL.id, inM: inM.id, inL: inL.id, cM: cM.id, cL: cL.id } };
}

test("MI1: a vendor sees migrated comment sheets and migrated returns without a forward; live ones still wait", () => {
  const { E, db, ids } = migratedFixture();
  const v = E.scope.forUser(db, U.vendor1);
  const crs = v.commentSheets.map((c) => c.id);
  assert.ok(crs.includes(ids.cM), "migrated sheet released");
  assert.ok(!crs.includes(ids.cL), "live sheet still waits for a forward");
  const trs = v.transmittals.map((t) => t.id);
  assert.ok(trs.includes(ids.inM), "migrated return shown");
  assert.ok(!trs.includes(ids.inL), "live return hidden");
});

test("MI1: a migrated TR-OUT to a reviewer keeps its notes for the vendor; a live one hides them", () => {
  const { E, db, ids } = migratedFixture();
  const v = E.scope.forUser(db, U.vendor1);
  assert.equal(v.transmittals.find((t) => t.id === ids.outM).notes, "Created by the MDR migration");
  assert.equal(v.transmittals.find((t) => t.id === ids.outL).notes, null);
});
