// Document panel: the pure helpers (timeline, file links). Rendering is covered by the smoke tests.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js",
  "ui/dom.js", "ui/doc-panel.js"];

function world() {
  const E = load(FILES);
  const M = E.model, A = E.actions;
  const db = M.createEmptyDb("P");
  const vendor = M.add(db, "parties", { name: "Vendor Co", kind: "originator" });
  const doc = M.add(db, "documents", { docNo: "D-1", title: "Pump datasheet", originatorId: vendor.id });
  const r1 = A.receiveFromOriginator(db, { date: "2026-01-05", fromId: vendor.id, items: [{ docId: doc.id, rev: "A", purpose: "IFR", file: "files/D-1_A.pdf" }] });
  const revA = r1.revisions[0];
  A.sendToReviewers(db, { date: "2026-01-06", reviewers: ["A", "B"], items: [{ docId: doc.id, revId: revA.id }] });
  A.receiveFromReviewer(db, { date: "2026-01-20", reviewer: "A", items: [{ docId: doc.id, revId: revA.id, result: "AN" }] });
  const r2 = A.receiveFromOriginator(db, { date: "2026-02-01", fromId: vendor.id, items: [{ docId: doc.id, rev: "B", purpose: "IFA" }] });
  return { E, db, doc, revA, revB: r2.revisions[0], P: E.ui.docPanel };
}

test("docPanel.timeline: groups events by revision, newest revision first, events in date order", () => {
  const { db, doc, P } = world();
  const tl = P.timeline(db, doc.id);
  assert.deepStrictEqual(plain(tl.map((g) => g.rev)), ["B", "A"]);
  const a = tl[1];
  assert.deepStrictEqual(plain(a.events.map((e) => e.type)), ["REV", "TR_IN", "TR_OUT", "TR_OUT", "TR_IN", "CRS"]);
  const crs = a.events[5];
  assert.equal(crs.date, "2026-01-20");
  assert.equal(crs.party, "Review agent");
  assert.equal(crs.result, "AN");
  assert.equal(a.events[0].file, "files/D-1_A.pdf");
  assert.equal(a.events[1].party, "Vendor Co");
  assert.equal(a.events[4].party, "Review agent", "the reviewer's transmittal in");
  // REV + TR_IN for B
  assert.deepStrictEqual(plain(tl[0].events.map((e) => e.type)), ["REV", "TR_IN"]);
});

test("docPanel.timelineCount: every revision, transmittal item and sheet of the document", () => {
  const { db, doc, P } = world();
  // 2 revisions + TR items (2 in from the vendor, 2 out to A and B, 1 in from A) + 1 CRS = 8
  assert.equal(P.timelineCount(P.timeline(db, doc.id)), 8);
});

test("docPanel.fileHref: relative paths and web links only; backslashes become slashes", () => {
  const { P } = world();
  const BS = String.fromCharCode(92);
  assert.equal(P.fileHref("files/D-1 A.pdf"), "files/D-1%20A.pdf");
  assert.equal(P.fileHref("files" + BS + "VD" + BS + "x.pdf"), "files/VD/x.pdf");
  assert.equal(P.fileHref("https://example.com/a.pdf"), "https://example.com/a.pdf");
  assert.equal(P.fileHref("file:///C:/a.pdf"), "file:///C:/a.pdf");
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "vbscript:x", "", null]) {
    assert.equal(P.fileHref(bad), null, String(bad));
  }
});

test("docPanel.friendlyError: no internal ids in messages shown to people", () => {
  const { E, db, doc, P } = world();
  let e1; try { E.model.add(db, "documents", { docNo: "d-1 " }); } catch (e) { e1 = e; }
  assert.equal(P.friendlyError(e1), "Doc No 'd-1' already exists");
  let e2; try { E.model.remove(db, "documents", doc.id); } catch (e) { e2 = e; }
  assert.equal(P.friendlyError(e2), "This document has history (revisions or sheets), so it cannot be deleted.");
});
