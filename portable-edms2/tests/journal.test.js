const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/journal.js"];

// A db with a vendor, two documents with one revision each, and an empty journal.
function setup() {
  const E = load(FILES);
  const M = E.model, J = E.journal;
  const db = M.createEmptyDb("P");
  const ven = M.add(db, "parties", { name: "Vendor", kind: "originator" });
  const d1 = M.add(db, "documents", { docNo: "D-1", originatorId: ven.id });
  const d2 = M.add(db, "documents", { docNo: "D-2", originatorId: ven.id });
  const r1 = M.add(db, "revisions", { docId: d1.id, rev: "A", purpose: "IFR", date: "2026-01-01" });
  const r2 = M.add(db, "revisions", { docId: d2.id, rev: "A", purpose: "IFR", date: "2026-01-01" });
  db.__journal = [];
  const before = JSON.stringify(db.settings);
  return { E, M, J, db, ven, d1, d2, r1, r2, before };
}
function ops(db) { return plain(db.__journal).map(e => e.op + " " + e.coll + " " + e.id); }
function upsertIds(ch) { return plain(ch.upserts).map(u => u.coll + ":" + u.rec.id); }
function removeIds(ch) { return plain(ch.removes).map(r => r.coll + ":" + r.id); }

test("add, update and remove push journal entries, also inside a batch", () => {
  const { M, db, d1 } = setup();
  const d3 = M.add(db, "documents", { docNo: "D-3" });
  M.update(db, "documents", d1.id, { title: "New" });
  M.batch(db, () => {
    M.update(db, "documents", d3.id, { title: "x" });
    M.remove(db, "documents", d3.id);
  });
  assert.deepStrictEqual(ops(db), [
    "add documents " + d3.id, "update documents " + d1.id,
    "update documents " + d3.id, "remove documents " + d3.id
  ]);
});

test("no __journal: the model works and nothing is recorded", () => {
  const E = load(FILES);
  const db = E.model.createEmptyDb("P");
  E.model.add(db, "documents", { docNo: "D-1" });
  assert.equal("__journal" in db, false);
});

test("parties and settings mutators are not journaled", () => {
  const { M, db } = setup();
  M.add(db, "parties", { name: "Another", kind: "originator" });
  M.addCustomField(db, { label: "Area" });
  M.setReviewerEnabled(db, "A", false);
  assert.deepStrictEqual(plain(db.__journal), []);
});

test("removeCustomField journals an update only for documents that had a value", () => {
  const { M, db, d1, d2 } = setup();
  db.__journal = null;
  const f = M.addCustomField(db, { label: "Area" });
  M.update(db, "documents", d1.id, { custom: { [f.id]: "North" } });
  db.__journal = [];
  M.removeCustomField(db, f.id);
  assert.deepStrictEqual(ops(db), ["update documents " + d1.id]);
  assert.equal(d2.custom[f.id], undefined);
});

test("changes folds entries: add+update = upsert, add+remove = nothing, update+remove = remove", () => {
  const { M, J, db, d1, d2, before } = setup();
  const d3 = M.add(db, "documents", { docNo: "D-3" });
  M.update(db, "documents", d3.id, { title: "t" });
  const d4 = M.add(db, "documents", { docNo: "D-4" });
  M.remove(db, "documents", d4.id);
  M.update(db, "documents", d1.id, { title: "t1" });
  const r = M.get(db, "revisions", db.revisions[1].id);
  M.remove(db, "revisions", r.id);
  M.update(db, "documents", d2.id, { title: "t2" });
  M.remove(db, "documents", d2.id);
  const ch = J.changes(db, before);
  assert.deepStrictEqual(upsertIds(ch).sort(), ["documents:" + d1.id, "documents:" + d3.id].sort());
  assert.equal(ch.upserts.find(u => u.rec.id === d3.id).rec.title, "t", "upserts carry the current record");
  assert.deepStrictEqual(removeIds(ch).sort(), ["documents:" + d2.id, "revisions:" + r.id].sort());
  assert.equal(ch.settingsChanged, false);
  assert.deepStrictEqual(plain(ch.docIds).sort(), [d1.id, d2.id, d3.id].sort());
});

test("changes: settings changed -> docIds 'all'", () => {
  const { M, J, db, before } = setup();
  M.addCustomField(db, { label: "Area" });
  const ch = J.changes(db, before);
  assert.equal(ch.settingsChanged, true);
  assert.equal(ch.docIds, "all");
  const t = setup();
  t.M.add(t.db, "parties", { name: "Another", kind: "originator" });
  const ch2 = t.J.changes(t.db, t.before);
  assert.equal(ch2.settingsChanged, true);
  assert.equal(ch2.docIds, "all");
  assert.deepStrictEqual(plain(ch2.upserts), []);
});

test("changes: a transmittal lists every item's document once; sheets list their document", () => {
  const { M, J, db, ven, d1, d2, r1, r2, before } = setup();
  const tr = M.add(db, "transmittals", { number: "TR-IN-0001", direction: "in", date: "2026-01-02", fromId: ven.id, toId: "p_CTRL",
    items: [{ docId: d1.id, revId: r1.id }, { docId: d2.id, revId: r2.id }, { docId: d1.id, revId: r1.id }] });
  M.add(db, "commentSheets", { number: "CRS-0001", docId: d2.id, revId: r2.id, reviewer: "A", result: "CM", date: "2026-01-03" });
  const ch = J.changes(db, before);
  assert.ok(upsertIds(ch).includes("transmittals:" + tr.id));
  assert.deepStrictEqual(plain(ch.docIds).sort(), [d1.id, d2.id].sort());
});

test("changes: a removed revision lists its document; a transmittal update dropping an item lists the dropped document", () => {
  const { M, J, db, ven, d1, d2, r1, r2 } = setup();
  const r3 = M.add(db, "revisions", { docId: d1.id, rev: "B", purpose: "IFR", date: "2026-01-05" });
  const tr = M.add(db, "transmittals", { number: "TR-IN-0001", direction: "in", date: "2026-01-02", fromId: ven.id, toId: "p_CTRL",
    items: [{ docId: d1.id, revId: r1.id }, { docId: d2.id, revId: r2.id }] });
  db.__journal = [];
  const before = JSON.stringify(db.settings);
  M.remove(db, "revisions", r3.id);
  assert.deepStrictEqual(plain(J.changes(db, before).docIds), [d1.id]);
  db.__journal = [];
  M.update(db, "transmittals", tr.id, { items: [{ docId: d1.id, revId: r1.id }] });
  assert.deepStrictEqual(plain(J.changes(db, before).docIds).sort(), [d1.id, d2.id].sort());
});

test("changes: an addition request lists its decided document", () => {
  const { M, J, db, d1, before } = setup();
  const ar = M.add(db, "additionRequests", { number: "AR-0001", date: "2026-02-01", partyId: "p_A", state: "pending" });
  assert.deepStrictEqual(plain(J.changes(db, before).docIds), []);
  M.update(db, "additionRequests", ar.id, { state: "approved", decision: { by: "dcc", date: "2026-02-02", reason: "", docId: d1.id } });
  assert.deepStrictEqual(plain(J.changes(db, before).docIds), [d1.id]);
});

test("changes: a record added in a rolled-back batch is not upserted", () => {
  const { M, J, db, before } = setup();
  assert.throws(() => M.batch(db, () => {
    M.add(db, "documents", { docNo: "D-9" });
    M.add(db, "documents", { docNo: "D-9" });
  }));
  const ch = J.changes(db, before);
  assert.deepStrictEqual(plain(ch.upserts), []);
  assert.deepStrictEqual(plain(ch.removes), []);
});

test("number floor: next number is above both the db and __numberFloor", () => {
  const E = load(FILES);
  const M = E.model, N = E.numbering;
  const db = M.createEmptyDb("P");
  const ven = M.add(db, "parties", { name: "Vendor", kind: "originator" });
  const d = M.add(db, "documents", { docNo: "D-1" });
  const r = M.add(db, "revisions", { docId: d.id, rev: "A", purpose: "IFR", date: "2026-01-01" });
  M.add(db, "transmittals", { number: "TR-OUT-0003", direction: "out", date: "2026-01-02", fromId: "p_CTRL", toId: ven.id, items: [{ docId: d.id, revId: r.id }] });
  assert.equal(N.nextNumber(db, "trOut"), "TR-OUT-0004");
  db.__numberFloor = { trOut: 7 };
  assert.equal(N.nextNumber(db, "trOut"), "TR-OUT-0008");
  db.__numberFloor = { trOut: 2 };
  assert.equal(N.nextNumber(db, "trOut"), "TR-OUT-0004");
  assert.equal(N.nextNumber(db, "ar"), "AR-0001");
  M.add(db, "additionRequests", { number: "AR-0001", date: "2026-02-01", partyId: ven.id, state: "pending" });
  assert.equal(N.nextNumber(db, "ar"), "AR-0002");
});

test("validateDb ignores the runtime fields", () => {
  const { M, db } = setup();
  M.add(db, "documents", { docNo: "D-3" });
  db.__numberFloor = { trIn: 4 };
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
});
