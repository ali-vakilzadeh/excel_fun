const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js"];

// Scenario builder: one project, one vendor, helpers that go through EDMS.actions.
function world(targetFinal) {
  const E = load(FILES);
  const M = E.model, A = E.actions;
  const db = M.createEmptyDb("P");
  const ven = M.add(db, "parties", { name: "Vendor", kind: "originator" });
  const doc = M.add(db, "documents", { docNo: "DOC-001", targetFinal: targetFinal || "AFC", originatorId: ven.id, createdAt: "2026-10-01" });
  const w = {
    E, M, A, db, doc,
    recv(rev, date, purpose) {
      return A.receiveFromOriginator(db, { date, fromId: ven.id, items: [{ docId: doc.id, rev, purpose: purpose || "IFR" }] }).revisions[0];
    },
    send(reviewers, revision, date) {
      return A.sendToReviewers(db, { reviewers, date, items: [{ docId: doc.id, revId: revision.id }] });
    },
    ret(reviewer, revision, result, date) {
      return A.receiveFromReviewer(db, { reviewer, date, items: [{ docId: doc.id, revId: revision.id, result }] }).commentSheets[0];
    },
    st(asOf) { return E.status.of(db, doc.id, asOf); }
  };
  return w;
}
function expectState(s, state, ball, label) {
  assert.equal(s.state, state, "state");
  assert.equal(s.ball, ball, "ball");
  if (label !== undefined) assert.equal(s.stateLabel, label, "stateLabel");
}

test("no revisions -> AWAIT_ORIG / Originator, days since createdAt", () => {
  const w = world();
  const s = w.st("2026-10-11");
  expectState(s, "AWAIT_ORIG", "Originator", "Awaiting originator");
  assert.equal(s.latestRev, null);
  assert.equal(s.sinceDate, "2026-10-01");
  assert.equal(s.daysWaiting, 10);
  assert.equal(s.closed, false);
  assert.equal(s.lastEvent, null);
});

test("main cycle with carry-forward and as-of replay", () => {
  const w = world();
  const revA = w.recv("A", "2026-11-01");
  let s = w.st("2026-11-05");
  expectState(s, "WITH_CTRL", "Controller", "With controller");
  assert.equal(s.daysWaiting, 4);
  assert.equal(s.latestRev.rev, "A");
  assert.equal(s.latestPurpose, "IFR");

  w.send(["A", "B"], revA, "2026-11-02");
  s = w.st("2026-11-05");
  expectState(s, "UNDER_REVIEW", "A+B", "Under review");
  assert.equal(s.sinceDate, "2026-11-02");
  assert.equal(s.daysWaiting, 3);
  assert.equal(s.reviewers.A.pending, true);
  assert.equal(s.reviewers.A.sentTrNumber, "TR-OUT-0001");
  assert.equal(s.reviewers.B.sentTrNumber, "TR-OUT-0002");

  w.ret("A", revA, "AP", "2026-11-10");
  expectState(w.st("2026-11-10"), "UNDER_REVIEW", "B");

  w.ret("B", revA, "AN", "2026-11-12");
  s = w.st("2026-11-13");
  expectState(s, "REVISE", "Originator", "Revise – AN");
  assert.equal(s.sinceDate, "2026-11-12");
  assert.deepStrictEqual(plain(s.lastEvent), { type: "CRS", number: "CRS-0002", date: "2026-11-12" });
  assert.equal(s.reviewers.A.result, "AP");
  assert.equal(s.reviewers.B.result, "AN");
  assert.equal(s.reviewers.B.resultRev, "A");

  const revB = w.recv("B", "2026-11-20", "IFA");
  expectState(w.st("2026-11-20"), "WITH_CTRL", "Controller");
  w.send(["B"], revB, "2026-11-21");
  expectState(w.st("2026-11-21"), "UNDER_REVIEW", "B");
  w.ret("B", revB, "AP", "2026-11-28");
  s = w.st("2026-11-30");
  expectState(s, "CLOSED", "", "Closed – AFC");
  assert.equal(s.closed, true);
  assert.equal(s.finalStatus, "AFC");
  assert.equal(s.finalDate, "2026-11-28");
  assert.equal(s.daysWaiting, null);
  assert.equal(s.reissuedRev, null);

  expectState(w.st("2026-11-11"), "UNDER_REVIEW", "B");
  expectState(w.st("2026-11-12"), "REVISE", "Originator", "Revise – AN");
  expectState(w.st("2026-10-15"), "AWAIT_ORIG", "Originator");
});

test("pending reviewer blocks the FIRST closure", () => {
  const w = world();
  const revA = w.recv("A", "2026-11-01");
  w.send(["A", "B"], revA, "2026-11-02");
  w.ret("A", revA, "AP", "2026-11-05");
  w.ret("B", revA, "AN", "2026-11-06");
  const revB = w.recv("B", "2026-11-10");
  w.send(["A", "B"], revB, "2026-11-11");
  w.ret("B", revB, "AP", "2026-11-15");
  let s = w.st("2026-11-16");
  expectState(s, "UNDER_REVIEW", "A");
  assert.equal(s.closed, false);
  w.ret("A", revB, "AP", "2026-11-18");
  s = w.st("2026-11-20");
  expectState(s, "CLOSED", "");
  assert.equal(s.finalDate, "2026-11-18");
});

test("RF3: CRS entered before the TR out of the same date -> not pending", () => {
  const w = world();
  w.M.setReviewerEnabled(w.db, "B", false);
  const revA = w.recv("A", "2026-11-01");
  w.ret("A", revA, "AP", "2026-11-03");
  w.send(["A"], revA, "2026-11-03");
  const s = w.st("2026-11-04");
  assert.equal(s.reviewers.A.pending, false);
  expectState(s, "CLOSED", "");
  assert.equal(s.finalDate, "2026-11-03");
});

test("answer to a later revision clears an older unanswered one", () => {
  const w = world();
  const revA = w.recv("A", "2026-11-01");
  w.send(["A", "B"], revA, "2026-11-02");
  w.ret("A", revA, "AP", "2026-11-04");
  const revB = w.recv("B", "2026-11-06");
  w.send(["B"], revB, "2026-11-07");
  w.ret("B", revB, "AP", "2026-11-09");
  const s = w.st("2026-11-10");
  assert.equal(s.reviewers.B.pending, false);
  expectState(s, "CLOSED", "");
  assert.equal(s.finalDate, "2026-11-09");
});

test("IFI document closes on receipt", () => {
  const w = world("IFI");
  w.recv("0", "2026-11-03", "IFI");
  const s = w.st("2026-11-05");
  expectState(s, "CLOSED", "", "Closed – IFI");
  assert.equal(s.finalStatus, "IFI");
  assert.equal(s.finalDate, "2026-11-03");
  expectState(w.st("2026-11-02"), "AWAIT_ORIG", "Originator");
});

test("re-issue after closure keeps final; new RJ reopens", () => {
  const w = world();
  const revA = w.recv("A", "2026-11-01");
  w.send(["A", "B"], revA, "2026-11-02");
  w.ret("A", revA, "AP", "2026-11-05");
  w.ret("B", revA, "AP", "2026-11-06");
  expectState(w.st("2026-11-07"), "CLOSED", "", "Closed – AFC");
  const revC = w.recv("C", "2026-12-01");
  let s = w.st("2026-12-01");
  expectState(s, "CLOSED", "", "Closed – AFC · re-issued Rev C");
  assert.equal(s.reissuedRev, "C");
  assert.equal(s.finalDate, "2026-11-06");
  w.send(["A"], revC, "2026-12-02");
  s = w.st("2026-12-03");
  assert.equal(s.stateLabel, "Closed – AFC · re-issued Rev C (under review)");
  assert.equal(s.reviewers.A.pending, true);
  w.ret("A", revC, "RJ", "2026-12-05");
  s = w.st("2026-12-06");
  expectState(s, "REVISE", "Originator", "Revise – RJ");
  assert.equal(s.closed, false);
  assert.equal(s.finalDate, null);
});

test("RF5: switching B off recomputes immediately", () => {
  const w = world();
  const revA = w.recv("A", "2026-11-01");
  w.send(["A", "B"], revA, "2026-11-02");
  w.ret("A", revA, "AP", "2026-11-05");
  w.ret("B", revA, "RJ", "2026-11-06");
  expectState(w.st("2026-11-07"), "REVISE", "Originator", "Revise – RJ");
  w.M.setReviewerEnabled(w.db, "B", false);
  const s = w.st("2026-11-07");
  expectState(s, "CLOSED", "");
  assert.equal(s.finalDate, "2026-11-05");
  assert.equal(s.reviewers.B.enabled, false);
});

test("two non-approving codes are listed A then B", () => {
  const w = world();
  const revA = w.recv("A", "2026-11-01");
  w.send(["A", "B"], revA, "2026-11-02");
  w.ret("A", revA, "RJ", "2026-11-05");
  w.ret("B", revA, "AN", "2026-11-06");
  assert.equal(w.st("2026-11-07").stateLabel, "Revise – RJ/AN");
});

test("unknown result code (removed from list) counts as not approving", () => {
  const w = world();
  w.M.setReviewerEnabled(w.db, "B", false);
  const revA = w.recv("A", "2026-11-01");
  w.send(["A"], revA, "2026-11-02");
  w.ret("A", revA, "AN", "2026-11-05");
  w.db.settings.lists.reviewResult = w.db.settings.lists.reviewResult.filter(r => r.code !== "AN");
  expectState(w.st("2026-11-06"), "REVISE", "Originator", "Revise – AN");
});

test("of() equals all() at several dates; asOf defaults to today", () => {
  const w = world();
  const revA = w.recv("A", "2026-11-01");
  w.send(["A", "B"], revA, "2026-11-02");
  w.ret("A", revA, "AP", "2026-11-05");
  const d2 = w.M.add(w.db, "documents", { docNo: "DOC-002", createdAt: "2026-10-01" });
  for (const d of ["2026-10-20", "2026-11-03", "2026-11-06"]) {
    const all = w.E.status.all(w.db, d);
    assert.deepStrictEqual(plain(all[w.doc.id]), plain(w.st(d)));
    assert.deepStrictEqual(plain(all[d2.id]), plain(w.E.status.of(w.db, d2.id, d)));
  }
  assert.equal(w.E.status.of(w.db, w.doc.id).asOf, w.E.util.today());
});

test("performance: status.all on 10,000 docs x 5 revisions (< 1 s with EDMS_PERF_STRICT=1)", (t) => {
  const E = load(FILES);
  const db = E.model.createEmptyDb("P");
  const day = (n) => new Date(Date.UTC(2026, 0, 1) + n * 86400000).toISOString().slice(0, 10);
  const results = ["AP", "AN", "RJ"];
  let tr = 0, crs = 0;
  for (let i = 0; i < 10000; i++) {
    const docId = "doc_" + i;
    db.documents.push({ id: docId, docNo: "D-" + i, title: "", originatorId: null, docClass: null, targetFinal: i % 10 ? "AFC" : "IFI", custom: {}, createdAt: day(0) });
    for (let r = 0; r < 5; r++) {
      const revId = docId + "_r" + r;
      db.revisions.push({ id: revId, docId, rev: String(r), purpose: "IFR", date: day(r * 20 + (i % 7)), trInId: null, file: null });
    }
  }
  // Outgoing TRs of 50 items to A and B, comment sheets from both.
  for (let r = 0; r < 5; r++) {
    for (let start = 0; start < 10000; start += 50) {
      for (const x of ["A", "B"]) {
        const items = [];
        for (let i = start; i < start + 50; i++) items.push({ docId: "doc_" + i, revId: "doc_" + i + "_r" + r });
        db.transmittals.push({ id: "tr_" + (++tr), number: "TR-OUT-" + tr, direction: "out", date: day(r * 20 + 8), fromId: "p_CTRL", toId: "p_" + x, purpose: "", items, file: null, notes: "" });
        for (let i = start; i < start + 50; i += 2) {
          db.commentSheets.push({ id: "crs_" + (++crs), number: "CRS-" + crs, docId: "doc_" + i, revId: "doc_" + i + "_r" + r, reviewer: x, result: results[(i + r) % 3], date: day(r * 20 + 15), trId: null, file: null });
        }
      }
    }
  }
  // CPU time of this process, not wall time. The 1 s requirement is checked with EDMS_PERF_STRICT=1
  // (run alone); in the full suite, Chrome from the smoke tests shares the cores, so the default
  // budget is a 3 s ceiling that still catches algorithmic regressions.
  const budget = process.env.EDMS_PERF_STRICT ? 1000 : 3000;
  const c0 = process.cpuUsage();
  const all = E.status.all(db, day(200));
  const c = process.cpuUsage(c0), ms = Math.round((c.user + c.system) / 1000);
  t.diagnostic("status.all CPU " + ms + " ms");
  assert.equal(Object.keys(all).length, 10000);
  assert.ok(ms < budget, "took " + ms + " ms of CPU (budget " + budget + " ms)");
});

test("answer recorded without an outgoing TR counts as sent (history back-fill)", () => {
  const w = world();
  const revA = w.recv("A", "2026-11-01");
  w.ret("B", revA, "RJ", "2026-11-05");
  w.ret("A", revA, "AP", "2026-11-05");
  const s = w.st("2026-11-06");
  expectState(s, "REVISE", "Originator", "Revise – RJ");
  assert.equal(s.reviewers.B.pending, false);
  const revB = w.recv("B", "2026-11-10");
  expectState(w.st("2026-11-11"), "WITH_CTRL", "Controller");
  assert.ok(revB);
});

// ---- v2 (WP1 T1.2): reviewers never review their own documents; Commented ------------------
function agentDoc() {
  const E = load(FILES);
  const M = E.model, A = E.actions;
  const db = M.createEmptyDb("P");
  const doc = M.add(db, "documents", { docNo: "AG-001", targetFinal: "AFC", originatorId: "p_A", createdAt: "2026-10-01" });
  const rev = A.receiveFromOriginator(db, { date: "2026-10-02", fromId: "p_A", items: [{ docId: doc.id, rev: "A", purpose: "IFR" }] }).revisions[0];
  return { E, M, A, db, doc, rev, st: (asOf) => E.status.of(db, doc.id, asOf) };
}

test("own document: an agent-originated document is reviewed by B only and closes on B's approval", () => {
  const t = agentDoc();
  t.A.sendToReviewers(t.db, { reviewers: ["B"], date: "2026-10-03", items: [{ docId: t.doc.id, revId: t.rev.id }] });
  expectState(t.st("2026-10-04"), "UNDER_REVIEW", "B", "Under review");
  t.A.receiveFromReviewer(t.db, { reviewer: "B", date: "2026-10-05", items: [{ docId: t.doc.id, revId: t.rev.id, result: "AP" }] });
  const s = t.st("2026-10-06");
  expectState(s, "CLOSED", "", "Closed – AFC");
  assert.equal(s.reviewers.A.enabled, false);
  assert.equal(s.reviewers.B.enabled, true);
});

test("own document: sent to A by mistake, A is not pending and does not hold the ball", () => {
  const t = agentDoc();
  t.A.sendToReviewers(t.db, { reviewers: ["A", "B"], date: "2026-10-03", items: [{ docId: t.doc.id, revId: t.rev.id }] });
  let s = t.st("2026-10-04");
  expectState(s, "UNDER_REVIEW", "B", "Under review");
  assert.equal(s.reviewers.A.pending, false);
  assert.equal(s.reviewers.A.sentDate, null);
  t.A.receiveFromReviewer(t.db, { reviewer: "B", date: "2026-10-05", items: [{ docId: t.doc.id, revId: t.rev.id, result: "AP" }] });
  s = t.st("2026-10-06");
  expectState(s, "CLOSED", "", "Closed – AFC");
  assert.deepStrictEqual(plain(t.E.status.all(t.db, "2026-10-06")[t.doc.id]), plain(s));
});

test("own document: with B switched off nobody may review it, so it stays with the controller", () => {
  const t = agentDoc();
  t.M.setReviewerEnabled(t.db, "B", false);
  const s = t.st("2026-10-04");
  expectState(s, "WITH_CTRL", "Controller", "With controller");
  assert.equal(s.closed, false);
});

test("a vendor document still needs both reviewers", () => {
  const w = world("AFC");
  const r = w.recv("A", "2026-11-01");
  w.send(["A", "B"], r, "2026-11-02");
  w.ret("B", r, "AP", "2026-11-03");
  expectState(w.st("2026-11-04"), "UNDER_REVIEW", "A");
});

test("Commented (CM) does not approve: REVISE, 'Revise – CM', ball Originator", () => {
  const w = world("AFC");
  const r = w.recv("A", "2026-11-01");
  w.send(["A", "B"], r, "2026-11-02");
  w.ret("A", r, "CM", "2026-11-03");
  w.ret("B", r, "AP", "2026-11-03");
  expectState(w.st("2026-11-04"), "REVISE", "Originator", "Revise – CM");
});
