// Settings tab: the pure helpers (numbering preview and check, option lists).
// The model's settings mutators are tested in model.test.js; rendering is checked in a browser.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "ui/dom.js", "ui/settings.js"];

function world() {
  const E = load(FILES);
  const M = E.model;
  const db = M.createEmptyDb("P");
  const ven = M.add(db, "parties", { name: "Vendor", kind: "originator" });
  const d = M.add(db, "documents", { docNo: "D-1" });
  const r = E.actions.receiveFromOriginator(db, { date: "2026-01-05", fromId: ven.id, items: [{ docId: d.id, rev: "A", purpose: "IFR" }] });
  M.add(db, "transmittals", { number: "TR-OUT-0012", direction: "out", date: "2026-01-06", toId: "p_A", items: [{ docId: d.id, revId: r.revisions[0].id }] });
  return { E, db, S: E.ui.settings };
}

test("settings.numberingPreview: the next number for a draft pattern, without changing the settings", () => {
  const { db, S } = world();
  assert.equal(S.numberingPreview(db, "trOut", "TR-OUT-{0000}"), "TR-OUT-0013");
  assert.equal(S.numberingPreview(db, "trOut", " OUT/{000} "), "OUT/001");
  assert.equal(db.settings.numbering.trOut, "TR-OUT-{0000}");
  let e = null; try { S.numberingPreview(db, "trOut", "TR-OUT-"); } catch (x) { e = x; }
  assert.equal(e.code, "BAD_PATTERN");
  assert.equal(S.checkPattern(" CRS-{00} "), "CRS-{00}");
  assert.throws(() => S.checkPattern("CRS"), /no \{0000\} counter/);
});

test("settings.parseOptions: comma-separated list options, trimmed, blanks and repeats dropped", () => {
  const { S } = world();
  assert.deepStrictEqual(plain(S.parseOptions(" 100, 200 ,,100, 300 ")), ["100", "200", "300"]);
  assert.deepStrictEqual(plain(S.parseOptions("")), []);
});

test("settings: Add field is the server op settings.addCustomField with the label; a refusal returns false", () => {
  const { E, db, S } = world();
  const calls = [], toasts = [];
  E.ui.toast = (m) => toasts.push(m);
  E.app = { state: { db }, op(name, args) { calls.push([name, plain(args)]); return { result: null, saved: Promise.resolve(true) }; } };
  assert.equal(S.addField("Area", "text"), true);
  assert.deepStrictEqual(calls, [["settings.addCustomField", { args: [{ label: "Area", type: "text" }] }]]);
  E.app.op = () => { const e = new Error("A field named 'Area' exists"); e.code = "DUPLICATE"; throw e; };
  assert.equal(S.change("addCustomField", [{ label: "Area", type: "text" }]), false);
  assert.deepStrictEqual(toasts, ["A field named 'Area' exists"]);
});
