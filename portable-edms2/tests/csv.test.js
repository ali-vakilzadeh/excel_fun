const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { load, plain } = require("./helpers/load");

const E = load(["core/ns.js", "io/csv.js"]);
const C = E.csv;
const fx = (n) => fs.readFileSync(path.join(__dirname, "fixtures", n));
const utf8 = C.decode(fx("mdl-utf8.csv"), "auto");
const w1252 = C.decode(fx("mdl-1252-semicolon.csv"), "auto");

test("decode auto: UTF-8 BOM removed", () => {
  assert.ok(utf8.startsWith("Doc No"));
  assert.ok(utf8.includes("نقشه جانمایی سایت"));
});

test("decode auto: invalid UTF-8 falls back to windows-1252", () => {
  assert.ok(w1252.includes("Café"));
  assert.ok(w1252.includes("Façade"));
});

test("decode: explicit encodings and UTF-16LE BOM", () => {
  assert.equal(C.decode(new Uint8Array([0xC7, 0xE1]), "windows-1256"), "ال");
  assert.equal(C.decode(new Uint8Array([0xFF, 0xFE, 0x41, 0x00, 0x42, 0x00]), "auto"), "AB");
  assert.equal(C.decode(new Uint8Array([0x41, 0x42]), "auto"), "AB");
  assert.equal(C.decode(new Uint8Array([0xEF, 0xBB, 0xBF, 0x41]), "utf-8"), "A");
});

test("sniffDelimiter", () => {
  assert.equal(C.sniffDelimiter(utf8), ",");
  assert.equal(C.sniffDelimiter(w1252), ";");
  assert.equal(C.sniffDelimiter("a\tb\tc\n1\t2\t3\n"), "\t");
  assert.equal(C.sniffDelimiter("single column\nvalue\n"), ",");
});

test("parse utf8 fixture: quoted comma, quote and newline", () => {
  const rows = C.parse(utf8, ",");
  assert.equal(rows.length, 5);
  assert.equal(rows[2][1], 'Pipe rack, "North"\nsheet 2');
  assert.ok(rows.every(r => r.length === 6));
  assert.equal(rows[3][1], "نقشه جانمایی سایت");
});

test("parse 1252 fixture with ';'", () => {
  const rows = C.parse(w1252, ";");
  assert.equal(rows.length, 4);
  assert.ok(rows.every(r => r.length === 6));
  assert.equal(rows[1][1], "Café layout, ground floor");
  assert.equal(rows[2][1], "Façade; details");
});

test("parse: LF, CR-only, empty fields, no trailing newline", () => {
  assert.deepStrictEqual(plain(C.parse("a,b\n1,\n", ",")), [["a", "b"], ["1", ""]]);
  assert.deepStrictEqual(plain(C.parse("a,b\r1,2", ",")), [["a", "b"], ["1", "2"]]);
  assert.deepStrictEqual(plain(C.parse(",\r\n", ",")), [["", ""]]);
  assert.deepStrictEqual(plain(C.parse("", ",")), []);
});

test("stringify round-trips through parse", () => {
  const rows = [["Doc No", "Title"], ["A,1", 'say "hi"'], ["multi\nline", " lead"], ["trail ", "x\r\ny"], ["", "plain"]];
  assert.deepStrictEqual(plain(C.parse(C.stringify(rows, { bom: false }), ",")), rows);
});

test("stringify: BOM by default, CRLF, null -> empty, numbers", () => {
  const s = C.stringify([["a", null, undefined, 5], ["b", true, 0, ""]]);
  assert.ok(s.charCodeAt(0) === 0xFEFF);
  assert.equal(s, String.fromCharCode(0xFEFF) + "a,,,5\r\nb,true,0,\r\n");
  assert.equal(C.stringify([["x;y"]], { bom: false, delimiter: ";" }), '"x;y"\r\n');
});
