const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "io/mdr-values.js"];
const V = () => load(FILES).mdrValues;

test("clean: trims tabs and doubled spaces, flags blank, dash and Excel noise", () => {
  const v = V();
  assert.deepStrictEqual(plain(v.clean("\tP-0032 ")), { text: "P-0032", blank: false, dash: false, misfit: false });
  assert.equal(v.clean("J.  Doe").text, "J. Doe");
  ["#N/A", "#VALUE!", "#REF!", "#DIV/0!", "#NAME?", "FALSE", "true"].forEach((s) => assert.ok(v.clean(s).misfit, s));
  ["-", "N\\A", "N/A", "n/a"].forEach((s) => assert.ok(v.clean(s).dash, s));
  assert.ok(v.clean("  ").blank);
  assert.ok(v.clean(null).blank);
  assert.equal(v.clean("-").misfit, false);
});

test("dateOrder: day-first unless a second part is above 12", () => {
  const v = V();
  assert.equal(v.dateOrder(["7/19/2026", "8/6/2026"]), "mdy");
  assert.equal(v.dateOrder(["21/10/2025"]), "dmy");
  assert.equal(v.dateOrder(["1/2/2025"]), "dmy");
  assert.equal(v.dateOrder(["21-Oct-2025", "", "#N/A"]), "dmy");
});

test("parseDate: the five forms, missing year, misfits", () => {
  const v = V();
  const iso = (t, o, r) => v.parseDate(t, o || "dmy", r || null).iso;
  assert.equal(iso("21-Oct-2025"), "2025-10-21");
  assert.equal(iso("21-Oct-25"), "2025-10-21");
  assert.equal(iso("11/6/2025", "mdy"), "2025-11-06");
  assert.equal(iso("11/6/2025", "dmy"), "2025-06-11");
  assert.equal(iso("2025-11-06"), "2025-11-06");
  assert.equal(iso("45658"), "2025-01-01");
  assert.equal(iso("45994"), "2025-12-03");
  assert.deepStrictEqual(plain(v.parseDate("12-Sep", "dmy", "2026-08-30")), { iso: "2026-09-12", guessedYear: true, misfit: false });
  assert.deepStrictEqual(plain(v.parseDate("21-Jan", "dmy", "2025-12-10")), { iso: "2026-01-21", guessedYear: true, misfit: false });
  assert.equal(v.parseDate("12-Sep", "dmy", null).misfit, true);
  assert.deepStrictEqual(plain(v.parseDate("#VALUE!", "dmy")), { iso: null, guessedYear: false, misfit: true });
  assert.equal(v.parseDate("REPLIED", "dmy").misfit, true);
  assert.equal(v.parseDate("31-Feb-2025", "dmy").misfit, true);
  assert.equal(v.parseDate("13/13/2025", "mdy").misfit, true);
  assert.deepStrictEqual(plain(v.parseDate("-", "dmy")), { iso: null, guessedYear: false, misfit: false });
  assert.deepStrictEqual(plain(v.parseDate("", "dmy")), { iso: null, guessedYear: false, misfit: false });
  assert.equal(iso("12345"), null);
});

test("lines, worst, star", () => {
  const v = V();
  assert.deepStrictEqual(plain(v.lines("A\r\n\r\nB ")), ["A", "B"]);
  assert.deepStrictEqual(plain(v.lines("")), []);
  const rank = ["RJ", "CM", "AN", "AP"];
  assert.equal(v.worst(["AP", "CM"], rank), "CM");
  assert.equal(v.worst(["AP", "", null], rank), "AP");
  assert.equal(v.worst([], rank), null);
  assert.equal(v.star("x"), "**x");
  assert.equal(v.star("**x"), "**x");
});

test("purposeForRev: D digits IFR, C digits IFA, digits AFC, only codes in the list", () => {
  const v = V();
  const L = ["IFR", "IFA", "AFC", "AB"];
  assert.equal(v.purposeForRev("D2", L), "IFR");
  assert.equal(v.purposeForRev("C0", L), "IFA");
  assert.equal(v.purposeForRev("00", L), "AFC");
  assert.equal(v.purposeForRev("1", L), "AFC");
  assert.equal(v.purposeForRev("X9", L), "");
  assert.equal(v.purposeForRev("0", ["IFR", "IFA"]), "");
});

test("isLetterNo and noteLine", () => {
  const v = V();
  assert.equal(v.isLetterNo("LT-HC-26-105"), true);
  assert.equal(v.isLetterNo("LT-HC-26-105\r\nC0\r\n6-27-26"), true);
  assert.equal(v.isLetterNo("COMMENTED"), false);
  assert.equal(v.isLetterNo("NO COMMENTS"), false);
  assert.equal(v.isLetterNo("6-27-26"), false);
  assert.equal(v.noteLine("Duration", "-46"), "Duration: -46");
  assert.equal(v.noteLine("Reviewer Date", "#N/A"), '** Reviewer Date: "#N/A"');
  assert.equal(v.noteLine("Planned Date", "N\\A"), '** Planned Date: "N\\A"');
  assert.equal(v.noteLine("Reviewer", "J. Doe\r\nK.  Lee"), "Reviewer: J. Doe / K. Lee");
  assert.equal(v.noteLine("Duration", "  "), "");
});
