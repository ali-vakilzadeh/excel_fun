const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "io/csv.js", "io/import.js"];
function fresh() { const E = load(FILES); return { E, M: E.model, I: E.importer, C: E.csv, db: E.model.createEmptyDb("P") }; }
function fixture(C, name) {
  const text = C.decode(fs.readFileSync(path.join(__dirname, "fixtures", name)), "auto");
  return C.parse(text, C.sniffDelimiter(text));
}
const HEAD = ["Doc No", "Title", "Originator", "Area", "Discipline", "Final Status"];

test("suggestMapping: builtins, aliases, custom labels, else new", () => {
  const t = fresh();
  assert.deepStrictEqual(plain(t.I.suggestMapping(t.db, ["Doc No", "Title", "Area"])), { "Doc No": "docNo", Title: "title", Area: "new" });
  t.M.addCustomField(t.db, { label: "Area" });
  assert.deepStrictEqual(plain(t.I.suggestMapping(t.db, ["document number", " VENDOR ", "Doc Class", "Target", "area", ""])),
    { "document number": "docNo", " VENDOR ": "originator", "Doc Class": "docClass", Target: "targetFinal", area: "cf01", "": "skip" });
});

test("apply utf8 fixture on fresh db: creates docs, fields, parties", () => {
  const t = fresh();
  const table = fixture(t.C, "mdl-utf8.csv");
  const mapping = t.I.suggestMapping(t.db, table[0]);
  const pre = t.I.preview(t.db, table, mapping);
  assert.equal(t.db.documents.length, 0, "preview must not mutate");
  assert.equal(t.db.settings.customFields.length, 0, "preview must not mutate");
  const sum = t.I.apply(t.db, table, mapping);
  assert.deepStrictEqual(plain(pre), plain(sum));
  assert.equal(sum.creates, 4);
  assert.equal(sum.updates, 0);
  assert.deepStrictEqual(plain(sum.newFields), ["Area", "Discipline"]);
  assert.deepStrictEqual(plain(sum.newParties), ["Vendor Alpha", "Detail Designer", "Vendor Beta"]);
  assert.deepStrictEqual(plain(sum.errors), []);
  assert.deepStrictEqual(plain(t.db.settings.customFields.map(f => f.id + ":" + f.label)), ["cf01:Area", "cf02:Discipline"]);
  const d2 = t.M.findDocByNo(t.db, "DOC-002");
  assert.equal(d2.title, 'Pipe rack, "North"\nsheet 2');
  assert.equal(d2.custom.cf02, "Piping");
  assert.equal(d2.targetFinal, "AFD");
  assert.equal(t.M.partyName(t.db, d2.originatorId), "Detail Designer");
  assert.equal(t.db.settings.parties.find(p => p.name === "Vendor Alpha").kind, "originator");
  assert.deepStrictEqual(plain(t.M.validateDb(t.db)), []);
});

test("RF2: re-import with ' doc-001 ' updates, no duplicate; blank cells keep values", () => {
  const t = fresh();
  const table = fixture(t.C, "mdl-utf8.csv");
  t.I.apply(t.db, table, t.I.suggestMapping(t.db, table[0]));
  const before = t.db.documents.length;
  const re = [HEAD, [" doc-001 ", "Plot plan rev", "", "", "Civil-2", ""], ["DOC-003", "", "", "", "", ""]];
  const mapping = t.I.suggestMapping(t.db, HEAD);
  assert.equal(mapping.Area, "cf01");
  const sum = t.I.apply(t.db, re, mapping);
  assert.equal(sum.creates, 0);
  assert.equal(sum.updates, 2);
  assert.deepStrictEqual(plain(sum.newFields), []);
  assert.equal(t.db.documents.length, before);
  const d1 = t.M.findDocByNo(t.db, "DOC-001");
  assert.equal(d1.docNo, "DOC-001");
  assert.equal(d1.title, "Plot plan rev");
  assert.equal(d1.custom.cf01, "100");
  assert.equal(d1.custom.cf02, "Civil-2");
  assert.equal(d1.targetFinal, "AFC");
  assert.equal(t.M.findDocByNo(t.db, "DOC-003").title, "نقشه جانمایی سایت");
});

test("row errors are reported with 1-based row numbers; other rows applied", () => {
  const t = fresh();
  const table = [["Doc No", "Title", "Final Status", "Class"],
    ["A-1", "ok", "AFC", "VD"],
    ["A-2", "bad final", "XYZ", ""],
    ["", "no number", "AFC", ""],
    ["A-4", "bad class", "", "ZZ"],
    ["", "", "", ""],
    ["a-1", "dup in file", "", ""],
    ["A-5", "ok too", "", "dd"]];
  const sum = t.I.apply(t.db, table, t.I.suggestMapping(t.db, table[0]));
  assert.equal(sum.errors[0].row, 3);
  assert.match(sum.errors[0].msg, /XYZ/);
  assert.deepStrictEqual(plain(sum.errors.map(e => e.row)), [3, 4, 5, 7]);
  assert.equal(sum.creates, 2);
  assert.deepStrictEqual(plain(t.db.documents.map(d => d.docNo + ":" + d.docClass)), ["A-1:VD", "A-5:DD"]);
});

test("import exceeding 50 custom fields: error, nothing applied", () => {
  const t = fresh();
  for (let i = 1; i <= 49; i++) t.M.addCustomField(t.db, { label: "F" + i });
  const table = [["Doc No", "X1", "X2"], ["Z-1", "a", "b"]];
  const mapping = t.I.suggestMapping(t.db, table[0]);
  const pre = t.I.preview(t.db, table, mapping);
  assert.equal(pre.errors.length, 1);
  assert.match(pre.errors[0].msg, /50/);
  const sum = t.I.apply(t.db, table, mapping);
  assert.equal(sum.errors.length, 1);
  assert.equal(t.db.settings.customFields.length, 49);
  assert.equal(t.db.documents.length, 0);
});

test("no column mapped to Doc No is an error", () => {
  const t = fresh();
  const table = [["Title"], ["x"]];
  const sum = t.I.apply(t.db, table, { Title: "title" });
  assert.equal(sum.errors[0].row, 1);
  assert.equal(t.db.documents.length, 0);
});

test("typed custom fields validate values", () => {
  const t = fresh();
  t.M.addCustomField(t.db, { label: "Due", type: "date" });
  t.M.addCustomField(t.db, { label: "Sheets", type: "number" });
  t.M.addCustomField(t.db, { label: "Zone", type: "list", options: ["N", "S"] });
  const table = [["Doc No", "Due", "Sheets", "Zone"], ["B-1", "2026-12-01", "3", "N"], ["B-2", "01/12/2026", "", ""], ["B-3", "", "three", ""], ["B-4", "", "", "W"]];
  const sum = t.I.apply(t.db, table, t.I.suggestMapping(t.db, table[0]));
  assert.deepStrictEqual(plain(sum.errors.map(e => e.row)), [3, 4, 5]);
  assert.deepStrictEqual(plain(t.db.documents[0].custom), { cf01: "2026-12-01", cf02: "3", cf03: "N" });
});

test("RF1: windows-1252 ';' fixture imports with correct characters", () => {
  const t = fresh();
  const table = fixture(t.C, "mdl-1252-semicolon.csv");
  const sum = t.I.apply(t.db, table, t.I.suggestMapping(t.db, table[0]));
  assert.equal(sum.creates, 3);
  assert.equal(t.M.findDocByNo(t.db, "DOC-102").title, "Façade; details");
});

test("apply emits one db:changed", () => {
  const t = fresh();
  let n = 0; t.E.bus.on("db:changed", () => n++);
  const table = fixture(t.C, "mdl-utf8.csv");
  t.I.apply(t.db, table, t.I.suggestMapping(t.db, table[0]));
  assert.equal(n, 1);
});

test("perf: 5000-row import and re-import stay fast (< 1.5 s with EDMS_PERF_STRICT=1)", (tc) => {
  const t = fresh();
  const table = [HEAD];
  for (let i = 0; i < 5000; i++) table.push(["DOC-" + i, "Title " + i, "Vendor " + (i % 20), "" + (i % 7), "D" + (i % 5), "AFC"]);
  // CPU time of this process, not wall time. The 1.5 s requirement is checked with EDMS_PERF_STRICT=1
  // (run alone); in the full suite the default budget is a 4.5 s ceiling against regressions.
  const budget = process.env.EDMS_PERF_STRICT ? 1500 : 4500;
  const c0 = process.cpuUsage();
  assert.equal(t.I.apply(t.db, table, t.I.suggestMapping(t.db, HEAD)).creates, 5000);
  assert.equal(t.I.apply(t.db, table, t.I.suggestMapping(t.db, HEAD)).updates, 5000);
  const c = process.cpuUsage(c0), ms = Math.round((c.user + c.system) / 1000);
  tc.diagnostic("import CPU " + ms + " ms");
  assert.ok(ms < budget, "took " + ms + " ms of CPU (budget " + budget + " ms)");
});

test("blank header mapped to 'new' is reported, not thrown", () => {
  const t = fresh();
  const table = [["Doc No", " "], ["Q-1", "v"]];
  const sum = t.I.apply(t.db, table, { "Doc No": "docNo", " ": "new" });
  assert.equal(sum.errors[0].row, 1);
  assert.match(sum.errors[0].msg, /no header/);
  assert.equal(t.db.documents.length, 0);
});
