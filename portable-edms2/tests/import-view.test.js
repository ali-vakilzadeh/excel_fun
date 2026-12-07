// Import wizard: the pure helpers (decode + delimiter + parse, duplicate headers, target options,
// the error-rows CSV). Rendering is checked in a real browser (see the plan's WP5 log).
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "io/csv.js", "io/import.js", "ui/dom.js", "ui/import-view.js"];
const fx = (n) => new Uint8Array(fs.readFileSync(path.join(__dirname, "fixtures", n)));
const TAB = String.fromCharCode(9);
const REPLACEMENT = String.fromCharCode(0xFFFD);

function fresh() {
  const E = load(FILES);
  return { E, V: E.ui.importView, db: E.model.createEmptyDb("P") };
}

test("importView.readTable: Auto reads the Windows-1252 ';' fixture (Café) and detects ';'", () => {
  const { V } = fresh();
  const t = V.readTable(fx("mdl-1252-semicolon.csv"), "auto", "auto");
  assert.equal(t.delimiter, ";");
  assert.deepStrictEqual(plain(t.rows[0]), ["Doc No", "Title", "Originator", "Area", "Discipline", "Final Status"]);
  assert.equal(t.rows[1][1], "Café layout, ground floor");
  assert.equal(t.rows[2][1], "Façade; details");
  assert.equal(t.rows.length, 4);
});

test("importView.readTable: choosing UTF-8 for an ANSI file shows replacement characters; a chosen delimiter wins", () => {
  const { V } = fresh();
  const t = V.readTable(fx("mdl-1252-semicolon.csv"), "utf-8", "auto");
  assert.ok(t.rows[1][1].includes(REPLACEMENT));
  const c = V.readTable(fx("mdl-1252-semicolon.csv"), "windows-1252", ",");
  assert.equal(c.delimiter, ",");
  assert.equal(c.rows[0].length, 1, "no commas in the header row");
});

test("importView.readTable: UTF-16LE tab-separated text (Excel's Unicode Text) with BOM", () => {
  const { V } = fresh();
  const text = String.fromCharCode(0xFEFF) + ["Doc No", "Title"].join(TAB) + "\r\n" + ["D-1", "نقشه"].join(TAB) + "\r\n";
  const bytes = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) { bytes[2 * i] = text.charCodeAt(i) & 255; bytes[2 * i + 1] = text.charCodeAt(i) >> 8; }
  for (const enc of ["auto", "utf-16le"]) {
    const t = V.readTable(bytes, enc, "auto");
    assert.equal(t.delimiter, TAB, enc);
    assert.deepStrictEqual(plain(t.rows), [["Doc No", "Title"], ["D-1", "نقشه"]], enc);
  }
  assert.ok(V.ENCODINGS.some((e) => e.value === "windows-1256"));
  assert.ok(V.ENCODINGS.some((e) => e.value === "windows-1251"));
  assert.ok(V.DELIMITERS.some((d) => d.value === TAB));
});

test("importView.duplicateHeaders: exact repeats share one mapping entry, so they are reported", () => {
  const { V } = fresh();
  assert.deepStrictEqual(plain(V.duplicateHeaders(["Doc No", "Area", "Title", "Area", "", "", "area"])), ["Area"]);
  assert.deepStrictEqual(plain(V.duplicateHeaders(["A", "B"])), []);
});

test("importView.targetOptions: builtins, existing custom fields, New custom field, Skip", () => {
  const { E, V, db } = fresh();
  E.model.addCustomField(db, { label: "Area" });
  const opts = V.targetOptions(db).map((o) => o.value);
  assert.deepStrictEqual(plain(opts), ["docNo", "title", "originator", "docClass", "targetFinal", "cf01", "new", "skip"]);
});

test("importView.errorRowsCsv: header + 'Import error' column, one line per row with an error", () => {
  const { V } = fresh();
  const rows = [["Doc No", "Final Status"], ["D-1", "AFC"], ["", "AFC"], ["D-3", "XYZ"]];
  const csv = V.errorRowsCsv(rows, [{ row: 3, msg: "Doc No is empty" }, { row: 4, msg: "Final status 'XYZ' is not in the list" }]);
  assert.equal(csv, String.fromCharCode(0xFEFF) + "Row,Doc No,Final Status,Import error\r\n3,,AFC,Doc No is empty\r\n4,D-3,XYZ,Final status 'XYZ' is not in the list\r\n");
});
