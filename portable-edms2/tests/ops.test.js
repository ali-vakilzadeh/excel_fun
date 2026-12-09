const { test } = require("node:test");
const assert = require("node:assert");
const { plain } = require("./helpers/load");

const { U, TODAY, CTX, F, fixture, throwsCode, submitArgs, mdrArgs, clearHistory } = require("./helpers/ops-fixture");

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

// ---- T2.2: DCC and sys admin ops ----------------------------------------------
const ALL_OPS = ["submit", "requestAddition", "returnComments", "forwardToReviewers", "forwardComments", "decideAddition",
  "addDocument", "markAsBuilt", "importMdl", "importMdr", "record.update", "record.remove",
  "v1.receiveFromOriginator", "v1.sendToReviewers", "v1.receiveFromReviewer", "v1.forwardToOriginator", "v1.addRevisionOnly",
  "settings.addListValue", "settings.removeListValue", "settings.updateReviewResult", "settings.setReviewerEnabled",
  "settings.renameReviewer", "settings.addCustomField", "settings.updateCustomField", "settings.removeCustomField",
  "settings.updateParty", "settings.setNumbering", "settings.addParty", "admin.setProjectName", "admin.setProgress"];

test("registry lists every op; DCC ops are the DCC's, admin ops the sys admin's", () => {
  const { O } = fixture();
  assert.deepStrictEqual(plain(O.names()).sort(), ALL_OPS.slice().sort());
  ALL_OPS.filter((n) => !/^(submit|requestAddition|returnComments|admin[.].*)$/.test(n)).forEach((n) => assert.ok(O.allowed(U.dcc, n), n));
  ["v1.sendToReviewers", "record.update", "markAsBuilt", "decideAddition", "settings.addListValue", "importMdl"].forEach((n) => assert.equal(O.allowed(U.admin, n), false, n));
  ["settings.addParty", "settings.updateParty", "settings.renameReviewer", "admin.setProjectName", "admin.setProgress"].forEach((n) => assert.ok(O.allowed(U.admin, n), n));
  ["admin.setProjectName", "admin.setProgress"].forEach((n) => assert.equal(O.allowed(U.dcc, n), false, n));
  ["forwardToReviewers", "record.update", "settings.addParty"].forEach((n) => [U.vendor1, U.agent, U.client, U.viewer].forEach((u) => assert.equal(O.allowed(u, n), false, n + " " + u.role)));
  ALL_OPS.forEach((n) => assert.equal(O.needsUpload(n), n === "submit" || n === "returnComments", n));
});

test("forwardToReviewers: only the latest revision of a document with the controller, once per reviewer", () => {
  const { O, E, A, db, d, rRev, rAg } = fixture();
  const rCtrl = db.revisions.find((r) => r.docId === d.ctrl.id);
  const fwd = (items, reviewers, extra) => O.run(db, U.dcc, "forwardToReviewers", Object.assign({ items, reviewers }, extra || {}), CTX);
  const trs = plain(fwd([{ docId: d.ctrl.id, revId: rCtrl.id }], ["A", "B"], { notes: "please review" }));
  assert.deepStrictEqual(trs.map((t) => [t.toId, t.date, t.direction, t.notes]), [["p_A", TODAY, "out", "please review"], ["p_B", TODAY, "out", "please review"]]);
  assert.equal(E.status.of(db, d.ctrl.id, TODAY).state, "UNDER_REVIEW");
  throwsCode(() => fwd([{ docId: d.ctrl.id, revId: rCtrl.id }], ["A"]), "BAD_STATE", 409, "V1-CTRL was already forwarded");
  // The DCC may date its own records.
  const ctrl2 = A.receiveFromOriginator(db, { date: "2026-03-01", fromId: "p_V1", items: [{ docId: d.new1.id, rev: "A", purpose: "IFR" }] }).revisions[0];
  assert.equal(plain(fwd([{ docId: d.new1.id, revId: ctrl2.id }], ["B"], { date: "2026-03-02" }))[0].date, "2026-03-02");
  // A reviewer that has not had the revision yet can still get it once the other has answered.
  O.run(db, U.client, "returnComments", { items: [{ docId: d.new1.id, revId: ctrl2.id, result: "AP" }] }, CTX);
  assert.equal(E.status.of(db, d.new1.id, TODAY).state, "WITH_CTRL");
  throwsCode(() => fwd([{ docId: d.new1.id, revId: ctrl2.id }], ["B"]), "BAD_STATE", 409, "already forwarded");
  fwd([{ docId: d.new1.id, revId: ctrl2.id }], ["A"]);
  // Under review, with the originator, an older revision, a document nobody has issued.
  throwsCode(() => fwd([{ docId: d.rev.id, revId: rRev.id }], ["A"]), "BAD_STATE", 409, "already forwarded");
  throwsCode(() => fwd([{ docId: d.cm.id, revId: db.revisions.find((r) => r.docId === d.cm.id).id }], ["A"]), "BAD_STATE", 409);
  throwsCode(() => fwd([{ docId: d.ctrl.id, revId: rRev.id }], ["A"]), "BAD_STATE", 409);
  throwsCode(() => fwd([{ docId: d.v2.id, revId: rRev.id }], ["A"]), "BAD_STATE", 409);
  throwsCode(() => fwd([{ docId: "doc_missing", revId: rRev.id }], ["A"]), "NOT_FOUND", 404);
  throwsCode(() => O.run(db, U.vendor1, "forwardToReviewers", { items: [{ docId: d.ctrl.id, revId: rCtrl.id }], reviewers: ["A"] }, CTX), "FORBIDDEN", 403);
  // The agent's own document goes to B only.
  const ag2 = fixture();
  const agDoc = ag2.M.add(ag2.db, "documents", { docNo: "AG-002", title: "t", targetFinal: "AFC", originatorId: "p_A", createdAt: "2026-01-01" });
  const rAg2 = ag2.A.receiveFromOriginator(ag2.db, { date: "2026-03-01", fromId: "p_A", items: [{ docId: agDoc.id, rev: "A", purpose: "IFA" }] }).revisions[0];
  throwsCode(() => ag2.O.run(ag2.db, U.dcc, "forwardToReviewers", { items: [{ docId: agDoc.id, revId: rAg2.id }], reviewers: ["A", "B"] }, CTX), "BAD_STATE", 409, "Review agent cannot review its own document");
  assert.equal(plain(ag2.O.run(ag2.db, U.dcc, "forwardToReviewers", { items: [{ docId: agDoc.id, revId: rAg2.id }], reviewers: ["B"] }, CTX)).length, 1);
  assert.ok(rAg);
});

test("forwardToReviewers: a re-issue of a closed document is forwarded once", () => {
  const { O, E, db, d } = fixture();
  const res = O.run(db, U.vendor1, "submit", submitArgs(d.afc.id), CTX);
  const st = E.status.of(db, d.afc.id, TODAY);
  assert.equal(st.state, "CLOSED");
  assert.equal(st.reissuedRev, "B");
  const items = [{ docId: d.afc.id, revId: res.revisions[0].id }];
  O.run(db, U.dcc, "forwardToReviewers", { items, reviewers: ["A", "B"] }, CTX);
  throwsCode(() => O.run(db, U.dcc, "forwardToReviewers", { items, reviewers: ["A"] }, CTX), "BAD_STATE", 409, "already forwarded");
});

test("forwardComments: one TR-OUT per originator, each comment sheet marked, never twice", () => {
  const { O, A, M, db, d, rCm } = fixture();
  const rV2 = A.receiveFromOriginator(db, { date: "2026-02-01", fromId: "p_V2", items: [{ docId: d.v2.id, rev: "A", purpose: "IFR" }] }).revisions[0];
  A.sendToReviewers(db, { reviewers: ["A"], date: "2026-02-02", items: [{ docId: d.v2.id, revId: rV2.id }] });
  const crsV2 = A.receiveFromReviewer(db, { reviewer: "A", date: "2026-02-04", items: [{ docId: d.v2.id, revId: rV2.id, result: "CM" }] }).commentSheets[0];
  const crsCm = db.commentSheets.filter((c) => c.revId === rCm.id).map((c) => c.id);
  assert.equal(crsCm.length, 2);
  const trs = plain(O.run(db, U.dcc, "forwardComments", { crsIds: crsCm.concat([crsV2.id]), notes: "comments" }, CTX));
  assert.deepStrictEqual(trs.map((t) => [t.toId, t.date, t.direction, t.notes]), [["p_V1", TODAY, "out", "comments"], ["p_V2", TODAY, "out", "comments"]]);
  assert.deepStrictEqual(trs[0].items, [{ docId: d.cm.id, revId: rCm.id }], "two sheets on one revision make one item");
  assert.deepStrictEqual(trs[1].items, [{ docId: d.v2.id, revId: rV2.id }]);
  crsCm.forEach((id) => assert.equal(M.get(db, "commentSheets", id).forwardedTrId, trs[0].id));
  assert.equal(M.get(db, "commentSheets", crsV2.id).forwardedTrId, trs[1].id);
  const n = JSON.stringify(db);
  throwsCode(() => O.run(db, U.dcc, "forwardComments", { crsIds: [crsV2.id] }, CTX), "BAD_STATE", 409, "already forwarded");
  throwsCode(() => O.run(db, U.dcc, "forwardComments", { crsIds: ["crs_missing"] }, CTX), "NOT_FOUND", 404);
  throwsCode(() => O.run(db, U.dcc, "forwardComments", { crsIds: [] }, CTX), "REQUIRED", 400);
  assert.equal(JSON.stringify(db), n);
  const f2 = fixture();
  throwsCode(() => f2.O.run(f2.db, U.dcc, "forwardComments", { crsIds: [f2.crsCmA.id, f2.crsCmA.id] }, CTX), "BAD_VALUE", 400, "twice");
});

test("decideAddition: approve creates the requester's document; reject needs a reason; decided once", () => {
  const { O, M, db } = fixture();
  const ask = (no) => O.run(db, U.vendor1, "requestAddition", { fields: { docNo: no, title: "Pump", targetFinal: "AFC", manHours: 12, custom: {} }, reason: "missing" }, CTX);
  const ar1 = ask("V1-ADD-1");
  const doc = plain(O.run(db, U.dcc, "decideAddition", { id: ar1.id, approve: true, fields: { title: "Pump skid", originatorId: "p_V2", id: "doc_x" } }, CTX)).document;
  assert.deepStrictEqual([doc.docNo, doc.title, doc.originatorId, doc.targetFinal, doc.manHours, doc.createdAt], ["V1-ADD-1", "Pump skid", "p_V1", "AFC", 12, TODAY]);
  assert.notEqual(doc.id, "doc_x");
  const ar = plain(M.get(db, "additionRequests", ar1.id));
  assert.equal(ar.state, "approved");
  assert.deepStrictEqual(ar.decision, { by: "dcc1", date: TODAY, docId: doc.id });
  throwsCode(() => O.run(db, U.dcc, "decideAddition", { id: ar1.id, approve: false, reason: "no" }, CTX), "BAD_STATE", 409);
  const ar2 = ask("V1-ADD-2");
  throwsCode(() => O.run(db, U.dcc, "decideAddition", { id: ar2.id, approve: false, reason: "  " }, CTX), "REQUIRED", 400);
  O.run(db, U.dcc, "decideAddition", { id: ar2.id, approve: false, reason: "already in V1-CM" }, CTX);
  assert.deepStrictEqual(plain(M.get(db, "additionRequests", ar2.id)).decision, { by: "dcc1", date: TODAY, reason: "already in V1-CM" });
  assert.equal(M.get(db, "additionRequests", ar2.id).state, "rejected");
  // A document number taken meanwhile: refused, the request stays pending.
  const ar3 = ask("V1-ADD-3");
  O.run(db, U.dcc, "addDocument", { docNo: "V1-ADD-3", title: "t", originatorId: "p_V1" }, CTX);
  throwsCode(() => O.run(db, U.dcc, "decideAddition", { id: ar3.id, approve: true }, CTX), "DUPLICATE", 400);
  assert.equal(M.get(db, "additionRequests", ar3.id).state, "pending");
  throwsCode(() => O.run(db, U.dcc, "decideAddition", { id: "ar_missing", approve: true }, CTX), "NOT_FOUND", 404);
  throwsCode(() => O.run(db, U.vendor1, "decideAddition", { id: ar3.id, approve: true }, CTX), "FORBIDDEN", 403);
});

test("addDocument: listed fields only, created today", () => {
  const { O, db } = fixture();
  const doc = plain(O.run(db, U.dcc, "addDocument", { docNo: "V1-900", title: "Datasheet", originatorId: "p_V1", docClass: "VD", targetFinal: "AFD", manHours: 4.5, custom: {}, id: "doc_x", asBuiltDate: "2026-01-01", createdAt: "2020-01-01" }, CTX));
  assert.deepStrictEqual([doc.docNo, doc.title, doc.originatorId, doc.docClass, doc.targetFinal, doc.manHours, doc.asBuiltDate, doc.createdAt], ["V1-900", "Datasheet", "p_V1", "VD", "AFD", 4.5, null, TODAY]);
  assert.notEqual(doc.id, "doc_x");
  throwsCode(() => O.run(db, U.dcc, "addDocument", { docNo: "V1-900", title: "again", originatorId: "p_V1" }, CTX), "DUPLICATE", 400);
  throwsCode(() => O.run(db, U.dcc, "addDocument", { docNo: "V1-901", title: "t", originatorId: "p_nobody" }, CTX), "BAD_REF", 400);
  // The originator is a vendor party or the review agent, never the client or the controller.
  throwsCode(() => O.run(db, U.dcc, "addDocument", { docNo: "V1-902", title: "t", originatorId: "p_B" }, CTX), "BAD_REF", 400);
  throwsCode(() => O.run(db, U.dcc, "addDocument", { docNo: "V1-903", title: "t" }, CTX), "REQUIRED", 400);
  assert.equal(plain(O.run(db, U.dcc, "addDocument", { docNo: "AG-900", title: "t", originatorId: "p_A" }, CTX)).originatorId, "p_A");
});

test("markAsBuilt: closed AFC/AFD/AFP documents only; null clears", () => {
  const { O, M, A, db, d } = fixture();
  const mark = (docId, date) => O.run(db, U.dcc, "markAsBuilt", { docId, date }, CTX);
  throwsCode(() => mark(d.rev.id, "2026-03-01"), "BAD_STATE", 409);
  throwsCode(() => mark(d.afc.id, "01/03/2026"), "BAD_DATE", 400);
  assert.equal(plain(mark(d.afc.id, "2026-03-01")).asBuiltDate, "2026-03-01");
  assert.equal(plain(mark(d.afc.id, null)).asBuiltDate, null);
  const ifi = M.add(db, "documents", { docNo: "V1-IFI", title: "t", targetFinal: "IFI", originatorId: "p_V1", createdAt: "2026-01-01" });
  A.receiveFromOriginator(db, { date: "2026-02-01", fromId: "p_V1", items: [{ docId: ifi.id, rev: "0", purpose: "IFI" }] });
  throwsCode(() => mark(ifi.id, "2026-03-01"), "BAD_STATE", 409);
  throwsCode(() => O.run(db, U.admin, "markAsBuilt", { docId: d.afc.id, date: "2026-03-01" }, CTX), "FORBIDDEN", 403);
});

test("importMdl: once, every originator a vendor or the review agent, man-hours, all or nothing", () => {
  const head = ["Doc No", "Title", "Originator", "Man-hours", "Area"];
  const good = [head, ["M-001", "Plot plan", "Vendor One", "12", "North"], ["M-002", "Layout", "v2", "", ""], ["M-003", "Agent doc", "Review agent", "0.5", ""]];
  const f = fixture();
  const mapping = f.E.importer.suggestMapping(f.db, head);
  assert.equal(mapping["Man-hours"], "manHours");
  const sum = plain(f.O.run(f.db, U.dcc, "importMdl", { rows: good, mapping }, CTX));
  assert.deepStrictEqual([sum.creates, sum.errors], [3, []]);
  const doc = (no) => f.M.findDocByNo(f.db, no);
  assert.deepStrictEqual([doc("M-001").manHours, doc("M-002").manHours, doc("M-003").manHours], [12, null, 0.5]);
  assert.deepStrictEqual([doc("M-001").originatorId, doc("M-002").originatorId, doc("M-003").originatorId], ["p_V1", "p_V2", "p_A"]);
  assert.equal(f.db.settings.mdlImportedAt, TODAY);
  assert.equal(f.db.settings.parties.length, 5, "no party created");
  throwsCode(() => f.O.run(f.db, U.dcc, "importMdl", { rows: good, mapping }, CTX), "MDL_DONE", 409);
  // One bad row refuses the whole file, before anything (custom fields included) is written.
  [["M-9", "t", "Acme", "1", "South"], ["M-9", "t", "Client", "1", ""], ["M-9", "t", "", "1", ""], ["M-9", "t", "V1", "lots", ""]].forEach((bad) => {
    const g = fixture();
    const n = JSON.stringify(g.db);
    const e = throwsCode(() => g.O.run(g.db, U.dcc, "importMdl", { rows: [head, ["M-1", "ok", "V1", "1", "North"], bad], mapping }, CTX), "IMPORT_ERRORS", 400);
    assert.equal(plain(e.errors)[0].row, 3, JSON.stringify(e.errors));
    assert.equal(JSON.stringify(g.db), n, bad.join(","));
  });
  const h = fixture();
  throwsCode(() => h.O.run(h.db, U.dcc, "importMdl", { rows: [["Title"], ["x"]], mapping: { Title: "title" } }, CTX), "IMPORT_ERRORS", 400, "Doc No");
  throwsCode(() => h.O.run(h.db, U.dcc, "importMdl", { rows: "x", mapping }, CTX), "BAD_VALUE", 400);
  throwsCode(() => h.O.run(h.db, U.vendor1, "importMdl", { rows: good, mapping }, CTX), "FORBIDDEN", 403);
});

test("record.update: refused on a stale base; record.remove keeps v1 rules", () => {
  const { O, M, db, d } = fixture();
  const upd = (args) => O.run(db, U.dcc, "record.update", args, CTX);
  M.update(db, "documents", d.new1.id, { title: "changed by someone else" });
  throwsCode(() => upd({ coll: "documents", id: d.new1.id, patch: { title: "mine" }, base: { title: "V1-NEW title" } }), "CONFLICT", 409);
  assert.equal(plain(upd({ coll: "documents", id: d.new1.id, patch: { title: "mine", manHours: 8 }, base: { title: "changed by someone else", manHours: null } })).title, "mine");
  assert.equal(M.get(db, "documents", d.new1.id).manHours, 8);
  throwsCode(() => upd({ coll: "documents", id: d.new1.id, patch: { title: "x" } }), "REQUIRED", 400);
  throwsCode(() => upd({ coll: "documents", id: d.new1.id, patch: { id: "doc_y" }, base: {} }), "BAD_VALUE", 400);
  throwsCode(() => upd({ coll: "documents", id: d.afc.id, patch: { asBuiltDate: "2026-03-01" }, base: {} }), "BAD_VALUE", 400, "As-built");
  throwsCode(() => upd({ coll: "additionRequests", id: "x", patch: {}, base: {} }), "BAD_VALUE", 400);
  throwsCode(() => upd({ coll: "documents", id: "doc_missing", patch: { title: "x" }, base: {} }), "NOT_FOUND", 404);
  throwsCode(() => O.run(db, U.dcc, "record.remove", { coll: "documents", id: d.ctrl.id }, CTX), "IN_USE", 400);
  O.run(db, U.dcc, "record.remove", { coll: "documents", id: d.new1.id }, CTX);
  assert.equal(M.get(db, "documents", d.new1.id), null);
  throwsCode(() => O.run(db, U.dcc, "record.remove", { coll: "settings", id: "x" }, CTX), "BAD_VALUE", 400);
});

test("v1 actions: the DCC records on behalf of others, with its own dates", () => {
  const { O, db, d } = fixture();
  const res = plain(O.run(db, U.dcc, "v1.receiveFromOriginator", { date: "2026-01-05", fromId: "p_V1", number: "TR-IN-0500", items: [{ docId: d.new1.id, rev: "A", purpose: "IFR", file: "V1/a.pdf" }] }, CTX));
  assert.deepStrictEqual([res.tr.date, res.tr.number, res.revisions[0].files[0].path], ["2026-01-05", "TR-IN-0500", "V1/a.pdf"]);
  throwsCode(() => O.run(db, U.vendor1, "v1.receiveFromOriginator", { date: "2026-01-05", fromId: "p_V1", items: [] }, CTX), "FORBIDDEN", 403);
});

test("v1.forwardToOriginator: releases the forwarded revisions' unforwarded comment sheets", () => {
  const { O, A, M, db, d, rCm } = fixture();
  const rV2 = A.receiveFromOriginator(db, { date: "2026-02-01", fromId: "p_V2", items: [{ docId: d.v2.id, rev: "A", purpose: "IFR" }] }).revisions[0];
  A.sendToReviewers(db, { reviewers: ["A"], date: "2026-02-02", items: [{ docId: d.v2.id, revId: rV2.id }] });
  const crsV2 = A.receiveFromReviewer(db, { reviewer: "A", date: "2026-02-04", items: [{ docId: d.v2.id, revId: rV2.id, result: "CM" }] }).commentSheets[0];
  const crsCm = db.commentSheets.filter((c) => c.revId === rCm.id).map((c) => c.id);
  assert.equal(crsCm.length, 2);
  const earlier = plain(O.run(db, U.dcc, "forwardComments", { crsIds: [crsCm[0]] }, CTX))[0];
  O.run(db, U.dcc, "v1.forwardToOriginator", { date: "2026-02-09", toId: "p_V2", items: [{ docId: d.cm.id, revId: rCm.id }] }, CTX);
  assert.equal(M.get(db, "commentSheets", crsCm[1]).forwardedTrId, null, "sent to another party: not released to the originator");
  const tr = plain(O.run(db, U.dcc, "v1.forwardToOriginator", { date: "2026-02-10", toId: "p_V1", items: [{ docId: d.cm.id, revId: rCm.id }] }, CTX));
  assert.deepStrictEqual([tr.direction, tr.date, tr.toId], ["out", "2026-02-10", "p_V1"]);
  assert.equal(M.get(db, "commentSheets", crsCm[0]).forwardedTrId, earlier.id, "a sheet already forwarded keeps its transmittal");
  assert.equal(M.get(db, "commentSheets", crsCm[1]).forwardedTrId, tr.id);
  assert.equal(M.get(db, "commentSheets", crsV2.id).forwardedTrId, null, "other revisions are untouched");
  throwsCode(() => O.run(db, U.dcc, "forwardComments", { crsIds: [crsCm[1]] }, CTX), "BAD_STATE", 409, "already forwarded");
  throwsCode(() => O.run(db, U.dcc, "record.remove", { coll: "transmittals", id: tr.id }, CTX), "IN_USE", 400, "forwarded");
});

test("settings ops: whitelisted mutators with their arguments", () => {
  const { O, db } = fixture();
  const set = (u, name, args) => O.run(db, u, "settings." + name, { args }, CTX);
  const field = plain(set(U.dcc, "addCustomField", [{ label: "Area" }]));
  assert.equal(field.id, "cf01");
  set(U.dcc, "removeCustomField", ["cf01"]);
  assert.equal(db.settings.customFields.length, 0);
  throwsCode(() => set(U.vendor1, "removeCustomField", ["cf01"]), "FORBIDDEN", 403);
  set(U.dcc, "setNumbering", ["trOut", "OUT-{000}-X"]);
  assert.equal(db.settings.numbering.trOut, "OUT-{000}-X");
  throwsCode(() => set(U.dcc, "setNumbering", ["trOut", "OUT-1"]), "BAD_PATTERN", 400);
  throwsCode(() => set(U.dcc, "setNumbering", ["trOut", "{00}-{00}"]), "BAD_PATTERN", 400);
  throwsCode(() => set(U.dcc, "setNumbering", ["nope", "N-{00}"]), "BAD_KEY", 400);
  const p = plain(set(U.admin, "addParty", [{ name: "Vendor Three", kind: "originator", code: "V3" }]));
  assert.equal(db.settings.parties.find((x) => x.id === p.id).code, "V3");
  set(U.admin, "updateParty", [p.id, { name: "Vendor 3" }]);
  assert.equal(db.settings.parties.find((x) => x.id === p.id).name, "Vendor 3");
  throwsCode(() => set(U.dcc, "addListValue", "issuePurpose"), "BAD_VALUE", 400);
  throwsCode(() => O.run(db, U.dcc, "settings.toString", { args: [] }, CTX), "NOT_FOUND", 404);
});

test("admin ops: project name and the status-to-percent map", () => {
  const { O, db } = fixture();
  O.run(db, U.admin, "admin.setProjectName", { name: "  Refinery 2  " }, CTX);
  assert.equal(db.settings.projectName, "Refinery 2");
  throwsCode(() => O.run(db, U.admin, "admin.setProjectName", { name: " " }, CTX), "REQUIRED", 400);
  throwsCode(() => O.run(db, U.admin, "admin.setProjectName", { name: "x".repeat(121) }, CTX), "BAD_VALUE", 400);
  throwsCode(() => O.run(db, U.dcc, "admin.setProjectName", { name: "x" }, CTX), "FORBIDDEN", 403);
  const before = plain(db.settings.progress);
  throwsCode(() => O.run(db, U.admin, "admin.setProgress", { map: { IFR: 101 } }, CTX), "BAD_VALUE", 400);
  throwsCode(() => O.run(db, U.admin, "admin.setProgress", { map: { IFR: 2.5 } }, CTX), "BAD_VALUE", 400);
  throwsCode(() => O.run(db, U.admin, "admin.setProgress", { map: { IFR: 35, XYZ: 5 } }, CTX), "BAD_CODE", 400);
  assert.deepStrictEqual(plain(db.settings.progress), before);
  throwsCode(() => O.run(db, U.dcc, "admin.setProgress", { map: { IFR: 35 } }, CTX), "FORBIDDEN", 403);
  O.run(db, U.admin, "admin.setProgress", { map: { IFR: 35, AB_FB: 100, NOT_ISSUED: 5 } }, CTX);
  assert.deepStrictEqual(plain(db.settings.progress), Object.assign({}, before, { IFR: 35, NOT_ISSUED: 5 }));
});

test("importMdr: DCC only, once, only on a project with no history, fatal profile refused", () => {
  const f = fixture();
  assert.equal(f.db.settings.mdrImportedAt, null);
  throwsCode(() => f.O.run(f.db, U.vendor1, "importMdr", mdrArgs(f), CTX), "FORBIDDEN", 403);
  // the fixture has revisions: refused, nothing written
  const n = JSON.stringify(f.db);
  throwsCode(() => f.O.run(f.db, U.dcc, "importMdr", mdrArgs(f), CTX), "NOT_EMPTY", 409);
  assert.equal(JSON.stringify(f.db), n);
  clearHistory(f.db);
  const res = plain(f.O.run(f.db, U.dcc, "importMdr", mdrArgs(f), CTX));
  assert.deepStrictEqual([res.counts.documents, res.counts.updates, res.counts.revisions, res.counts.trIn, res.counts.returnsA], [1, 1, 3, 2, 2]);
  assert.ok(Array.isArray(res.report));
  assert.equal(f.db.settings.mdrImportedAt, TODAY);
  assert.equal(f.M.findDocByNo(f.db, "V1-NEW").migrated, undefined, "hand-made document stays hand-made");
  throwsCode(() => f.O.run(f.db, U.dcc, "importMdr", mdrArgs(f), CTX), "MDL_DONE", 409);

  // after a plain MDL import (no history yet) the MDR migration is still allowed
  const g = fixture();
  clearHistory(g.db);
  g.db.settings.mdlImportedAt = "2026-03-01";
  const area = g.M.addCustomField(g.db, { label: "Area", type: "text" });
  g.M.update(g.db, "documents", g.d.new1.id, { custom: { [area.id]: "North" } });
  g.O.run(g.db, U.dcc, "importMdr", mdrArgs(g), CTX);
  assert.equal(g.db.settings.mdrImportedAt, TODAY);
  assert.equal(g.M.findDocByNo(g.db, "V1-NEW").custom[area.id], "North", "a custom value the MDR does not map is kept");

  // bad args and a fatal profile
  const h = fixture();
  clearHistory(h.db);
  throwsCode(() => h.O.run(h.db, U.dcc, "importMdr", { rows: "x", profile: {} }, CTX), "BAD_VALUE", 400);
  throwsCode(() => h.O.run(h.db, U.dcc, "importMdr", { rows: [["Doc No"]] }, CTX), "BAD_VALUE", 400);
  const bad = mdrArgs(h);
  bad.profile.defaults.originatorId = null;
  const n2 = JSON.stringify(h.db);
  const e = throwsCode(() => h.O.run(h.db, U.dcc, "importMdr", bad, CTX), "IMPORT_FATAL", 400);
  assert.deepStrictEqual(plain(e.fatal), ["Choose a default originator"]);
  assert.equal(JSON.stringify(h.db), n2);
});

test("ops.precheck: importMdr refusals without writing; other ops pass through", () => {
  const f = fixture();
  const n = JSON.stringify(f.db);
  throwsCode(() => f.O.precheck("importMdr", f.db, U.vendor1, mdrArgs(f), CTX), "FORBIDDEN", 403);
  throwsCode(() => f.O.precheck("importMdr", f.db, U.dcc, mdrArgs(f), CTX), "NOT_EMPTY", 409);
  assert.equal(JSON.stringify(f.db), n);
  clearHistory(f.db);
  const n2 = JSON.stringify(f.db);
  const bad = mdrArgs(f);
  bad.profile.defaults.originatorId = null;
  const e = throwsCode(() => f.O.precheck("importMdr", f.db, U.dcc, bad, CTX), "IMPORT_FATAL", 400);
  assert.deepStrictEqual(plain(e.fatal), ["Choose a default originator"]);
  throwsCode(() => f.O.precheck("importMdr", f.db, U.dcc, { rows: 1 }, CTX), "BAD_VALUE", 400);
  assert.equal(f.O.precheck("importMdr", f.db, U.dcc, mdrArgs(f), CTX), undefined);
  assert.equal(JSON.stringify(f.db), n2, "precheck writes nothing");
  f.db.settings.mdrImportedAt = "2026-03-01";
  throwsCode(() => f.O.precheck("importMdr", f.db, U.dcc, mdrArgs(f), CTX), "MDL_DONE", 409);
  assert.equal(f.O.precheck("submit", f.db, U.vendor1, {}, CTX), undefined);
});
