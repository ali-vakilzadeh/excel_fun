// Register tab: the pure helpers (URL filter parsing, view normalising). Rendering is covered
// by the smoke tests.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/status.js", "core/query.js", "core/progress.js", "ui/dom.js", "ui/register.js"];
function fresh() {
  const E = load(FILES);
  const db = E.model.createEmptyDb("P");
  E.model.addCustomField(db, { label: "Area" });
  return { E, R: E.ui.register, cat: E.query.fieldCatalog(db) };
}

test("register: parseFilter reads key:op:value, with | for 'in' and no value for empty", () => {
  const { R } = fresh();
  assert.deepStrictEqual(plain(R.parseFilter("cf01:eq:100")), { key: "cf01", op: "eq", value: "100" });
  assert.deepStrictEqual(plain(R.parseFilter("title:contains:a:b")), { key: "title", op: "contains", value: "a:b" });
  assert.deepStrictEqual(plain(R.parseFilter("cf01:in:100|200")), { key: "cf01", op: "in", value: ["100", "200"] });
  assert.deepStrictEqual(plain(R.parseFilter("cf01:empty")), { key: "cf01", op: "empty" });
  assert.equal(R.parseFilter("cf01:bogus:1"), null);
  assert.equal(R.parseFilter("nonsense"), null);
});

test("register: normalizeView drops unknown fields, caps grouping at 4 and falls back to default columns", () => {
  const { R, cat } = fresh();
  const v = R.normalizeView({
    groupKeys: ["cf01", "cf01", "cf99", "docClass", "st.state", "st.ball", "title"],
    filters: [{ key: "cf01", op: "eq", value: "1" }, { key: "cf77", op: "eq", value: "x" }, { key: "title", op: "nope" }],
    columns: ["cf88"], sortKey: "zzz", sortDir: "sideways", search: 5
  }, cat);
  assert.deepStrictEqual(plain(v.groupKeys), ["cf01", "docClass", "st.state", "st.ball"]);
  assert.deepStrictEqual(plain(v.filters), [{ key: "cf01", op: "eq", value: "1" }]);
  assert.deepStrictEqual(plain(v.columns), plain(R.DEFAULT_COLUMNS));
  assert.equal(v.sortKey, "docNo");
  assert.equal(v.sortDir, "asc");
  assert.equal(v.search, "5");
});

test("register: normalizeView of nothing is the default view", () => {
  const { R, cat } = fresh();
  const v = R.normalizeView(null, cat);
  assert.deepStrictEqual(plain(v), { groupKeys: [], filters: [], search: "", columns: plain(R.DEFAULT_COLUMNS), sortKey: "docNo", sortDir: "asc" });
});

test("register: selectedDocIds keeps ticked documents that still exist, in register order", () => {
  const { E, R } = fresh();
  const db = E.model.createEmptyDb("P");
  const d1 = E.model.add(db, "documents", { docNo: "D-1" });
  const d2 = E.model.add(db, "documents", { docNo: "D-2" });
  R.setSelected([d2.id, "doc_gone", d1.id]);
  assert.deepStrictEqual(plain(R.selectedDocIds(db)), [d1.id, d2.id]);
  R.setSelected([]);
  assert.deepStrictEqual(plain(R.selectedDocIds(db)), []);
});
