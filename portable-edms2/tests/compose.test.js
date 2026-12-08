// ui/compose.js (the vendor's transmittal) and ui/additions.js (the addition request): pure parts.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/journal.js", "core/actions.js", "core/status.js",
  "core/query.js", "core/progress.js", "core/roles.js", "core/scope.js", "io/csv.js", "io/import.js", "io/export.js", "core/ops.js", "ui/dom.js", "ui/shell.js", "ui/register.js", "ui/doc-panel.js", "ui/transmittals.js", "ui/sheets.js",
  "ui/progress-view.js", "ui/dashboard.js", "ui/compose.js", "ui/additions.js"];

const VENDOR1 = { id: "u6", username: "vendor1", role: "vendor", partyId: "p_V1" };
const DCC = { id: "u2", username: "dcc1", role: "dcc", partyId: "p_CTRL" };

function fixture() {
  const E = load(FILES);
  const M = E.model, A = E.actions;
  const db = M.createEmptyDb("P");
  M.add(db, "parties", { id: "p_V1", name: "Alpha Vendor", kind: "originator", code: "V1" });
  const doc = (no, ven) => M.add(db, "documents", { docNo: no, title: "Title " + no, targetFinal: "AFC", originatorId: ven || "p_V1", createdAt: "2026-01-01" });
  const d1 = doc("V1-001"), d2 = doc("V1-002"), d3 = doc("V1-003"), d4 = doc("V1-004"), mine = doc("A-001", "p_A");
  // d1: revise after A CM and B CM, both forwarded; a later A sheet was not forwarded (made up:
  // the vendor never saw it). d2 under review. d3 closed (forwarded). d4 not issued.
  const r1 = A.receiveFromOriginator(db, { date: "2026-02-01", fromId: "p_V1", items: [{ docId: d1.id, rev: "B", purpose: "IFR" }] }).revisions[0];
  A.sendToReviewers(db, { reviewers: ["A", "B"], date: "2026-02-02", items: [{ docId: d1.id, revId: r1.id }] });
  const back = A.receiveFromReviewer(db, { reviewer: "A", date: "2026-02-03", items: [{ docId: d1.id, revId: r1.id, result: "CM" }] });
  const backB = A.receiveFromReviewer(db, { reviewer: "B", date: "2026-02-03", items: [{ docId: d1.id, revId: r1.id, result: "CM" }] });
  const fwd = A.forwardToOriginator(db, { date: "2026-02-04", toId: "p_V1", items: [{ docId: d1.id, revId: r1.id }] });
  const crsA = back.commentSheets[0], crsB = backB.commentSheets[0];
  M.update(db, "commentSheets", crsA.id, { forwardedTrId: fwd.id });
  M.update(db, "commentSheets", crsB.id, { forwardedTrId: fwd.id });
  const hidden = M.add(db, "commentSheets", { number: "CRS-0099", docId: d1.id, revId: r1.id, reviewer: "A", date: "2026-02-05", result: "CM", file: null, forwardedTrId: null });
  const r2 = A.receiveFromOriginator(db, { date: "2026-02-01", fromId: "p_V1", items: [{ docId: d2.id, rev: "0", purpose: "IFR" }] }).revisions[0];
  A.sendToReviewers(db, { reviewers: ["A"], date: "2026-02-02", items: [{ docId: d2.id, revId: r2.id }] });
  const r3 = A.receiveFromOriginator(db, { date: "2026-01-01", fromId: "p_V1", items: [{ docId: d3.id, rev: "0", purpose: "AFC" }] }).revisions[0];
  A.sendToReviewers(db, { reviewers: ["A", "B"], date: "2026-01-02", items: [{ docId: d3.id, revId: r3.id }] });
  const ap = [A.receiveFromReviewer(db, { reviewer: "A", date: "2026-01-03", items: [{ docId: d3.id, revId: r3.id, result: "AP" }] }),
    A.receiveFromReviewer(db, { reviewer: "B", date: "2026-01-03", items: [{ docId: d3.id, revId: r3.id, result: "AP" }] })];
  const fwd3 = A.forwardToOriginator(db, { date: "2026-01-04", toId: "p_V1", items: [{ docId: d3.id, revId: r3.id }] });
  ap.forEach((x) => M.update(db, "commentSheets", x.commentSheets[0].id, { forwardedTrId: fwd3.id }));
  return { E, M, db, d1, d2, d3, d4, mine, crsA, crsB, hidden };
}

const pdf = (name) => ({ name, size: 10, fake: true });

test("compose: suggested revision after B is C, after 0 is 1, none is A", () => {
  const { E } = fixture();
  const C = E.ui.compose;
  assert.equal(C.suggestRev({ rev: "B" }), "C");
  assert.equal(C.suggestRev({ rev: "0" }), "1");
  assert.equal(C.suggestRev(null), "A");
});

test("compose: buildSubmitArgs numbers the uploads f1.. in order (files, reply file, then the cover)", () => {
  const { E, d1, d4, crsA } = fixture();
  const a = pdf("a.pdf"), b = pdf("b.dwg"), rpl = pdf("reply.pdf"), c = pdf("c.pdf"), cover = pdf("cover.pdf");
  const out = E.ui.compose.buildSubmitArgs({
    items: [
      { docId: d1.id, docNo: "V1-001", rev: " C ", purpose: "IFA", files: [a, b], reply: { on: true, answersCrsIds: [crsA.id], file: rpl } },
      { docId: d4.id, docNo: "V1-004", rev: "A", purpose: "IFR", files: [c], reply: { on: false, answersCrsIds: [], file: null } }
    ],
    cover, notes: "Please review"
  });
  assert.deepStrictEqual(plain(out.args), {
    items: [
      { docId: d1.id, rev: "C", purpose: "IFA", files: [{ upload: "f1" }, { upload: "f2" }], reply: { answersCrsIds: [crsA.id], file: { upload: "f3" } } },
      { docId: d4.id, rev: "A", purpose: "IFR", files: [{ upload: "f4" }] }
    ],
    file: { upload: "f5" }, notes: "Please review"
  });
  assert.deepStrictEqual(Object.keys(out.files), ["f1", "f2", "f3", "f4", "f5"]);
  assert.strictEqual(out.files.f1, a);
  assert.strictEqual(out.files.f3, rpl);
  assert.strictEqual(out.files.f5, cover);

  const noCover = E.ui.compose.buildSubmitArgs({ items: [{ docId: d4.id, docNo: "V1-004", rev: "A", purpose: "IFR", files: [c] }], cover: null, notes: "" });
  assert.equal(plain(noCover.args).file, null);
  assert.deepStrictEqual(Object.keys(noCover.files), ["f1"]);
});

test("compose: buildSubmitArgs refuses what the server would", () => {
  const { E, d1, d4 } = fixture();
  const C = E.ui.compose;
  const msg = (f) => { try { C.buildSubmitArgs(f); return null; } catch (e) { return e.message; } };
  assert.equal(msg({ items: [] }), "Add at least one document");
  assert.equal(msg({ items: [{ docId: d4.id, docNo: "V1-004", rev: "A", purpose: "IFR", files: [] }] }), "Add at least one file for V1-004");
  assert.equal(msg({ items: [{ docId: d4.id, docNo: "V1-004", rev: "  ", purpose: "IFR", files: [pdf("x.pdf")] }] }), "Enter the revision for V1-004");
  // Spec 6: the reply sheet "can carry its own file": without one it is sent with file null.
  const noFile = C.buildSubmitArgs({ items: [{ docId: d1.id, docNo: "V1-001", rev: "C", purpose: "IFR", files: [pdf("x.pdf")], reply: { on: true, answersCrsIds: ["c1"], file: null } }] });
  assert.deepStrictEqual(plain(noFile.args.items[0].reply), { answersCrsIds: ["c1"], file: null });
  assert.deepStrictEqual(Object.keys(noFile.files), ["f1"]);
});

test("compose: the documents a vendor can submit and the comment sheets a reply answers by default", () => {
  const { E, db, d1, crsA, crsB, hidden } = fixture();
  const C = E.ui.compose;
  const v = E.scope.forUser(db, VENDOR1);
  assert.equal(E.status.of(db, d1.id, "2026-02-10").state, "REVISE");
  // Revise and not issued: yes; under review: no; closed: yes (a re-issue); another party's: never.
  assert.deepStrictEqual(plain(C.submittable(v, VENDOR1, "2026-02-10").map((r) => r.docNo)), ["V1-001", "V1-003", "V1-004"]);
  assert.deepStrictEqual(plain(C.submittable(db, VENDOR1, "2026-02-10").map((r) => r.docNo)), ["V1-001", "V1-003", "V1-004"]);
  // The latest forwarded sheet of each reviewer: A's later sheet never reached the vendor.
  assert.ok(hidden.id);
  assert.deepStrictEqual(plain(C.defaultAnswers(db, d1.id)), [crsA.id, crsB.id]);
  assert.deepStrictEqual(plain(C.defaultAnswers(v, d1.id)), [crsA.id, crsB.id]);
});

test("additions: docNo and title required; a docNo already in the register; man-hours a number", () => {
  const { E, db } = fixture();
  const v = E.scope.forUser(db, VENDOR1);
  const AD = E.ui.additions;
  assert.equal(AD.validate(v, { docNo: " ", title: "x" }), "Enter the document number");
  assert.equal(AD.validate(v, { docNo: "V1-NEW", title: "" }), "Enter the title");
  assert.equal(AD.validate(v, { docNo: "v1-002", title: "x" }), "Document v1-002 is already in the register");
  assert.equal(AD.validate(v, { docNo: "V1-NEW", title: "x", manHours: "-3" }), "Man-hours must be a number of 0 or more");
  assert.equal(AD.validate(v, { docNo: "V1-NEW", title: "x", manHours: "abc" }), "Man-hours must be a number of 0 or more");
  assert.equal(AD.validate(v, { docNo: "V1-NEW", title: "x", manHours: "12.5" }), null);
  assert.deepStrictEqual(plain(AD.buildArgs({ docNo: " V1-NEW ", title: " New ", docClass: "", targetFinal: "AFC", manHours: "12.5", custom: { Package: "P1" } }, " because ")), {
    fields: { docNo: "V1-NEW", title: "New", docClass: null, targetFinal: "AFC", manHours: 12.5, custom: { Package: "P1" } },
    reason: "because"
  });
  assert.equal(plain(AD.buildArgs({ docNo: "X", title: "Y", manHours: "" }, "")).fields.manHours, null);
});

test("additions: the op takes the built args (a vendor's request is created pending)", () => {
  const { E, db } = fixture();
  const args = E.ui.additions.buildArgs({ docNo: "V1-NEW", title: "New pump", targetFinal: "AFC", manHours: "8" }, "Missing from the MDL");
  const ar = E.ops.run(db, VENDOR1, "requestAddition", args, { today: "2026-02-10" });
  assert.deepStrictEqual(plain([ar.state, ar.partyId, ar.fields.docNo, ar.fields.manHours, ar.reason]), ["pending", "p_V1", "V1-NEW", 8, "Missing from the MDL"]);
});

test("additions: the DCC approves with the fields as edited, or rejects with a reason", () => {
  const { E, db } = fixture();
  const AD = E.ui.additions;
  const ar = E.ops.run(db, VENDOR1, "requestAddition", AD.buildArgs({ docNo: "V1-NEW", title: "New pump", targetFinal: "AFC", manHours: "8" }, "Missing"), { today: "2026-02-10" });
  assert.deepStrictEqual(plain(AD.approveArgs(ar, { docNo: " V1-NEW2 ", title: "Pump", targetFinal: "AFC", manHours: "6", custom: {} })),
    { id: ar.id, approve: true, fields: { docNo: "V1-NEW2", title: "Pump", docClass: null, targetFinal: "AFC", manHours: 6, custom: {} } });
  assert.deepStrictEqual(plain(AD.rejectArgs(ar, "  duplicate ")), { id: ar.id, approve: false, reason: "duplicate" });
  const out = E.ops.run(db, DCC, "decideAddition", AD.approveArgs(ar, { docNo: "V1-NEW2", title: "Pump", targetFinal: "AFC", manHours: "6", custom: {} }), { today: "2026-02-11" });
  assert.deepStrictEqual(plain([out.request.state, out.document.docNo, out.document.manHours, out.document.originatorId]), ["approved", "V1-NEW2", 6, "p_V1"]);
});

const AGENT = { id: "u3", username: "agent1", role: "agent", partyId: "p_A" };
const CLIENT = { id: "u4", username: "client1", role: "client", partyId: "p_B" };

test("return: buildReturnArgs needs a result, and a comment sheet file unless the result approves", () => {
  const { E, db, d1, d2 } = fixture();
  const C = E.ui.compose, list = db.settings.lists.reviewResult;
  const msg = (f) => { try { C.buildReturnArgs(f, list); return null; } catch (e) { return e.message; } };
  const item = (o) => Object.assign({ docId: d2.id, docNo: "V1-002", revId: "r2", result: "CM", file: null, note: "" }, o);
  assert.equal(msg({ items: [] }), "Add at least one document");
  assert.equal(msg({ items: [item({ result: "" })] }), "Choose the result for V1-002");
  assert.equal(msg({ items: [item({ result: "CM" })] }), "Add the comment sheet file for V1-002");
  assert.equal(msg({ items: [item({ result: "RJ" })] }), "Add the comment sheet file for V1-002");
  // AP approves: no file needed.
  const ok = C.buildReturnArgs({ items: [item({ result: "AP", note: " fine " })], notes: "n" }, list);
  assert.deepStrictEqual(plain(ok), { args: { items: [{ docId: d2.id, revId: "r2", result: "AP", file: null, note: "fine" }], file: null, notes: "n" }, files: {} });
  // Uploads f1.. in document order, the cover last.
  const a = pdf("a.pdf"), b = pdf("b.pdf"), cover = pdf("cover.pdf");
  const out = C.buildReturnArgs({ items: [item({ file: a }), item({ docId: d1.id, docNo: "V1-001", revId: "r1", result: "AN", file: b })], cover }, list);
  assert.deepStrictEqual(plain(out.args.items.map((x) => x.file)), [{ upload: "f1" }, { upload: "f2" }]);
  assert.deepStrictEqual(plain(out.args.file), { upload: "f3" });
  assert.deepStrictEqual(Object.keys(out.files), ["f1", "f2", "f3"]);
  assert.equal(out.files.f3, cover);
});

test("return: the documents waiting for this reviewer (latest revision sent to it, no sheet yet); the op takes the built args", () => {
  const { E, db, d2 } = fixture();
  const C = E.ui.compose;
  // d2 went to A only; d1 and d3 were answered; A-001 is not issued.
  assert.deepStrictEqual(plain(C.reviewable(db, AGENT, "2026-02-10").map((r) => [r.docNo, r.rev, r.sentDate, r.days])), [["V1-002", "0", "2026-02-02", 8]]);
  assert.deepStrictEqual(plain(C.reviewable(db, CLIENT, "2026-02-10")), []);
  assert.deepStrictEqual(plain(C.reviewable(db, VENDOR1, "2026-02-10")), [], "a vendor reviews nothing");
  const row = C.reviewable(db, AGENT, "2026-02-10")[0];
  const built = C.buildReturnArgs({ items: [{ docId: row.docId, docNo: row.docNo, revId: row.revId, result: "AP", file: null, note: "ok" }] }, db.settings.lists.reviewResult);
  const res = E.ops.run(db, AGENT, "returnComments", built.args, { today: "2026-02-10" });
  assert.deepStrictEqual(plain([res.commentSheets.length, res.commentSheets[0].result, res.commentSheets[0].note]), [1, "AP", "ok"]);
  assert.deepStrictEqual(plain(C.reviewable(db, AGENT, "2026-02-10")), [], "answered: no longer waiting");
  assert.equal(E.status.of(db, d2.id, "2026-02-10").reviewers.A.result, "AP");
});
