const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js", "core/query.js", "core/progress.js", "io/csv.js", "io/export.js"];

function world() {
  const E = load(FILES);
  const M = E.model, A = E.actions, db = M.createEmptyDb("P");
  const area = M.addCustomField(db, { label: "Area" });
  const ven = M.add(db, "parties", { name: "Vendor", kind: "originator" });
  const docs = [["D-1", "100"], ["D-2", "200"], ["D-3", "100"], ["D-4", ""]].map(([no, a]) =>
    M.add(db, "documents", { docNo: no, title: "T " + no, originatorId: ven.id, targetFinal: "AFC", createdAt: "2026-10-01", custom: { [area.id]: a } }));
  const r = A.receiveFromOriginator(db, { date: "2026-11-01", fromId: ven.id, items: [{ docId: docs[0].id, rev: "A", purpose: "IFR" }, { docId: docs[1].id, rev: "A", purpose: "IFR" }] });
  A.sendToReviewers(db, { reviewers: ["A", "B"], date: "2026-11-02", items: r.revisions.map(v => ({ docId: v.docId, revId: v.id })) });
  A.receiveFromReviewer(db, { reviewer: "A", date: "2026-11-05", items: [{ docId: docs[0].id, revId: r.revisions[0].id, result: "AP" }] });
  A.receiveFromReviewer(db, { reviewer: "B", date: "2026-11-06", items: [{ docId: docs[0].id, revId: r.revisions[0].id, result: "AP" }] });
  return { E, M, X: E.exporter, C: E.csv, db, docs, r, ven };
}
const parse = (w, s) => plain(w.C.parse(s, ","));

test("registerCsv: group keys first, catalog labels, pure table with BOM", () => {
  const w = world();
  const s = w.X.registerCsv(w.db, { asOf: "2026-11-10", columns: ["docNo", "st.state", "cf01"], groupKeys: ["cf01"] });
  assert.ok(s.startsWith(String.fromCharCode(0xFEFF) + "Area,Doc No,State\r\n"));
  const rows = parse(w, s);
  assert.equal(rows.length, w.db.documents.length + 1);
  assert.deepStrictEqual(rows.slice(1).map(r => r[0] + "|" + r[1]), ["100|D-1", "100|D-3", "200|D-2", "|D-4"]);
  assert.equal(rows[1][2], "Closed – AFC");
});

test("registerCsv respects filters, search and sort", () => {
  const w = world();
  const s = w.X.registerCsv(w.db, { asOf: "2026-11-10", columns: ["docNo"], groupKeys: [], filters: [{ key: "cf01", op: "eq", value: "100" }], sortKey: "docNo", sortDir: "desc" });
  assert.deepStrictEqual(parse(w, s), [["Doc No"], ["D-3"], ["D-1"]]);
  const s2 = w.X.registerCsv(w.db, { asOf: "2026-11-10", columns: ["docNo"], groupKeys: [], search: "t d-2" });
  assert.deepStrictEqual(parse(w, s2), [["Doc No"], ["D-2"]]);
});

test("registerCsv as of a past date shows that date's states", () => {
  const w = world();
  const s = w.X.registerCsv(w.db, { asOf: "2026-11-03", columns: ["docNo", "st.state", "st.ball"], groupKeys: [] });
  const rows = parse(w, s);
  assert.deepStrictEqual(rows[1], ["D-1", "Under review", "A+B"]);
  assert.deepStrictEqual(rows[4], ["D-4", "Awaiting originator", "Originator"]);
});

test("registerCsv neutralises formula cells but keeps plain numbers", () => {
  const w = world();
  w.M.update(w.db, "documents", w.docs[0].id, { title: "=HYPERLINK(\"x\")" });
  w.M.update(w.db, "documents", w.docs[1].id, { title: "@SUM(A1)", custom: { cf01: "-12" } });
  w.M.update(w.db, "documents", w.docs[2].id, { title: "+cmd", custom: { cf01: "-1+2" } });
  const rows = parse(w, w.X.registerCsv(w.db, { asOf: "2026-11-10", columns: ["docNo", "title", "cf01", "st.days"], groupKeys: [] }));
  assert.deepStrictEqual(rows.slice(1, 4).map(r => [r[1], r[2]]), [["'=HYPERLINK(\"x\")", "100"], ["'@SUM(A1)", "-12"], ["'+cmd", "'-1+2"]]);
  assert.equal(rows[4][3], "40");
});

test("registerFilename replaces unsafe characters", () => {
  const w = world();
  w.db.settings.projectName = "P/X: 1";
  assert.equal(w.X.registerFilename(w.db, "2026-12-06"), "P_X_ 1_register_2026-12-06.csv");
  w.db.settings.projectName = "";
  assert.equal(w.X.registerFilename(w.db, "2026-12-06"), "project_register_2026-12-06.csv");
});

test("transmittalsCsv: one line per TR item", () => {
  const w = world();
  const rows = parse(w, w.X.transmittalsCsv(w.db));
  const items = w.db.transmittals.reduce((n, t) => n + t.items.length, 0);
  assert.equal(rows.length, items + 1);
  assert.deepStrictEqual(rows[0], ["TR number", "Direction", "Date", "From", "To", "Purpose", "Doc No", "Rev"]);
  assert.deepStrictEqual(rows[1], ["TR-IN-0001", "in", "2026-11-01", "Vendor", "Document controller", "", "D-1", "A"]);
  assert.deepStrictEqual(rows[3].slice(0, 5), ["TR-OUT-0001", "out", "2026-11-02", "Document controller", "Review agent"]);
});

test("sheetsCsv: one line per CRS and RPL", () => {
  const w = world();
  const crs = w.db.commentSheets[0];
  w.E.actions.receiveFromOriginator(w.db, { date: "2026-11-20", fromId: w.ven.id, items: [{ docId: w.docs[0].id, rev: "B", purpose: "IFA", reply: { answersCrsIds: [crs.id] } }] });
  const rows = parse(w, w.X.sheetsCsv(w.db));
  assert.deepStrictEqual(rows[0], ["Type", "Number", "Date", "Doc No", "Rev", "Reviewer", "Result", "Answers"]);
  assert.equal(rows.length, 4);
  assert.deepStrictEqual(rows[1], ["CRS", "CRS-0001", "2026-11-05", "D-1", "A", "A", "AP", ""]);
  assert.deepStrictEqual(rows[3], ["RPL", "RPL-0001", "2026-11-20", "D-1", "B", "", "", "CRS-0001"]);
});

test("sample-data.js is valid and covers every state", () => {
  const E = load(FILES);
  const text = fs.readFileSync(path.join(__dirname, "fixtures", "sample-data.js"), "utf8");
  const prefix = "window.EDMS_DATA = ";
  assert.ok(text.startsWith(prefix));
  const db = E.model.migrate(JSON.parse(text.slice(prefix.length).replace(/;\s*$/, "")));
  assert.deepStrictEqual(plain(E.model.validateDb(db)), []);
  assert.equal(db.documents.length, 200);
  assert.deepStrictEqual(plain(db.settings.customFields.map(f => f.label)), ["Area", "Unit", "Discipline", "Doc Type", "Package", "WBS"]);
  const all = Object.values(E.status.all(db, "2026-12-06"));
  const codes = new Set(all.map(s => s.state));
  for (const c of ["AWAIT_ORIG", "WITH_CTRL", "UNDER_REVIEW", "REVISE", "CLOSED"]) assert.ok(codes.has(c), c);
  assert.ok(all.some(s => s.reissuedRev), "re-issued");
  assert.ok(all.some(s => s.closed && s.finalStatus === "IFI"), "IFI");
  assert.ok(db.transmittals.some(t => t.items.length > 1), "multi-document transmittal");
  assert.ok(db.replySheets.length > 0, "reply sheets");
});
