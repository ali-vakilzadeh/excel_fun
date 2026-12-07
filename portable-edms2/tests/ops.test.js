const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/journal.js", "core/status.js", "core/roles.js", "core/scope.js", "core/actions.js", "core/ops.js"];

const U = {
  admin: { id: "u0", username: "admin1", role: "sysadmin", partyId: "" },
  dcc: { id: "u1", username: "dcc1", role: "dcc", partyId: "p_CTRL" },
  viewer: { id: "u2", username: "viewer", role: "viewer", partyId: "" },
  agent: { id: "u3", username: "agent", role: "agent", partyId: "p_A" },
  client: { id: "u4", username: "client", role: "client", partyId: "p_B" },
  vendor1: { id: "u6", username: "vendor1", role: "vendor", partyId: "p_V1" },
  vendor2: { id: "u7", username: "vendor2", role: "vendor", partyId: "p_V2" }
};
const TODAY = "2026-03-10";
const CTX = { today: TODAY };
const F = (n) => ({ path: "V1/" + n, name: n, size: 10 });

function fixture() {
  const E = load(FILES);
  const M = E.model, A = E.actions;
  const db = M.createEmptyDb("P");
  M.add(db, "parties", { id: "p_V1", name: "Vendor One", kind: "originator", code: "V1" });
  M.add(db, "parties", { id: "p_V2", name: "Vendor Two", kind: "originator", code: "V2" });
  const doc = (no, ven) => M.add(db, "documents", { docNo: no, title: no + " title", targetFinal: "AFC", originatorId: ven, createdAt: "2026-01-01" });
  const d = { new1: doc("V1-NEW", "p_V1"), v2: doc("V2-001", "p_V2"), ag: doc("AG-001", "p_A") };
  const recv = (x, ven, date, rev, purpose) => A.receiveFromOriginator(db, { date, fromId: ven, items: [{ docId: x.id, rev: rev || "A", purpose: purpose || "IFR" }] }).revisions[0];
  // V1-CTRL: received, not forwarded (With controller). V1-REV: with A and B (Under review).
  d.ctrl = doc("V1-CTRL", "p_V1"); recv(d.ctrl, "p_V1", "2026-02-01");
  d.rev = doc("V1-REV", "p_V1"); const rRev = recv(d.rev, "p_V1", "2026-02-01");
  A.sendToReviewers(db, { reviewers: ["A", "B"], date: "2026-02-02", items: [{ docId: d.rev.id, revId: rRev.id }] });
  // V1-CM: A and B commented (Revise; ball with originator).
  d.cm = doc("V1-CM", "p_V1"); const rCm = recv(d.cm, "p_V1", "2026-02-01");
  A.sendToReviewers(db, { reviewers: ["A", "B"], date: "2026-02-02", items: [{ docId: d.cm.id, revId: rCm.id }] });
  const back = A.receiveFromReviewer(db, { reviewer: "A", date: "2026-02-04", items: [{ docId: d.cm.id, revId: rCm.id, result: "CM" }] });
  A.receiveFromReviewer(db, { reviewer: "B", date: "2026-02-04", items: [{ docId: d.cm.id, revId: rCm.id, result: "CM" }] });
  const crsCmA = back.commentSheets[0];
  // V1-AFC: closed (both approved AFC).
  d.afc = doc("V1-AFC", "p_V1"); const rAfc = recv(d.afc, "p_V1", "2026-02-01", "0", "AFC");
  A.sendToReviewers(db, { reviewers: ["A", "B"], date: "2026-02-02", items: [{ docId: d.afc.id, revId: rAfc.id }] });
  ["A", "B"].forEach((k) => A.receiveFromReviewer(db, { reviewer: k, date: "2026-02-04", items: [{ docId: d.afc.id, revId: rAfc.id, result: "AP" }] }));
  // AG-001 (the agent's own): sent to B only.
  const rAg = recv(d.ag, "p_A", "2026-02-01");
  A.sendToReviewers(db, { reviewers: ["B"], date: "2026-02-02", items: [{ docId: d.ag.id, revId: rAg.id }] });
  return { E, M, A, O: E.ops, db, d, rRev, rCm, rAfc, rAg, crsCmA };
}
function throwsCode(fn, code, status, msgPart) {
  let e = null;
  try { fn(); } catch (x) { e = x; }
  assert.ok(e, "expected " + code);
  assert.equal(e.code, code, e.message);
  if (status !== undefined) assert.equal(e.status, status);
  if (msgPart) assert.ok(e.message.includes(msgPart), e.message);
  return e;
}
const submitArgs = (docId, extra) => Object.assign({ items: [{ docId, rev: "B", purpose: "IFA", files: [F("main.pdf")] }] }, extra || {});

test("registry: names, allowed, needsUpload; unknown op and wrong role", () => {
  const { O, db } = fixture();
  ["submit", "requestAddition", "returnComments"].forEach((n) => assert.ok(O.names().includes(n), n));
  assert.equal(O.allowed(U.viewer, "submit"), false);
  assert.equal(O.allowed(U.vendor1, "submit"), true);
  assert.equal(O.allowed(U.agent, "submit"), true);
  assert.equal(O.allowed(U.client, "submit"), false);
  assert.equal(O.allowed(U.vendor1, "forwardToReviewers"), false);
  assert.equal(O.allowed(U.client, "returnComments"), true);
  assert.equal(O.allowed(U.vendor1, "returnComments"), false);
  assert.equal(O.allowed(null, "submit"), false);
  assert.equal(O.needsUpload("submit"), true);
  assert.equal(O.needsUpload("returnComments"), true);
  assert.equal(O.needsUpload("requestAddition"), false);
  throwsCode(() => O.run(db, U.viewer, "submit", {}, CTX), "FORBIDDEN", 403);
  throwsCode(() => O.run(db, U.vendor1, "noSuchOp", {}, CTX), "NOT_FOUND", 404);
});

test("submit: own document awaiting the originator; server date, number and sender", () => {
  const { O, db, d } = fixture();
  const before = db.transmittals.length;
  const res = O.run(db, U.vendor1, "submit", submitArgs(d.new1.id, { date: "2020-01-01", fromId: "p_V2", number: "TR-IN-9999", notes: "cover", file: F("cover.pdf") }), CTX);
  assert.equal(db.transmittals.length, before + 1);
  const tr = plain(res.tr);
  assert.deepStrictEqual([tr.fromId, tr.toId, tr.date, tr.direction, tr.notes, tr.file], ["p_V1", "p_CTRL", TODAY, "in", "cover", "V1/cover.pdf"]);
  assert.notEqual(tr.number, "TR-IN-9999");
  const rev = plain(res.revisions[0]);
  assert.deepStrictEqual([rev.docId, rev.rev, rev.purpose, rev.date, rev.trInId], [d.new1.id, "B", "IFA", TODAY, tr.id]);
  assert.deepStrictEqual(rev.files, [F("main.pdf")]);
  throwsCode(() => O.run(db, U.vendor1, "submit", Object.assign(submitArgs(d.new1.id), { items: [{ docId: d.new1.id, rev: "C", purpose: "IFA", files: [F("c.pdf")] }] }), CTX), "BAD_STATE", 409, "V1-NEW is with the controller");
});

test("submit: state and ownership checks", () => {
  const { O, E, db, d } = fixture();
  throwsCode(() => O.run(db, U.vendor1, "submit", submitArgs(d.v2.id), CTX), "FORBIDDEN", 403);
  throwsCode(() => O.run(db, U.agent, "submit", submitArgs(d.new1.id), CTX), "FORBIDDEN", 403);
  throwsCode(() => O.run(db, { role: "vendor", partyId: "" }, "submit", submitArgs(d.new1.id), CTX), "FORBIDDEN", 403);
  throwsCode(() => O.run(db, U.vendor1, "submit", submitArgs("doc_missing"), CTX), "NOT_FOUND", 404);
  throwsCode(() => O.run(db, U.vendor1, "submit", submitArgs(d.ctrl.id), CTX), "BAD_STATE", 409, "is with the controller");
  throwsCode(() => O.run(db, U.vendor1, "submit", submitArgs(d.rev.id), CTX), "BAD_STATE", 409, "is under review");
  assert.equal(E.status.of(db, d.cm.id, TODAY).state, "REVISE");
  O.run(db, U.vendor1, "submit", submitArgs(d.cm.id), CTX);
  assert.equal(E.status.of(db, d.afc.id, TODAY).state, "CLOSED");
  O.run(db, U.vendor1, "submit", submitArgs(d.afc.id), CTX);
  // The re-issue now waits for the controller: no second re-issue on top of it.
  throwsCode(() => O.run(db, U.vendor1, "submit", Object.assign(submitArgs(d.afc.id), { items: [{ docId: d.afc.id, rev: "1", purpose: "AFC", files: [F("x.pdf")] }] }), CTX), "BAD_STATE", 409, "is with the controller");
  // The agent submits its own documents.
  const ag = fixture();
  ag.E.model.add(ag.db, "documents", { id: "doc_ag2", docNo: "AG-002", title: "t", targetFinal: "AFC", originatorId: "p_A", createdAt: "2026-01-01" });
  assert.equal(plain(ag.O.run(ag.db, U.agent, "submit", submitArgs("doc_ag2"), CTX)).tr.fromId, "p_A");
});

test("submit: item checks", () => {
  const { O, db, d } = fixture();
  const n = JSON.stringify(db);
  throwsCode(() => O.run(db, U.vendor1, "submit", { items: [{ docId: d.new1.id, rev: "B", purpose: "IFA", files: [] }] }, CTX), "REQUIRED", 400);
  throwsCode(() => O.run(db, U.vendor1, "submit", { items: [{ docId: d.new1.id, rev: "B", purpose: "IFA" }] }, CTX), "REQUIRED", 400);
  throwsCode(() => O.run(db, U.vendor1, "submit", { items: [] }, CTX), "REQUIRED", 400);
  throwsCode(() => O.run(db, U.vendor1, "submit", { items: [{ docId: d.new1.id, rev: "B", purpose: "IFA", files: [{ upload: "f1" }] }] }, CTX), "BAD_FILE", 400);
  throwsCode(() => O.run(db, U.vendor1, "submit", { items: [{ docId: d.new1.id, rev: "B", purpose: "IFA", files: [F("a.pdf")] }, { docId: d.new1.id, rev: "C", purpose: "IFA", files: [F("b.pdf")] }] }, CTX), "BAD_VALUE", 400, "twice");
  assert.equal(JSON.stringify(db), n, "a refused submit changes nothing");
});

test("submit: a reply sheet answers forwarded comment sheets only", () => {
  const { O, M, A, db, d, crsCmA } = fixture();
  const reply = { answersCrsIds: [crsCmA.id], file: F("reply.pdf") };
  const args = { items: [{ docId: d.cm.id, rev: "B", purpose: "IFA", files: [F("b.pdf")], reply }] };
  throwsCode(() => O.run(db, U.vendor1, "submit", args, CTX), "BAD_REF", 400);
  const fwd = A.forwardToOriginator(db, { date: "2026-02-05", toId: "p_V1", items: [{ docId: d.cm.id, revId: crsCmA.revId }] });
  M.update(db, "commentSheets", crsCmA.id, { forwardedTrId: fwd.id });
  const res = plain(O.run(db, U.vendor1, "submit", args, CTX));
  assert.equal(res.replySheets.length, 1);
  assert.deepStrictEqual([res.replySheets[0].file, res.replySheets[0].date, res.replySheets[0].answersCrsIds], ["V1/reply.pdf", TODAY, [crsCmA.id]]);
});

test("requestAddition: party, requester, date and number come from the server", () => {
  const { O, db } = fixture();
  const fields = { docNo: "V1-NEW-9", title: "New pump", docClass: null, targetFinal: "AFC", manHours: 12, custom: {} };
  const ar = plain(O.run(db, U.vendor1, "requestAddition", { fields, reason: "missing from MDL", partyId: "p_V2", requestedBy: "x", state: "approved", number: "AR-9", date: "2020-01-01" }, CTX));
  assert.deepStrictEqual([ar.partyId, ar.requestedBy, ar.state, ar.date, ar.number, ar.decision], ["p_V1", "vendor1", "pending", TODAY, "AR-0001", null]);
  assert.deepStrictEqual(ar.fields, fields);
  assert.equal(ar.reason, "missing from MDL");
  assert.equal(plain(O.run(db, U.agent, "requestAddition", { fields: { docNo: "AG-9", title: "t" }, reason: "r" }, CTX)).number, "AR-0002");
  throwsCode(() => O.run(db, U.vendor1, "requestAddition", { fields: { docNo: "", title: "t" }, reason: "r" }, CTX), "REQUIRED", 400);
  throwsCode(() => O.run(db, U.vendor1, "requestAddition", { fields: { docNo: "V1-CM", title: "t" }, reason: "r" }, CTX), "DUPLICATE", 400);
  throwsCode(() => O.run(db, U.client, "requestAddition", { fields: { docNo: "C-1", title: "t" }, reason: "r" }, CTX), "FORBIDDEN", 403);
});

test("returnComments: the client returns as B with a note; checks", () => {
  const { O, db, d, rRev, rAfc, rAg } = fixture();
  const ret = (u, items, extra) => O.run(db, u, "returnComments", Object.assign({ items }, extra || {}), CTX);
  const res = plain(ret(U.client, [{ docId: d.rev.id, revId: rRev.id, result: "CM", file: F("crs.pdf"), note: "see p.3" }], { reviewer: "A", date: "2020-01-01", notes: "n" }));
  const crs = res.commentSheets[0];
  assert.deepStrictEqual([crs.reviewer, crs.result, crs.date, crs.note, crs.file, crs.forwardedTrId], ["B", "CM", TODAY, "see p.3", "V1/crs.pdf", null]);
  assert.deepStrictEqual([res.tr.fromId, res.tr.toId, res.tr.date], ["p_B", "p_CTRL", TODAY]);
  // B has answered: no second return on the same revision.
  throwsCode(() => ret(U.client, [{ docId: d.rev.id, revId: rRev.id, result: "AP" }]), "BAD_STATE", 409);
  // Not sent to B at all / closed.
  throwsCode(() => ret(U.client, [{ docId: d.afc.id, revId: rAfc.id, result: "AP" }]), "BAD_STATE", 409);
  // A comment needs a file; an approval does not.
  throwsCode(() => ret(U.agent, [{ docId: d.rev.id, revId: rRev.id, result: "CM" }]), "REQUIRED", 400);
  const ap = plain(ret(U.agent, [{ docId: d.rev.id, revId: rRev.id, result: "AP" }]));
  assert.deepStrictEqual([ap.commentSheets[0].reviewer, ap.commentSheets[0].file, ap.commentSheets[0].note], ["A", null, ""]);
  // The agent never reviews its own document.
  throwsCode(() => ret(U.agent, [{ docId: d.ag.id, revId: rAg.id, result: "AP" }]), "BAD_STATE", 409);
  // Unknown result; revision of another document.
  throwsCode(() => ret(U.client, [{ docId: d.ag.id, revId: rAg.id, result: "ZZ" }]), "BAD_RESULT", 400);
  throwsCode(() => ret(U.client, [{ docId: d.ag.id, revId: rRev.id, result: "AP" }]), "BAD_STATE", 409);
  // Even when the controller sent the agent's own document to A, the agent cannot return on it.
  const { A: Act, db: db2, d: d2, rAg: rAg2, O: O2 } = fixture();
  Act.sendToReviewers(db2, { reviewers: ["A"], date: "2026-02-03", items: [{ docId: d2.ag.id, revId: rAg2.id }] });
  throwsCode(() => O2.run(db2, U.agent, "returnComments", { items: [{ docId: d2.ag.id, revId: rAg2.id, result: "AP" }] }, CTX), "BAD_STATE", 409);
  // A superseded revision is no longer waiting for review.
  const rNew = Act.receiveFromOriginator(db2, { date: "2026-02-06", fromId: "p_V1", items: [{ docId: d2.rev.id, rev: "B", purpose: "IFR" }] }).revisions[0];
  Act.sendToReviewers(db2, { reviewers: ["A"], date: "2026-02-07", items: [{ docId: d2.rev.id, revId: rNew.id }] });
  const rOld = db2.revisions.filter((r) => r.docId === d2.rev.id && r.id !== rNew.id)[0];
  throwsCode(() => O2.run(db2, U.agent, "returnComments", { items: [{ docId: d2.rev.id, revId: rOld.id, result: "AP" }] }, CTX), "BAD_STATE", 409);
  assert.equal(plain(O2.run(db2, U.agent, "returnComments", { items: [{ docId: d2.rev.id, revId: rNew.id, result: "AP" }] }, CTX)).commentSheets[0].revId, rNew.id);
  // A client with no reviewer slot is refused.
  throwsCode(() => O.run(db, { role: "client", partyId: "p_V1" }, "returnComments", { items: [{ docId: d.ag.id, revId: rAg.id, result: "AP" }] }, CTX), "FORBIDDEN", 403);
  assert.equal(plain(ret(U.client, [{ docId: d.ag.id, revId: rAg.id, result: "AP" }])).commentSheets[0].reviewer, "B");
});
