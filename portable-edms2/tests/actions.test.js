const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js"];
function fresh() {
  const E = load(FILES);
  const db = E.model.createEmptyDb("P");
  const ven = E.model.add(db, "parties", { name: "Vendor Alpha", kind: "originator" });
  const d1 = E.model.add(db, "documents", { docNo: "DOC-001", originatorId: ven.id, targetFinal: "AFC" });
  const d2 = E.model.add(db, "documents", { docNo: "DOC-002", originatorId: ven.id, targetFinal: "AFD" });
  return { E, M: E.model, A: E.actions, N: E.numbering, db, ven, d1, d2 };
}
function code(fn) { try { fn(); } catch (e) { return e.code; } return "no throw"; }
function receive2(t, date) {
  return t.A.receiveFromOriginator(t.db, {
    date: date || "2026-11-01", fromId: t.ven.id,
    items: [{ docId: t.d1.id, rev: "A", purpose: "IFR" }, { docId: t.d2.id, rev: "A", purpose: "IFA" }]
  });
}

test("nextNumber: first, max+1, ignores non-matching", () => {
  const t = fresh();
  assert.equal(t.N.nextNumber(t.db, "trOut"), "TR-OUT-0001");
  const r = receive2(t);
  t.M.add(t.db, "transmittals", { number: "TR-OUT-0009", direction: "out", date: "2026-11-02", toId: "p_A", items: [{ docId: t.d1.id, revId: r.revisions[0].id }] });
  t.M.add(t.db, "transmittals", { number: "MANUAL-7", direction: "out", date: "2026-11-02", toId: "p_A", items: [{ docId: t.d1.id, revId: r.revisions[0].id }] });
  assert.equal(t.N.nextNumber(t.db, "trOut"), "TR-OUT-0010");
  assert.equal(t.N.nextNumber(t.db, "trOut", ["TR-OUT-0010"]), "TR-OUT-0011");
  assert.equal(t.N.nextNumber(t.db, "crs"), "CRS-0001");
});

test("receiveFromOriginator: one TR in, revisions linked to it", () => {
  const t = fresh();
  const r = receive2(t);
  assert.equal(r.tr.direction, "in");
  assert.equal(r.tr.number, "TR-IN-0001");
  assert.equal(r.tr.items.length, 2);
  assert.equal(r.tr.toId, "p_CTRL");
  assert.equal(r.tr.fromId, t.ven.id);
  assert.equal(r.revisions.length, 2);
  assert.ok(r.revisions.every(v => v.trInId === r.tr.id && v.date === "2026-11-01"));
  assert.deepStrictEqual(plain(r.tr.items.map(i => i.revId)), plain(r.revisions.map(v => v.id)));
  assert.deepStrictEqual(plain(r.replySheets), []);
  assert.equal(t.db.transmittals.length, 1);
});

test("receiveFromOriginator: one db:changed event per action", () => {
  const t = fresh();
  let n = 0; t.E.bus.on("db:changed", () => n++);
  receive2(t);
  assert.equal(n, 1);
});

test("sendToReviewers: one TR per reviewer, sequential numbers", () => {
  const t = fresh();
  const r = receive2(t);
  const items = r.revisions.map(v => ({ docId: v.docId, revId: v.id }));
  const trs = t.A.sendToReviewers(t.db, { reviewers: ["A", "B"], date: "2026-11-02", purpose: "IFR", items });
  assert.deepStrictEqual(plain(trs.map(x => x.number)), ["TR-OUT-0001", "TR-OUT-0002"]);
  assert.deepStrictEqual(plain(trs.map(x => x.toId)), ["p_A", "p_B"]);
  assert.ok(trs.every(x => x.direction === "out" && x.fromId === "p_CTRL" && x.items.length === 2));
});

test("sendToReviewers: disabled reviewer throws REVIEWER_DISABLED, nothing added", () => {
  const t = fresh();
  const r = receive2(t);
  t.M.setReviewerEnabled(t.db, "B", false);
  const before = t.db.transmittals.length;
  assert.equal(code(() => t.A.sendToReviewers(t.db, { reviewers: ["A", "B"], date: "2026-11-02", items: [{ docId: t.d1.id, revId: r.revisions[0].id }] })), "REVIEWER_DISABLED");
  assert.equal(t.db.transmittals.length, before);
});

test("receiveFromReviewer: bad result throws BAD_RESULT atomically", () => {
  const t = fresh();
  const r = receive2(t);
  const before = t.db.transmittals.length;
  assert.equal(code(() => t.A.receiveFromReviewer(t.db, {
    reviewer: "A", date: "2026-11-10",
    items: [{ docId: t.d1.id, revId: r.revisions[0].id, result: "AP" }, { docId: t.d2.id, revId: r.revisions[1].id, result: "XX" }]
  })), "BAD_RESULT");
  assert.equal(t.db.transmittals.length, before);
  assert.equal(t.db.commentSheets.length, 0);
});

test("receiveFromReviewer: TR in from reviewer + numbered comment sheets", () => {
  const t = fresh();
  const r = receive2(t);
  const out = t.A.receiveFromReviewer(t.db, {
    reviewer: "B", date: "2026-11-10",
    items: [{ docId: t.d1.id, revId: r.revisions[0].id, result: "AN" }, { docId: t.d2.id, revId: r.revisions[1].id, result: "AP", crsNumber: "CL-CRS-77" }]
  });
  assert.equal(out.tr.direction, "in");
  assert.equal(out.tr.fromId, "p_B");
  assert.equal(out.tr.number, "TR-IN-0002");
  assert.deepStrictEqual(plain(out.commentSheets.map(c => [c.number, c.reviewer, c.result, c.trId === out.tr.id])),
    [["CRS-0001", "B", "AN", true], ["CL-CRS-77", "B", "AP", true]]);
});

test("receiveFromOriginator with reply creates RPL linked to the new revision", () => {
  const t = fresh();
  const r = receive2(t);
  const c = t.A.receiveFromReviewer(t.db, { reviewer: "A", date: "2026-11-10", items: [{ docId: t.d1.id, revId: r.revisions[0].id, result: "RJ" }] });
  const crs = c.commentSheets[0];
  t.A.forwardToOriginator(t.db, { toId: t.ven.id, date: "2026-11-11", items: [{ docId: t.d1.id, revId: r.revisions[0].id }] });
  const r2 = t.A.receiveFromOriginator(t.db, {
    date: "2026-11-20", fromId: t.ven.id,
    items: [{ docId: t.d1.id, rev: "B", purpose: "IFA", reply: { answersCrsIds: [crs.id] } }]
  });
  assert.equal(r2.replySheets.length, 1);
  const rpl = r2.replySheets[0];
  assert.equal(rpl.number, "RPL-0001");
  assert.equal(rpl.revId, r2.revisions[0].id);
  assert.equal(rpl.trId, r2.tr.id);
  assert.deepStrictEqual(plain(rpl.answersCrsIds), [crs.id]);
});

test("receiveFromOriginator: duplicate rev rolls back everything", () => {
  const t = fresh();
  receive2(t);
  const counts = () => [t.db.transmittals.length, t.db.revisions.length, t.db.replySheets.length];
  const before = counts();
  assert.equal(code(() => t.A.receiveFromOriginator(t.db, {
    date: "2026-11-20", fromId: t.ven.id,
    items: [{ docId: t.d2.id, rev: "B", purpose: "IFA" }, { docId: t.d1.id, rev: "a", purpose: "IFA" }]
  })), "DUPLICATE");
  assert.deepStrictEqual(counts(), before);
  assert.equal(code(() => t.A.receiveFromOriginator(t.db, { date: "2026-11-20", fromId: t.ven.id, items: [{ docId: t.d1.id, rev: "C" }] })), "REQUIRED");
});

test("forwardToOriginator and addRevisionOnly", () => {
  const t = fresh();
  const r = receive2(t);
  const tr = t.A.forwardToOriginator(t.db, { toId: t.ven.id, date: "2026-11-12", items: [{ docId: t.d1.id, revId: r.revisions[0].id }] });
  assert.equal(tr.direction, "out");
  assert.equal(tr.number, "TR-OUT-0001");
  assert.equal(tr.toId, t.ven.id);
  const rev = t.A.addRevisionOnly(t.db, { docId: t.d1.id, rev: "B", purpose: "IFA", date: "2026-11-13" });
  assert.equal(rev.trInId, null);
  assert.equal(code(() => t.A.forwardToOriginator(t.db, { date: "2026-11-12", items: [{ docId: t.d1.id, revId: r.revisions[0].id }] })), "REQUIRED");
});

test("sendToReviewers: numbers per reviewer can be given (the form's editable numbers); blanks are automatic", () => {
  const t = fresh();
  const r = receive2(t);
  const items = [{ docId: t.d1.id, revId: r.revisions[0].id }];
  const trs = t.A.sendToReviewers(t.db, { reviewers: ["A", "B"], date: "2026-11-02", items, numbers: { A: "TR-OUT-0050", B: " " } });
  assert.deepStrictEqual(plain(trs.map((x) => x.number)), ["TR-OUT-0050", "TR-OUT-0051"]);
  const before = t.db.transmittals.length;
  assert.equal(code(() => t.A.sendToReviewers(t.db, { reviewers: ["A", "B"], date: "2026-11-03", items, numbers: { A: "TR-OUT-0060", B: "tr-out-0050" } })), "DUPLICATE");
  assert.equal(t.db.transmittals.length, before, "nothing added when one number is taken");
});
