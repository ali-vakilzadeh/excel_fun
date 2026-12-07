// Sheets tab: the pure helpers (comment and reply sheet rows, the 'open' rule, edits).
// Rendering is covered by the smoke tests.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js",
  "ui/dom.js", "ui/sheets.js"];

function world() {
  const E = load(FILES);
  const M = E.model, A = E.actions;
  const db = M.createEmptyDb("P");
  const ven = M.add(db, "parties", { name: "Vendor Co", kind: "originator" });
  const d1 = M.add(db, "documents", { docNo: "D-1", title: "Pump", originatorId: ven.id, targetFinal: "AFC" });
  const d2 = M.add(db, "documents", { docNo: "D-2", title: "Valve", originatorId: ven.id, targetFinal: "AFC" });
  const r1 = A.receiveFromOriginator(db, { date: "2026-01-05", fromId: ven.id, items: [{ docId: d1.id, rev: "A", purpose: "IFR" }, { docId: d2.id, rev: "A", purpose: "IFR" }] });
  const [a1, a2] = r1.revisions;
  A.sendToReviewers(db, { date: "2026-01-06", reviewers: ["A", "B"], items: [{ docId: d1.id, revId: a1.id }, { docId: d2.id, revId: a2.id }] });
  const cA = A.receiveFromReviewer(db, { date: "2026-01-20", reviewer: "A", items: [{ docId: d1.id, revId: a1.id, result: "AN" }, { docId: d2.id, revId: a2.id, result: "AP" }] }).commentSheets;
  const cB = A.receiveFromReviewer(db, { date: "2026-01-21", reviewer: "B", items: [{ docId: d1.id, revId: a1.id, result: "RJ" }] }).commentSheets;
  const r2 = A.receiveFromOriginator(db, { date: "2026-02-01", fromId: ven.id, items: [{ docId: d1.id, rev: "B", purpose: "IFA", reply: { answersCrsIds: [cA[0].id] } }] });
  return { E, M, S: E.ui.sheets, db, d1, d2, cA, cB, rpl: r2.replySheets[0] };
}

test("sheets: comment sheet rows, newest first, with 'answered by' and the open rule", () => {
  const t = world();
  const rows = t.S.crsRows(t.db, {});
  assert.deepStrictEqual(plain(rows.map((r) => [r.number, r.docNo, r.rev, r.reviewer, r.result, r.answeredBy, r.open])), [
    ["CRS-0003", "D-1", "A", "B", "RJ", "", true],
    ["CRS-0002", "D-2", "A", "A", "AP", "", false],
    ["CRS-0001", "D-1", "A", "A", "AN", "RPL-0001", false]
  ]);
  assert.equal(rows[0].reviewerName, "Client");
  assert.deepStrictEqual(plain(t.S.crsRows(t.db, { openOnly: true }).map((r) => r.number)), ["CRS-0003"]);
});

test("sheets: reply sheet rows show the new revision and the comment sheets answered", () => {
  const t = world();
  const rows = t.S.rplRows(t.db);
  assert.deepStrictEqual(plain(rows.map((r) => [r.number, r.date, r.docNo, r.rev, r.answers])), [["RPL-0001", "2026-02-01", "D-1", "B", "CRS-0001"]]);
});

test("sheets: approving codes follow the settings list (a result switched to 'approves' is no longer open)", () => {
  const t = world();
  t.db.settings.lists.reviewResult.find((r) => r.code === "RJ").approves = true;
  assert.deepStrictEqual(plain(t.S.crsRows(t.db, { openOnly: true })), []);
});

test("sheets: crsPatch/rplPatch check the edit before it is committed", () => {
  const t = world();
  assert.deepStrictEqual(plain(t.S.crsPatch(t.db, { date: "2026-01-22", result: "AP", file: " files/c.pdf " })), { date: "2026-01-22", result: "AP", file: "files/c.pdf" });
  assert.deepStrictEqual(plain(t.S.crsPatch(t.db, { date: "2026-01-22", result: "AP", file: "" })), { date: "2026-01-22", result: "AP", file: null });
  let msg = ""; try { t.S.crsPatch(t.db, { date: "2026-02-30", result: "AP" }); } catch (e) { msg = e.message; }
  assert.equal(msg, "Date '2026-02-30' is not a valid date");
  assert.throws(() => t.S.crsPatch(t.db, { date: "2026-01-22", result: "ZZ" }), /not in the review result list/);
  assert.deepStrictEqual(plain(t.S.rplPatch({ date: "2026-02-02", file: "" })), { date: "2026-02-02", file: null });
  // the patch goes through the model unchanged
  t.M.update(t.db, "commentSheets", t.cB[0].id, t.S.crsPatch(t.db, { date: "2026-01-22", result: "AP", file: "" }));
  assert.equal(t.db.commentSheets.find((c) => c.id === t.cB[0].id).result, "AP");
});

test("sheets: delete is record.remove and save is record.update with the previous values as base", () => {
  const t = world();
  const calls = [];
  t.E.app = { state: { db: t.db }, op(name, args) { calls.push([name, plain(args)]); return { result: null, saved: Promise.resolve(true) }; } };
  const crs = t.cA[0];
  t.S.removeSheet("commentSheets", crs);
  t.S.saveSheet("commentSheets", crs, { date: "2026-01-22", result: "AP" });
  assert.deepStrictEqual(calls, [
    ["record.remove", { coll: "commentSheets", id: crs.id }],
    ["record.update", { coll: "commentSheets", id: crs.id, patch: { date: "2026-01-22", result: "AP" }, base: { date: "2026-01-20", result: "AN" } }]
  ]);
});
