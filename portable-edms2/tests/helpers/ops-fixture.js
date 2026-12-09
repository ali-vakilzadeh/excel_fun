// The ops test fixture, shared by ops.test.js and ops-journal.test.js.
const assert = require("node:assert");
const { load } = require("./load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/journal.js", "core/status.js", "core/roles.js", "core/scope.js", "core/actions.js", "io/import.js", "io/mdr-values.js", "io/mdr-import.js", "core/ops.js"];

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

// A small MDR for importMdr: V1 documents, one reviewer A return. clearHistory empties the fixture's
// revisions, transmittals and sheets (importMdr runs only on a project with no history).
const MDR_ROWS = [
  ["Doc No", "Title", "Transmittal", "Rev", "Received Date", "Reviewer Code", "Reviewer Date"],
  ["V1-NEW", "New title", "V1-T-001", "A", "01/02/2026", "COMMENTED", "05/02/2026"],
  ["V1-NEW", "New title", "V1-T-002", "B", "10/02/2026", "", ""],
  ["M-100", "Migrated doc", "V1-T-001", "0", "01/02/2026", "NO COMMENTS", "06/02/2026"]
];
function mdrArgs(fx) {
  const profile = fx.E.mdrImport.suggest(fx.db, MDR_ROWS);
  profile.defaults.originatorId = "p_V1";
  return { rows: MDR_ROWS, profile };
}
function clearHistory(db) {
  ["revisions", "transmittals", "commentSheets", "replySheets"].forEach((c) => { db[c].length = 0; });
}

module.exports = { FILES, U, TODAY, CTX, F, fixture, throwsCode, submitArgs, MDR_ROWS, mdrArgs, clearHistory };
