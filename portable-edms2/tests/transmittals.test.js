// Transmittals tab: the pure helpers (list rows, form presets, building action arguments).
// Rendering is covered by the smoke tests; the full cycle below runs the same path as the forms:
// form state -> buildArgs -> EDMS.actions -> EDMS.status.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js",
  "core/query.js", "core/progress.js", "ui/dom.js", "ui/transmittals.js"];

function world() {
  const E = load(FILES);
  const M = E.model;
  const db = M.createEmptyDb("P");
  const ven = M.add(db, "parties", { name: "Vendor Co", kind: "originator" });
  const other = M.add(db, "parties", { name: "Other Co", kind: "originator" });
  const d1 = M.add(db, "documents", { docNo: "D-1", title: "Pump", originatorId: ven.id, targetFinal: "AFC" });
  const d2 = M.add(db, "documents", { docNo: "D-2", title: "Valve", originatorId: ven.id, targetFinal: "AFD" });
  const d3 = M.add(db, "documents", { docNo: "D-3", title: "Tank", originatorId: other.id, targetFinal: "AFC" });
  return { E, M, T: E.ui.transmittals, db, ven, other, d1, d2, d3 };
}
function run(t, kind, form) {
  const args = t.T.buildArgs(t.db, kind, form);
  return t.E.actions[t.T.ACTION[kind]](t.db, args);
}
function code(fn) { try { fn(); } catch (e) { return e.code; } return "no throw"; }

test("transmittals: full cycle through the form path ends Closed – AFC", () => {
  const t = world();
  const st = () => t.E.status.of(t.db, t.d1.id, "2026-03-31");
  run(t, "fromOriginator", { date: "2026-01-05", partyId: t.ven.id, purpose: "IFR",
    items: [{ docId: t.d1.id, rev: "A", purpose: "IFR", file: "files/D-1_A.pdf" }] });
  assert.equal(st().state, "WITH_CTRL");
  run(t, "toReviewers", { date: "2026-01-06", reviewers: ["A", "B"], items: [{ docId: t.d1.id, revId: t.T.latestRevId(t.db, t.d1.id, "2026-01-06") }] });
  assert.equal(st().state, "UNDER_REVIEW");
  const revA = t.T.latestRevId(t.db, t.d1.id, "2026-01-20");
  assert.equal(t.T.pendingRevId(t.db, t.d1.id, "A", "2026-01-20"), revA);
  run(t, "fromReviewer", { date: "2026-01-20", reviewer: "A", items: [{ docId: t.d1.id, revId: revA, result: "AP" }] });
  run(t, "fromReviewer", { date: "2026-01-21", reviewer: "B", items: [{ docId: t.d1.id, revId: t.T.pendingRevId(t.db, t.d1.id, "B", "2026-01-21"), result: "AN" }] });
  assert.equal(st().state, "REVISE");
  const preset = t.T.revisePreset(t.db, t.ven.id, "2026-01-22");
  assert.deepStrictEqual(plain(preset), [{ docId: t.d1.id, revId: revA }]);
  run(t, "toOriginator", { date: "2026-01-22", partyId: t.ven.id, items: preset });
  const open = t.T.openCrs(t.db, t.d1.id);
  assert.equal(open.length, 1);
  assert.equal(open[0].reviewer, "B");
  run(t, "fromOriginator", { date: "2026-02-01", partyId: t.ven.id,
    items: [{ docId: t.d1.id, rev: t.T.suggestNextRev("A"), purpose: "IFA", reply: true, answersCrsIds: [open[0].id] }] });
  assert.equal(t.db.replySheets.length, 1);
  assert.deepStrictEqual(plain(t.T.openCrs(t.db, t.d1.id)), []);
  const revB = t.T.latestRevId(t.db, t.d1.id, "2026-02-02");
  run(t, "toReviewers", { date: "2026-02-02", reviewers: ["B"], items: [{ docId: t.d1.id, revId: revB }] });
  assert.equal(t.T.pendingRevId(t.db, t.d1.id, "B", "2026-02-10"), revB);
  assert.equal(t.T.pendingRevId(t.db, t.d1.id, "A", "2026-02-10"), null, "A's AP carries; nothing pending with A");
  run(t, "fromReviewer", { date: "2026-02-10", reviewer: "B", items: [{ docId: t.d1.id, revId: revB, result: "AP" }] });
  assert.equal(st().state, "CLOSED");
  assert.equal(st().stateLabel, "Closed – AFC");
});

test("transmittals: listRows newest first, with direction and party filters", () => {
  const t = world();
  run(t, "fromOriginator", { date: "2026-01-05", partyId: t.ven.id, items: [{ docId: t.d1.id, rev: "A", purpose: "IFR" }, { docId: t.d2.id, rev: "A", purpose: "IFR" }] });
  run(t, "fromOriginator", { date: "2026-01-05", partyId: t.other.id, items: [{ docId: t.d3.id, rev: "0", purpose: "IFR" }] });
  run(t, "toReviewers", { date: "2026-01-07", reviewers: ["A", "B"], items: [{ docId: t.d1.id, revId: t.T.latestRevId(t.db, t.d1.id) }] });
  const all = t.T.listRows(t.db, {});
  assert.deepStrictEqual(plain(all.map((r) => r.number)), ["TR-OUT-0002", "TR-OUT-0001", "TR-IN-0002", "TR-IN-0001"]);
  assert.equal(all[3].from, "Vendor Co");
  assert.equal(all[3].to, "Document controller");
  assert.equal(all[3].count, 2);
  assert.equal(all[0].to, "Client");
  assert.deepStrictEqual(plain(t.T.listRows(t.db, { dir: "in" }).map((r) => r.number)), ["TR-IN-0002", "TR-IN-0001"]);
  assert.deepStrictEqual(plain(t.T.listRows(t.db, { partyId: t.other.id }).map((r) => r.number)), ["TR-IN-0002"]);
  assert.deepStrictEqual(plain(t.T.listRows(t.db, { dir: "out", partyId: "p_A" }).map((r) => r.number)), ["TR-OUT-0001"]);
});

test("transmittals: buildArgs refuses documents without a revision and documents listed twice", () => {
  const t = world();
  assert.equal(code(() => t.T.buildArgs(t.db, "toReviewers", { date: "2026-01-06", reviewers: ["A"], items: [{ docId: t.d1.id, revId: null }] })), "NO_REVISION");
  run(t, "fromOriginator", { date: "2026-01-05", partyId: t.ven.id, items: [{ docId: t.d1.id, rev: "A", purpose: "IFR" }] });
  const revId = t.T.latestRevId(t.db, t.d1.id);
  assert.equal(code(() => t.T.buildArgs(t.db, "toReviewers", { date: "2026-01-06", reviewers: ["A"], items: [{ docId: t.d1.id, revId }, { docId: t.d1.id, revId }] })), "DUPLICATE");
  let msg = ""; try { t.T.buildArgs(t.db, "toOriginator", { date: "2026-01-06", partyId: t.ven.id, items: [{ docId: t.d2.id }] }); } catch (e) { msg = e.message; }
  assert.equal(msg, "D-2 has no revision yet");
  assert.equal(code(() => t.T.buildArgs(t.db, "toReviewers", { date: "2026-01-06", reviewers: ["A"], items: [] })), "REQUIRED");
});

test("transmittals: buildArgs maps each form to its action's arguments", () => {
  const t = world();
  const a1 = t.T.buildArgs(t.db, "fromOriginator", { number: " TR-IN-0100 ", date: "2026-01-05", partyId: t.ven.id, purpose: "IFR", file: " files/tr.pdf ", notes: "n",
    items: [{ docId: t.d1.id, rev: " A ", purpose: "IFR", file: "", reply: true, replyNumber: "", answersCrsIds: ["x"] }, { docId: t.d2.id, rev: "A", purpose: "IFA" }] });
  assert.deepStrictEqual(plain(a1), { number: "TR-IN-0100", date: "2026-01-05", fromId: t.ven.id, purpose: "IFR", file: "files/tr.pdf", notes: "n",
    items: [{ docId: t.d1.id, rev: "A", purpose: "IFR", file: null, reply: { number: null, answersCrsIds: ["x"] } }, { docId: t.d2.id, rev: "A", purpose: "IFA", file: null }] });
  run(t, "fromOriginator", { date: "2026-01-05", partyId: t.ven.id, items: [{ docId: t.d1.id, rev: "A", purpose: "IFR" }] });
  const revId = t.T.latestRevId(t.db, t.d1.id);
  const a2 = t.T.buildArgs(t.db, "toReviewers", { date: "2026-01-06", reviewers: ["A", "B"], numbers: { A: "X-1", B: "" }, items: [{ docId: t.d1.id, revId }] });
  assert.deepStrictEqual(plain(a2), { date: "2026-01-06", reviewers: ["A", "B"], numbers: { A: "X-1", B: null }, purpose: "", file: null, notes: "", items: [{ docId: t.d1.id, revId }] });
  const a3 = t.T.buildArgs(t.db, "fromReviewer", { date: "2026-01-20", reviewer: "B", items: [{ docId: t.d1.id, revId, result: "AN", crsNumber: "", file: "f.pdf" }] });
  assert.deepStrictEqual(plain(a3), { number: null, date: "2026-01-20", reviewer: "B", file: null, notes: "", items: [{ docId: t.d1.id, revId, result: "AN", crsNumber: null, file: "f.pdf" }] });
  const a4 = t.T.buildArgs(t.db, "toOriginator", { date: "2026-01-22", partyId: t.ven.id, items: [{ docId: t.d1.id, revId }] });
  assert.equal(a4.toId, t.ven.id);
});

test("transmittals: pendingWith lists what a reviewer still has; withController what is waiting to be sent", () => {
  const t = world();
  run(t, "fromOriginator", { date: "2026-01-05", partyId: t.ven.id, items: [{ docId: t.d1.id, rev: "A", purpose: "IFR" }, { docId: t.d2.id, rev: "A", purpose: "IFR" }] });
  assert.deepStrictEqual(plain(t.T.withController(t.db, "2026-01-06").map((x) => x.docId).sort()), [t.d1.id, t.d2.id].sort());
  run(t, "toReviewers", { date: "2026-01-06", reviewers: ["A"], items: [{ docId: t.d1.id, revId: t.T.latestRevId(t.db, t.d1.id) }] });
  assert.deepStrictEqual(plain(t.T.pendingWith(t.db, "A", "2026-01-07").map((x) => x.docId)), [t.d1.id]);
  assert.deepStrictEqual(plain(t.T.pendingWith(t.db, "B", "2026-01-07")), []);
  assert.deepStrictEqual(plain(t.T.pendingWith(t.db, "A", "2026-01-05")), [], "as of the form's date, not later");
});

test("transmittals: suggestNextRev counts letters and numbers, else blank", () => {
  const { T } = world();
  assert.equal(T.suggestNextRev("A"), "B");
  assert.equal(T.suggestNextRev("c"), "d");
  assert.equal(T.suggestNextRev("0"), "1");
  assert.equal(T.suggestNextRev("09"), "10");
  assert.equal(T.suggestNextRev("01"), "02");
  assert.equal(T.suggestNextRev("Z"), "");
  assert.equal(T.suggestNextRev("A1"), "");
  assert.equal(T.suggestNextRev(null), "A");
});

test("transmittals: buildArgs asks for the originator and a valid date in people's words", () => {
  const t = world();
  const msg = (kind, form) => { try { t.T.buildArgs(t.db, kind, form); } catch (e) { return e.code + ": " + e.message; } return "no throw"; };
  assert.equal(msg("fromOriginator", { date: "2026-01-05", partyId: "", items: [{ docId: t.d1.id, rev: "A", purpose: "IFR" }] }), "REQUIRED: Choose the originator");
  assert.equal(msg("toOriginator", { date: "2026-01-05", items: [{ docId: t.d1.id, revId: "x" }] }), "REQUIRED: Choose the originator");
  assert.equal(msg("fromReviewer", { date: "", reviewer: "A", items: [{ docId: t.d1.id, revId: "x", result: "AP" }] }), "BAD_DATE: Enter a valid date");
  assert.equal(msg("toReviewers", { date: "2026-02-30", reviewers: ["A"], items: [{ docId: t.d1.id, revId: "x" }] }), "BAD_DATE: Enter a valid date");
});

// ---- WP6 hardening: presets on large projects --------------------------------------------
function sample() {
  const fs = require("node:fs"), path = require("node:path");
  const E = load(FILES);
  const text = fs.readFileSync(path.join(__dirname, "fixtures", "sample-data.js"), "utf8");
  const db = E.model.migrate(JSON.parse(text.replace(/^\s*window\.EDMS_DATA\s*=\s*/, "").replace(/;\s*$/, "")));
  return { E, T: E.ui.transmittals, db };
}

test("transmittals: an index gives the same revisions, pending revisions and open sheets as a full scan", () => {
  const { T, db } = sample();
  const ix = T.buildIndex(db);
  let pending = 0;
  for (const asOf of ["2026-08-15", "2026-10-01", undefined]) {
    for (const d of db.documents) {
      assert.deepStrictEqual(plain(T.revisionsOf(db, d.id, asOf, ix)), plain(T.revisionsOf(db, d.id, asOf)));
      assert.equal(T.latestRevId(db, d.id, asOf, ix), T.latestRevId(db, d.id, asOf));
      for (const x of ["A", "B"]) {
        const p = T.pendingRevId(db, d.id, x, asOf, ix);
        assert.equal(p, T.pendingRevId(db, d.id, x, asOf));
        if (p) pending++;
      }
    }
  }
  assert.ok(pending > 20, "the sample has documents pending with reviewers (" + pending + ")");
  for (const d of db.documents) assert.deepStrictEqual(plain(T.openCrs(db, d.id, ix)), plain(T.openCrs(db, d.id)));
  for (const x of ["A", "B"]) {
    const slow = [];
    db.documents.forEach((d) => { const r = T.pendingRevId(db, d.id, x, "2026-10-01"); if (r) slow.push({ docId: d.id, revId: r }); });
    assert.deepStrictEqual(plain(T.pendingWith(db, x, "2026-10-01")), slow);
  }
});

test("performance: 'Add all pending with this reviewer' on 10,000 docs x 5 revisions (< 1 s with EDMS_PERF_STRICT=1)", (t) => {
  const E = load(FILES), T = E.ui.transmittals;
  const db = E.model.createEmptyDb("P");
  const day = (n) => new Date(Date.UTC(2026, 0, 1) + n * 86400000).toISOString().slice(0, 10);
  let tr = 0, crs = 0;
  for (let i = 0; i < 10000; i++) {
    const docId = "doc_" + i;
    db.documents.push({ id: docId, docNo: "D-" + i, title: "", originatorId: null, docClass: null, targetFinal: "AFC", custom: {}, createdAt: day(0) });
    for (let r = 0; r < 5; r++) db.revisions.push({ id: docId + "_r" + r, docId, rev: String(r), purpose: "IFR", date: day(r * 20 + (i % 7)), trInId: null, file: null });
  }
  for (let r = 0; r < 5; r++) {
    for (let start = 0; start < 10000; start += 50) {
      for (const x of ["A", "B"]) {
        const items = [];
        for (let i = start; i < start + 50; i++) items.push({ docId: "doc_" + i, revId: "doc_" + i + "_r" + r });
        db.transmittals.push({ id: "tr_" + (++tr), number: "TR-OUT-" + tr, direction: "out", date: day(r * 20 + 8), fromId: "p_CTRL", toId: "p_" + x, purpose: "", items, file: null, notes: "" });
        for (let i = start; i < start + 50; i += 2) db.commentSheets.push({ id: "crs_" + (++crs), number: "CRS-" + crs, docId: "doc_" + i, revId: "doc_" + i + "_r" + r, reviewer: x, result: "AN", date: day(r * 20 + 15), trId: null, file: null });
      }
    }
  }
  // CPU time, like the status.all test: 1 s strict, a 3 s ceiling in the shared full suite.
  const budget = process.env.EDMS_PERF_STRICT ? 1000 : 3000;
  const c0 = process.cpuUsage();
  const list = T.pendingWith(db, "A", day(90));
  const c = process.cpuUsage(c0), ms = Math.round((c.user + c.system) / 1000);
  t.diagnostic("pendingWith CPU " + ms + " ms");
  assert.equal(list.length, 10000, "rev 4 went out on day 88; its sheets come on day 95");
  assert.ok(ms < budget, "took " + ms + " ms of CPU (budget " + budget + " ms)");
});
