const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js", "core/progress.js"];

function proj() {
  const E = load(FILES);
  const M = E.model, A = E.actions, P = E.progress;
  const db = M.createEmptyDb("P");
  const ven = M.add(db, "parties", { name: "Vendor", kind: "originator" });
  const t = {
    E, M, A, P, db,
    doc(no, target, manHours) {
      return M.add(db, "documents", { docNo: no, targetFinal: target, originatorId: ven.id, manHours: manHours === undefined ? 100 : manHours, createdAt: "2026-01-01" });
    },
    recv(doc, rev, purpose, date) {
      return A.receiveFromOriginator(db, { date, fromId: ven.id, items: [{ docId: doc.id, rev, purpose }] }).revisions[0];
    },
    approve(doc, revision, date) {
      A.sendToReviewers(db, { reviewers: ["A", "B"], date, items: [{ docId: doc.id, revId: revision.id }] });
      ["A", "B"].forEach((x) => A.receiveFromReviewer(db, { reviewer: x, date, items: [{ docId: doc.id, revId: revision.id, result: "AP" }] }));
    },
    at(doc, asOf) {
      const code = P.stage(db, doc, E.status.of(db, doc.id, asOf));
      return [code, P.percent(db, code)];
    }
  };
  return t;
}

test("settings.progress preset", () => {
  const t = proj();
  assert.deepStrictEqual(plain(t.db.settings.progress), { NOT_ISSUED: 0, IFR: 30, IFA: 60, IFI: 100, AFD: 90, AFP: 90, AFC: 90, AB_FB: 100 });
});

test("stage and percent through a document's life", () => {
  const t = proj();
  const d = t.doc("D-1", "AFC");
  assert.deepStrictEqual(t.at(d, "2026-01-31"), ["NOT_ISSUED", 0]);
  t.recv(d, "A", "IFR", "2026-02-01");
  assert.deepStrictEqual(t.at(d, "2026-02-02"), ["IFR", 30]);
  t.recv(d, "B", "IFA", "2026-02-10");
  assert.deepStrictEqual(t.at(d, "2026-02-11"), ["IFA", 60]);
  const c = t.recv(d, "C", "AFC", "2026-02-20");
  assert.deepStrictEqual(t.at(d, "2026-02-21"), ["IFA", 60], "issued for construction but not closed counts as IFA");
  t.approve(d, c, "2026-02-25");
  assert.deepStrictEqual(t.at(d, "2026-02-26"), ["AFC", 90]);
  t.M.update(t.db, "documents", d.id, { asBuiltDate: "2026-03-10" });
  assert.deepStrictEqual(t.at(d, "2026-03-31"), ["AB_FB", 100]);
  assert.deepStrictEqual(t.at(d, "2026-03-09"), ["AFC", 90], "as-built after asOf does not count yet");
});

test("IFI documents and IFI issues of other documents", () => {
  const t = proj();
  const i = t.doc("I-1", "IFI");
  t.recv(i, "A", "IFI", "2026-02-01");
  assert.deepStrictEqual(t.at(i, "2026-02-02"), ["IFI", 100], "an IFI document closes on receipt");
  const d = t.doc("D-1", "AFC");
  t.recv(d, "A", "IFR", "2026-02-01");
  t.recv(d, "B", "IFI", "2026-02-05");
  assert.deepStrictEqual(t.at(d, "2026-02-06"), ["IFR", 30], "an IFI issue keeps the stage of the latest earlier non-IFI revision");
  const e = t.doc("E-1", "AFC");
  t.recv(e, "A", "IFI", "2026-02-01");
  assert.deepStrictEqual(t.at(e, "2026-02-06"), ["NOT_ISSUED", 0]);
});

test("summarize: weighted by man-hours, 1 decimal, missing man-hours counted", () => {
  const t = proj();
  const d1 = t.doc("D-1", "AFC", 100);
  t.recv(d1, "A", "IFR", "2026-02-01");
  const d2 = t.doc("D-2", "AFC", 300);
  t.approve(d2, t.recv(d2, "A", "AFC", "2026-02-01"), "2026-02-02");
  t.doc("D-3", "AFC", null);
  const s = t.P.summarize(t.db, "2026-02-10");
  assert.deepStrictEqual(plain(s), { manHours: 400, earned: 300, pct: 75, missingManHours: 1, byStage: { IFR: 1, AFC: 1, NOT_ISSUED: 1 } });
  assert.equal(t.P.summarize(t.db, "2026-02-10", [d1.id]).pct, 30);
  const d4 = t.doc("D-4", "AFC", 100);
  t.recv(d4, "A", "IFA", "2026-02-01");
  assert.equal(t.P.summarize(t.db, "2026-02-10", [d1.id, d4.id]).pct, 45);
  const i = t.doc("I-1", "IFI", 100);
  t.recv(i, "A", "IFI", "2026-02-01");
  assert.equal(t.P.summarize(t.db, "2026-02-10", [d1.id, d4.id, i.id]).pct, 63.3, "190 of 300 rounds to 1 decimal");
});

test("summarize: no man-hours -> pct 0", () => {
  const t = proj();
  t.recv(t.doc("D-1", "AFC", 0), "A", "IFR", "2026-02-01");
  const s = t.P.summarize(t.db, "2026-02-10");
  assert.equal(s.manHours, 0);
  assert.equal(s.pct, 0);
  assert.equal(s.missingManHours, 1);
});

test("percent reads settings.progress live", () => {
  const t = proj();
  assert.equal(t.P.percent(t.db, "IFR"), 30);
  t.db.settings.progress.IFR = 40;
  assert.equal(t.P.percent(t.db, "IFR"), 40);
  assert.equal(t.P.percent(t.db, "NOPE"), 0);
});

test("monthly: one point per month at its last day", () => {
  const t = proj();
  const d = t.doc("D-1", "AFC", 100);
  t.recv(d, "A", "IFR", "2026-02-10");
  assert.deepStrictEqual(plain(t.P.monthly(t.db, "2026-01", "2026-03")), [
    { month: "2026-01", asOf: "2026-01-31", pct: 0 },
    { month: "2026-02", asOf: "2026-02-28", pct: 30 },
    { month: "2026-03", asOf: "2026-03-31", pct: 30 }
  ]);
  assert.deepStrictEqual(plain(t.P.monthly(t.db, "2027-12", "2028-02").map((p) => p.asOf)), ["2027-12-31", "2028-01-31", "2028-02-29"]);
  assert.deepStrictEqual(plain(t.P.monthly(t.db, "2026-03", "2026-01")), []);
});

test("a closed document without a target final status earns its final issue purpose", () => {
  const t = proj();
  const d = t.doc("D-1", null);
  const r = t.recv(d, "0", "AFC", "2026-02-01");
  assert.deepStrictEqual(t.at(d, "2026-02-02"), ["IFA", 60], "not closed yet");
  t.approve(d, r, "2026-02-05");
  assert.deepStrictEqual(t.at(d, "2026-02-06"), ["AFC", 90]);
});

test("stagesAll gives every document's stage at once, the same as stage()", () => {
  const t = proj();
  const a = t.doc("D-1", "AFC"), b = t.doc("D-2", "AFC"), c = t.doc("D-3", "IFI");
  t.recv(a, "A", "IFR", "2026-02-01");
  const rb = t.recv(b, "0", "AFC", "2026-02-01"); t.approve(b, rb, "2026-02-03");
  t.recv(c, "A", "IFI", "2026-02-01");
  const asOf = "2026-02-10", all = plain(t.P.stagesAll(t.db, asOf));
  assert.deepStrictEqual(all, Object.fromEntries([a, b, c].map((d) => [d.id, t.P.stage(t.db, d, t.E.status.of(t.db, d.id, asOf))])));
  assert.deepStrictEqual([all[a.id], all[b.id], all[c.id]], ["IFR", "AFC", "IFI"]);
  const statuses = t.E.status.all(t.db, asOf);
  assert.deepStrictEqual(plain(t.P.summarize(t.db, asOf, null, statuses)), plain(t.P.summarize(t.db, asOf)));
});
