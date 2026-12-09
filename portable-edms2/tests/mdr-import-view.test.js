// MDR migration wizard: the pure helpers (distinct values, the report CSV, the settings JSON), the
// planner's fill() the value step relies on, and which import modes the Import tab offers.
// Rendering is checked in a real browser (tests/e2e-mdr.test.js).
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/status.js", "io/csv.js", "io/import.js",
  "io/mdr-values.js", "io/mdr-import.js", "ui/dom.js", "ui/import-view.js", "ui/mdr-import-view.js"];
const TODAY = "2026-12-09";

function fresh() {
  const E = load(FILES);
  const db = E.model.createEmptyDb("P");
  E.model.add(db, "parties", { id: "p_AC", name: "Acme Engineering", kind: "originator", code: "AC" });
  const bytes = new Uint8Array(fs.readFileSync(path.join(__dirname, "fixtures", "mdr-messy.csv")));
  const rows = E.ui.importView.readTable(bytes, "auto", "auto").rows;
  return { E, W: E.ui.mdrImport, db, rows };
}

test("mdrImport.distinctValues: a result column splits lines, most frequent first, at most 100", () => {
  const { W } = fresh();
  const rows = [["Code"], ["B"], ["a\nB"], [" b "], ["C"], [""], ["-"]];
  const got = plain(W.distinctValues(rows, 0, "a.result"));
  assert.deepStrictEqual(got.slice(0, 1), [{ value: "B", count: 3 }]);
  assert.deepStrictEqual(got.map((x) => x.value).sort(), ["A", "B", "C"]);
  const many = [["Code"]];
  for (let i = 0; i < 150; i++) many.push(["V" + i]);
  many.push(["V7"]);
  const capped = W.distinctValues(many, 0, "a.result");
  assert.equal(capped.length, 100);
  assert.deepStrictEqual(plain(capped[0]), { value: "V7", count: 2 });
  assert.deepStrictEqual(plain(W.distinctValues([["P"], ["IFR\nIFA"]], 0, "sub.purpose")), [{ value: "IFR\nIFA", count: 1 }],
    "only a result is split into lines");
});

test("mdrImport.reportCsv: the spec's header, then one line per report row", () => {
  const { W } = fresh();
  const csv = W.reportCsv([{ row: 4, docNo: "D-1", what: "misfit (**)", column: "Reviewer Code", original: "E", importedAs: "**", reason: "no code" }]);
  const lines = csv.replace(/^﻿/, "").split(/\r\n/);
  assert.equal(lines[0], "Row,Doc No,What,Column,Original,Imported as,Reason");
  assert.equal(lines[1], "4,D-1,misfit (**),Reviewer Code,E,**,no code");
});

test("mdrImport.profileToJson / profileFromJson: round trip; bad JSON is BAD_VALUE", () => {
  const { E, W, db, rows } = fresh();
  const p = E.mdrImport.suggest(db, rows);
  p.defaults.originatorId = "p_AC";
  assert.deepStrictEqual(plain(W.profileFromJson(W.profileToJson(p))), plain(p));
  assert.throws(() => W.profileFromJson("{"), (e) => e.code === "BAD_VALUE");
  assert.throws(() => W.profileFromJson("[1]"), (e) => e.code === "BAD_VALUE", "not a profile");
  assert.throws(() => W.profileFromJson('{"version":1}'), (e) => e.code === "BAD_VALUE", "no columns");
});

test("mdrImport.fill: values keys are the planner's own, so a changed choice changes the dry run", () => {
  const { E, db, rows } = fresh();
  const p = E.mdrImport.suggest(db, rows);
  p.defaults.originatorId = "p_AC";
  const before = E.mdrImport.plan(db, rows, p, { today: TODAY });
  assert.deepStrictEqual(plain(before.fatal), []);
  const keys = Object.keys(p.values["a.result"]);
  const k = keys.find((x) => p.values["a.result"][x] !== "**");
  assert.ok(k, "some result maps to a code");
  p.values["a.result"][k] = "**";
  const after = E.mdrImport.plan(db, rows, p, { today: TODAY });
  assert.ok(after.counts.misfits > before.counts.misfits, "the changed value is looked up by the same key");
  // fill keeps choices made and adds what a newly mapped column needs
  const H = rows[0];
  const c = H.indexOf("Client STATUS");
  const again = E.mdrImport.fill(db, rows, p);
  assert.equal(again.values["a.result"][k], "**", "a choice is kept");
  assert.ok(Object.keys(again.values["b.result"]).length > 0 || p.columns[c] !== "b.result");
});

test("importView.modes: MDL until imported; MDR only while the project has no history", () => {
  const { E } = fresh();
  const V = E.ui.importView;
  const db = (s, extra) => Object.assign({ settings: Object.assign({ mdlImportedAt: null, mdrImportedAt: null }, s), revisions: [], transmittals: [] }, extra);
  assert.deepStrictEqual(plain(V.modes(db({}))), ["mdl", "mdr"]);
  assert.deepStrictEqual(plain(V.modes(db({ mdlImportedAt: TODAY }))), ["mdr"]);
  assert.deepStrictEqual(plain(V.modes(db({ mdlImportedAt: TODAY }, { revisions: [{ id: "r1" }] }))), []);
  assert.deepStrictEqual(plain(V.modes(db({ mdlImportedAt: TODAY }, { transmittals: [{ id: "t1" }] }))), []);
  assert.deepStrictEqual(plain(V.modes(db({ mdlImportedAt: TODAY, mdrImportedAt: TODAY }))), []);
  assert.deepStrictEqual(plain(V.modes(db({}, { revisions: [{ id: "r1" }] }))), ["mdl"], "history: plain MDL only");
  assert.deepStrictEqual(plain(V.modes({ settings: { mdlImportedAt: TODAY } })), ["mdr"], "missing arrays read as empty");
});

test("mdrImport.targetGroups: every planner target once, grouped Document / Submission / Reviewer A / Reviewer B / Forward / Skip", () => {
  const { E, W, db } = fresh();
  E.model.addCustomField(db, { label: "Area" });
  const groups = plain(W.targetGroups(db));
  assert.deepStrictEqual(groups.map((g) => g.group), ["Document", "Submission", "Reviewer A", "Reviewer B", "Forward", "Skip"]);
  const values = groups.flatMap((g) => g.options.map((o) => o.value));
  for (const t of E.mdrImport.TARGETS) assert.ok(values.includes(t), t);
  assert.ok(values.some((v) => /^doc\.cf:/.test(v)), "existing custom field offered");
  assert.equal(new Set(values).size, values.length);
});
