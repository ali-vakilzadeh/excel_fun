// ui/progress-view.js: the summary, progress and monthly-line data (pure), as every dashboard shows them.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js", "core/progress.js",
  "core/roles.js", "core/scope.js", "ui/dom.js", "ui/progress-view.js"];

const ASOF = "2026-03-15";
const VENDOR1 = { id: "u6", username: "vendor1", role: "vendor", partyId: "p_V1" };

// Vendor 1: V1-001 closed AFC (Jan), V1-002 under review IFR (Feb), V1-003 not issued, V1-004 no man-hours.
// Vendor 2: V2-001 IFI closed in March. A-001 (the review agent's own) with the controller.
function fixture() {
  const E = load(FILES);
  const M = E.model, A = E.actions;
  const db = M.createEmptyDb("P");
  M.add(db, "parties", { id: "p_V1", name: "Alpha Vendor", kind: "originator", code: "V1" });
  M.add(db, "parties", { id: "p_V2", name: "Beta Vendor", kind: "originator", code: "V2" });
  const doc = (no, ven, target, mh, extra) => M.add(db, "documents", Object.assign({ docNo: no, title: no, originatorId: ven, targetFinal: target,
    manHours: mh, docClass: "VD", createdAt: "2026-01-01", custom: {} }, extra || {}));
  const recv = (d, rev, purpose, date) => A.receiveFromOriginator(db, { date, fromId: d.originatorId, items: [{ docId: d.id, rev, purpose }] }).revisions[0];
  const d1 = doc("V1-001", "p_V1", "AFC", 100), d2 = doc("V1-002", "p_V1", "AFC", 50, { docClass: "DD" });
  const d3 = doc("V1-003", "p_V1", "AFC", 30), d4 = doc("V1-004", "p_V1", "AFC", null);
  const e1 = doc("V2-001", "p_V2", "IFI", 20), a1 = doc("A-001", "p_A", "AFC", 10);
  const r1 = recv(d1, "A", "AFC", "2026-01-10");
  A.sendToReviewers(db, { reviewers: ["A", "B"], date: "2026-01-11", items: [{ docId: d1.id, revId: r1.id }] });
  ["A", "B"].forEach((k) => A.receiveFromReviewer(db, { reviewer: k, date: "2026-01-20", items: [{ docId: d1.id, revId: r1.id, result: "AP" }] }));
  const r2 = recv(d2, "A", "IFR", "2026-02-05");
  A.sendToReviewers(db, { reviewers: ["A", "B"], date: "2026-02-06", items: [{ docId: d2.id, revId: r2.id }] });
  recv(e1, "0", "IFI", "2026-03-02");
  recv(a1, "A", "IFR", "2026-03-03");
  return { E, M, db, d1, d2, d3, d4, e1, a1, PV: E.ui.progressView };
}

test("summary: counts by state, by ball in court (reviewer names) and by final status", () => {
  const { db, PV } = fixture();
  const s = plain(PV.summaryData(db, ASOF));
  assert.equal(s.total, 6);
  assert.deepStrictEqual(s.byState.map((x) => [x.label, x.n]), [["Awaiting originator", 2], ["With controller", 1], ["Under review", 1], ["Closed", 2]]);
  assert.deepStrictEqual(s.byBall.map((x) => [x.label, x.n]), [["Originator", 2], ["Controller", 1], ["Review agent + Client", 1], ["None (closed)", 2]]);
  assert.deepStrictEqual(s.byFinal.map((x) => [x.label, x.n]), [["IFI", 1], ["AFC", 5]]);
});

test("progress: overall equals progress.summarize; by-vendor rows add up to the overall man-hours", () => {
  const fx = fixture(), { E, db, PV } = fx;
  const p = plain(PV.progressData(db, ASOF));
  const sum = plain(E.progress.summarize(db, ASOF));
  assert.equal(p.overall.pct, sum.pct);
  assert.equal(p.overall.manHours, sum.manHours);
  assert.equal(p.overall.missingManHours, 1);
  assert.equal(p.byVendor.reduce((a, r) => a + r.manHours, 0), p.overall.manHours);
  assert.equal(p.byVendor.reduce((a, r) => a + r.docs, 0), 6);
  // V1: 100 closed AFC + 50 IFR + 30 not issued, each at its stage's percent.
  const v1 = p.byVendor.find((r) => r.label === "Alpha Vendor");
  const stages = E.progress.stagesAll(db, ASOF);
  const pctOf = (d) => E.progress.percent(db, stages[d.id]);
  const { d1, d2, d3 } = fx;
  assert.equal(v1.manHours, 180);
  assert.equal(v1.pct, Math.round((100 * pctOf(d1) + 50 * pctOf(d2) + 30 * pctOf(d3)) / 180 * 10) / 10);
  assert.equal(v1.missingManHours, 1);
  assert.deepStrictEqual(p.byVendor.map((r) => r.label), ["Alpha Vendor", "Beta Vendor", "Review agent"]);
  assert.equal(p.byField, null, "no field chosen");
});

test("progress: by a chosen field (class, final status or a custom field); blanks group as '(none)'", () => {
  const { db, M, PV } = fixture();
  const byClass = plain(PV.progressData(db, ASOF, "docClass").byField);
  assert.equal(byClass.label, "Class");
  assert.deepStrictEqual(byClass.rows.map((r) => [r.label, r.docs, r.manHours]), [["DD", 1, 50], ["VD", 5, 160]]);
  M.addCustomField(db, { label: "Area", type: "text" });
  const cf = db.settings.customFields[0];
  M.update(db, "documents", db.documents[0].id, { custom: { [cf.id]: "North" } });
  const byArea = plain(PV.progressData(db, ASOF, "custom:" + cf.id).byField);
  assert.equal(byArea.label, "Area");
  assert.deepStrictEqual(byArea.rows.map((r) => [r.label, r.docs]), [["North", 1], ["(none)", 5]]);
  assert.deepStrictEqual(plain(PV.groupFields(db).map((f) => f.key)), ["originator", "docClass", "targetFinal", "custom:" + cf.id]);
});

test("summary and progress read only what the user reads: a vendor never counts another vendor's documents", () => {
  const { E, db, PV } = fixture();
  const v = E.scope.forUser(db, VENDOR1);
  const s = plain(PV.summaryData(v, ASOF));
  const p = plain(PV.progressData(v, ASOF));
  assert.equal(s.total, 4);
  assert.deepStrictEqual(p.byVendor.map((r) => r.label), ["Alpha Vendor"]);
  assert.ok(!s.byFinal.some((x) => x.label === "IFI"), "V2-001 is vendor 2's");
});

test("monthly line: one point per month, the month-end percent as progress.monthly gives it", () => {
  const { E, db, PV } = fixture();
  const range = plain(PV.monthRange(db, ASOF));
  assert.deepStrictEqual(range, ["2026-01", "2026-03"], "from the first month with a record to the as-of month");
  const m = plain(PV.monthlyData(db, "2026-01", "2026-03"));
  assert.equal(m.hidden, false);
  assert.equal(m.points.length, 3);
  assert.deepStrictEqual(m.points, plain(E.progress.monthly(db, "2026-01", "2026-03")));
});

test("monthly line: hidden with a note once it takes over 2 s", () => {
  const { db, PV } = fixture();
  let t = 0;
  const m = plain(PV.monthlyData(db, "2026-01", "2026-03", { now: () => (t += 1500) }));
  assert.equal(m.hidden, true);
  assert.equal(m.note, "Monthly line hidden: too many documents");
  assert.equal(m.points, undefined);
});

test("status changes: the last 50 rows as date, doc, from -> to, by", () => {
  const { PV } = fixture();
  const rows = [];
  for (let i = 0; i < 60; i++) rows.push({ id: "s" + i, at: "2026-03-01 10:00:00.000Z", username: "dcc1", role: "dcc", docNo: "D-" + i, key: "x", summary: "", details: { from: "With controller", to: "Under review" } });
  const out = plain(PV.statusRows(rows));
  assert.equal(out.length, 50);
  assert.deepStrictEqual(out[0], { date: "2026-03-01", docNo: "D-0", from: "With controller", to: "Under review", by: "dcc1" });
});

test("monthly cache: one replay per db version and date; once hidden for size it stays hidden", () => {
  const { db, PV } = fixture();
  const cache = PV.monthlyCache();
  let calls = 0;
  const fast = { now: () => { calls++; return 0; } };
  const a = cache.get(db, 1, "2026-03-15", fast);
  const n = calls;
  assert.ok(n > 0);
  assert.strictEqual(cache.get(db, 1, "2026-03-15", fast), a, "same version and date: no replay");
  assert.equal(calls, n);
  cache.get(db, 2, "2026-03-15", fast);
  assert.ok(calls > n, "a new version replays");
  let t = 0;
  const slow = cache.get(db, 3, "2026-03-15", { now: () => (t += 1500) });
  assert.equal(slow.hidden, true);
  const after = calls;
  const again = cache.get(db, 4, "2026-03-15", fast);
  assert.equal(again.hidden, true, "hidden for the rest of the session");
  assert.equal(calls, after, "no replay once hidden");
});
