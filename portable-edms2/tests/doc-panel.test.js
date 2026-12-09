// Document panel: the pure helpers (timeline, field saves as server ops). Rendering is checked in a browser.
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

// A fake controller: op() records (name, args) and applies record.update locally, as the
// real one does before it sends the op to the server.
function fakeApp(E, db) {
  const calls = [];
  E.app = { state: { db, mode: "edit", today: "2026-03-01" }, op(name, args) {
    calls.push([name, plain(args)]);
    if (name === "record.update") E.model.update(db, args.coll, args.id, args.patch);
    return { result: null, saved: Promise.resolve(true) };
  } };
  return calls;
}

test("docPanel.saveField: a title edit is record.update with the old title as base; a second edit is based on the first", () => {
  const { E, db, doc, P } = world();
  const calls = fakeApp(E, db);
  const seen = plain(doc);
  const spec = { key: "title", label: "Title", kind: "text" };
  assert.equal(P.saveField(doc.id, seen, spec, "Pump datasheet rev").ok, true);
  assert.equal(P.saveField(doc.id, seen, spec, "Pump datasheet 2").ok, true);
  assert.deepStrictEqual(calls, [
    ["record.update", { coll: "documents", id: doc.id, patch: { title: "Pump datasheet rev" }, base: { title: "Pump datasheet" } }],
    ["record.update", { coll: "documents", id: doc.id, patch: { title: "Pump datasheet 2" }, base: { title: "Pump datasheet rev" } }]
  ]);
});

test("docPanel.saveField: man-hours go as a number, a blank list field as null, a custom field with its map as base", () => {
  const { E, db, doc, P } = world();
  const calls = fakeApp(E, db);
  const seen = plain(doc);
  P.saveField(doc.id, seen, { key: "manHours", kind: "number" }, "12.5");
  P.saveField(doc.id, seen, { key: "docClass", kind: "list" }, "");
  P.saveField(doc.id, seen, { key: "cf_1", custom: true, kind: "text" }, "North");
  assert.deepStrictEqual(calls.map((c) => [c[1].patch, c[1].base]), [
    [{ manHours: 12.5 }, { manHours: null }],
    [{ docClass: null }, { docClass: null }],
    [{ custom: { cf_1: "North" } }, { custom: {} }]
  ]);
});

test("docPanel.saveField: a refusal by the local run is a toast, not a throw, and seen keeps the old value", () => {
  const { E, db, doc, P } = world();
  const toasts = [];
  E.ui.toast = (m) => toasts.push(m);
  E.app = { state: { db }, op() { const e = new Error("documents d_1: docNo is required"); e.code = "REQUIRED"; throw e; } };
  const seen = plain(doc);
  assert.equal(P.saveField(doc.id, seen, { key: "docNo", kind: "text" }, "").ok, false);
  assert.equal(seen.docNo, "D-1");
  assert.deepStrictEqual(toasts, ["docNo is required"].map((m) => m.replace(/^docNo /, "Doc No ")));
});

test("docPanel.timeline: a revision lists its files by name", () => {
  const { db, doc, revA, P } = world();
  revA.files = [{ path: "dcc-files/V/D-1/A/a.pdf", name: "a.pdf", size: 3 }, { path: "dcc-files/V/D-1/A/b.dwg", name: "b.dwg", size: 4 }];
  const rev = P.timeline(db, doc.id)[1].events[0];
  assert.deepStrictEqual(plain(rev.files), [{ path: "dcc-files/V/D-1/A/a.pdf", name: "a.pdf" }, { path: "dcc-files/V/D-1/A/b.dwg", name: "b.dwg" }]);
  assert.equal(rev.file, "dcc-files/V/D-1/A/a.pdf");
});

test("docPanel.friendlyError: no internal ids in messages shown to people", () => {
  const { E, db, doc, P } = world();
  let e1; try { E.model.add(db, "documents", { docNo: "d-1 " }); } catch (e) { e1 = e; }
  assert.equal(P.friendlyError(e1), "Doc No 'd-1' already exists");
  let e2; try { E.model.remove(db, "documents", doc.id); } catch (e) { e2 = e; }
  assert.equal(P.friendlyError(e2), "This document has history (revisions or sheets), so it cannot be deleted.");
});

test("docPanel.asBuiltAction: 'mark' for a closed AFC, AFD or AFP document, 'clear' once marked, else none", () => {
  const { E, db, doc, P } = world();
  const M = E.model, A = E.actions;
  const vendor = doc.originatorId;
  const mk = (docNo, targetFinal) => {
    const d = M.add(db, "documents", { docNo, title: docNo, originatorId: vendor, targetFinal });
    const rev = A.receiveFromOriginator(db, { date: "2026-02-02", fromId: vendor, items: [{ docId: d.id, rev: "0", purpose: "IFR" }] }).revisions[0];
    A.sendToReviewers(db, { date: "2026-02-03", reviewers: ["A", "B"], items: [{ docId: d.id, revId: rev.id }] });
    ["A", "B"].forEach((k) => A.receiveFromReviewer(db, { date: "2026-02-10", reviewer: k, items: [{ docId: d.id, revId: rev.id, result: "AP" }] }));
    return d;
  };
  const afc = mk("D-AFC", "AFC"), afp = mk("D-AFP", "AFP"), info = mk("D-INFO", "IFI");
  M.update(db, "documents", doc.id, { targetFinal: "AFD" });
  const at = "2026-03-01";
  assert.equal(P.asBuiltAction(db, afc, at), "mark");
  assert.equal(P.asBuiltAction(db, afp, at), "mark");
  assert.equal(E.status.of(db, info.id, at).closed, true);
  assert.equal(P.asBuiltAction(db, info, at), null, "closed, but not an AFC, AFD or AFP document");
  assert.equal(P.asBuiltAction(db, M.get(db, "documents", doc.id), at), null, "AFD but still under review");
  const marked = M.update(db, "documents", afc.id, { asBuiltDate: "2026-02-20" });
  assert.equal(P.asBuiltAction(db, marked, at), "clear");
});

test("docPanel.timeline: revision, transmittal and comment-sheet notes ride on their group and events, with what to edit", () => {
  const { E, db, doc, revA, P } = world();
  const M = E.model;
  M.update(db, "revisions", revA.id, { note: "Duration: -46\nMDR row 5" });
  const tin = db.transmittals.find((t) => t.direction === "in" && t.items.some((i) => i.revId === revA.id));
  M.update(db, "transmittals", tin.id, { notes: "Created by the MDR migration" });
  const crs = db.commentSheets.find((c) => c.revId === revA.id);
  M.update(db, "commentSheets", crs.id, { note: '** Reviewer A result: "E"' });
  const a = P.timeline(db, doc.id)[1];
  assert.equal(a.note, "Duration: -46\nMDR row 5");
  assert.deepStrictEqual(plain(a.noteRef), { coll: "revisions", id: revA.id, field: "note" });
  const tev = a.events.find((e) => e.type === "TR_IN" && e.number === tin.number);
  assert.equal(tev.note, "Created by the MDR migration");
  assert.deepStrictEqual(plain(tev.noteRef), { coll: "transmittals", id: tin.id, field: "notes" });
  const cev = a.events.find((e) => e.type === "CRS");
  assert.equal(cev.note, '** Reviewer A result: "E"');
  assert.deepStrictEqual(plain(cev.noteRef), { coll: "commentSheets", id: crs.id, field: "note" });
  assert.equal(a.events.find((e) => e.type === "REV").note, undefined, "the revision note is on the group, not repeated on its event");
  assert.equal(P.timeline(db, doc.id)[0].note, "", "a revision without a note");
});

test("docPanel.noteLines: one entry per non-blank line; '**' lines are misfits", () => {
  const { P } = world();
  assert.deepStrictEqual(plain(P.noteLines('** X: "#N/A"\nok')), [{ text: '** X: "#N/A"', misfit: true }, { text: "ok", misfit: false }]);
  assert.deepStrictEqual(plain(P.noteLines("a\r\n\r\n  **b")), [{ text: "a", misfit: false }, { text: "  **b", misfit: true }]);
  assert.deepStrictEqual(plain(P.noteLines("")), []);
  assert.deepStrictEqual(plain(P.noteLines(null)), []);
});

test("docPanel.saveNote: record.update with the old note as base, transmittals by 'notes'", () => {
  const { E, db, revA, P } = world();
  const calls = fakeApp(E, db);
  const tin = db.transmittals.find((t) => t.direction === "in");
  assert.equal(P.saveNote({ coll: "revisions", id: revA.id, field: "note" }, "", "fixed").ok, true);
  assert.equal(P.saveNote({ coll: "transmittals", id: tin.id, field: "notes" }, "", "x").ok, true);
  assert.deepStrictEqual(calls, [
    ["record.update", { coll: "revisions", id: revA.id, patch: { note: "fixed" }, base: { note: "" } }],
    ["record.update", { coll: "transmittals", id: tin.id, patch: { notes: "x" }, base: { notes: "" } }]
  ]);
  assert.equal(E.model.get(db, "revisions", revA.id).note, "fixed");
});
