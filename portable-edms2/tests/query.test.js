const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js", "core/query.js", "core/progress.js", "io/csv.js", "io/export.js"];
const AS_OF = "2026-11-10";

function world() {
  const E = load(FILES);
  const M = E.model, db = M.createEmptyDb("P");
  const area = M.addCustomField(db, { label: "Area" });
  const unit = M.addCustomField(db, { label: "Unit" });
  const sheets = M.addCustomField(db, { label: "Sheets", type: "number" });
  const ven = M.add(db, "parties", { name: "Vendor A", kind: "originator" });
  const mk = (docNo, title, a, u, extra) => M.add(db, "documents", Object.assign(
    { docNo, title, originatorId: ven.id, targetFinal: "AFC", createdAt: "2026-10-01", custom: { [area.id]: a, [unit.id]: u } }, extra || {}));
  const d = [
    mk("D-1", "Pipe rack plan", "100", "U-2"),
    mk("D-2", "Pipe support", "200", "U-10"),
    mk("D-3", "Isometric pipe", "100", "U-10"),
    mk("D-4", "Electrical layout", "100", ""),
    mk("D-5", "Info note", "", "U-2", { targetFinal: "IFI" })
  ];
  M.update(db, "documents", d[0].id, { custom: { [sheets.id]: "12" } });
  M.update(db, "documents", d[1].id, { custom: { [sheets.id]: "9" } });
  E.actions.addRevisionOnly(db, { docId: d[0].id, rev: "A", purpose: "IFR", date: "2026-11-01" });
  E.actions.addRevisionOnly(db, { docId: d[1].id, rev: "A", purpose: "IFR", date: "2026-11-08" });
  E.actions.addRevisionOnly(db, { docId: d[4].id, rev: "0", purpose: "IFI", date: "2026-11-02" });
  return { E, M, Q: E.query, db, d, area, unit, sheets };
}
const ids = (rows, w) => plain(rows.map(r => w.d.findIndex(x => x.id === r.docId) + 1));

test("fieldCatalog: builtins, custom labels, enabled reviewers only", () => {
  const w = world();
  let cat = w.Q.fieldCatalog(w.db);
  const keys = cat.map(f => f.key);
  for (const k of ["docNo", "title", "originator", "docClass", "targetFinal", "cf01", "cf02", "cf03", "st.rev", "st.purpose", "st.state", "st.ball", "st.days", "st.A", "st.B", "st.lastEvent", "st.lastDate", "st.finalDate"]) assert.ok(keys.includes(k), k);
  const cf01 = cat.find(f => f.key === "cf01");
  assert.deepStrictEqual(plain(cf01), { key: "cf01", label: "Area", type: "text", group: "custom" });
  assert.equal(cat.find(f => f.key === "st.A").label, "Review agent");
  w.M.setReviewerEnabled(w.db, "B", false);
  cat = w.Q.fieldCatalog(w.db);
  assert.ok(!cat.some(f => f.key === "st.B"));
});

test("rows: values per key, blanks are null", () => {
  const w = world();
  const rows = w.Q.rows(w.db, AS_OF);
  assert.equal(rows.length, 5);
  const r1 = rows[0].v;
  assert.equal(r1.docNo, "D-1");
  assert.equal(r1.originator, "Vendor A");
  assert.equal(r1.cf01, "100");
  assert.equal(r1["st.rev"], "A");
  assert.equal(r1["st.state"], "With controller");
  assert.equal(r1["st.code"], "WITH_CTRL");
  assert.equal(r1["st.days"], 9);
  assert.equal(r1["st.lastEvent"], "Rev A");
  assert.equal(r1["st.lastDate"], "2026-11-01");
  assert.equal(rows[3].v.cf02, null);
  assert.equal(rows[4].v["st.state"], "Closed – IFI");
  assert.equal(rows[4].v["st.days"], null);
  assert.equal(rows[4].v["st.finalDate"], "2026-11-02");
  assert.equal(rows[2].v["st.A"], null);
});

test("filter: eq AND contains; search; other ops", () => {
  const w = world();
  const rows = w.Q.rows(w.db, AS_OF);
  const F = (f, s) => ids(w.Q.filter(rows, f, s), w);
  assert.deepStrictEqual(F([{ key: "cf01", op: "eq", value: "100" }, { key: "title", op: "contains", value: "pipe" }]), [1, 3]);
  assert.deepStrictEqual(F([], "U-10"), [2, 3]);
  assert.deepStrictEqual(F([{ key: "cf02", op: "empty" }]), [4]);
  assert.deepStrictEqual(F([{ key: "cf01", op: "notEmpty" }, { key: "cf01", op: "neq", value: "100" }]), [2]);
  assert.deepStrictEqual(F([{ key: "cf02", op: "in", value: ["u-2", "U-10"] }]), [1, 2, 3, 5]);
  assert.deepStrictEqual(F([{ key: "cf03", op: "gte", value: "10" }]), [1]);
  assert.deepStrictEqual(F([{ key: "cf03", op: "lte", value: "10" }]), [2]);
  assert.deepStrictEqual(F([{ key: "st.lastDate", op: "gte", value: "2026-11-02" }]), [2, 5]);
});

test("group by [cf01, cf02]: counts, natural order, blank last", () => {
  const w = world();
  const rows = w.Q.rows(w.db, AS_OF);
  const g = w.Q.group(rows, ["cf01", "cf02"]);
  assert.equal(g.reduce((n, x) => n + x.count, 0), rows.length);
  assert.deepStrictEqual(plain(g.map(x => x.label)), ["100", "200", "(blank)"]);
  assert.equal(g[2].value, null);
  const g100 = g[0];
  assert.equal(g100.key, "cf01");
  assert.deepStrictEqual(plain(g100.children.map(x => x.label + ":" + x.count)), ["U-2:1", "U-10:1", "(blank):1"]);
  assert.ok(Array.isArray(g100.children[0].rows));
  assert.equal(g100.children[0].rows[0].docId, w.d[0].id);
  assert.equal(g100.children[0].children, undefined);
});

test("group: more than 4 keys throws GROUP_LIMIT; no keys -> []", () => {
  const w = world();
  const rows = w.Q.rows(w.db, AS_OF);
  assert.throws(() => w.Q.group(rows, ["cf01", "cf02", "cf03", "title", "docNo"]), e => e.code === "GROUP_LIMIT");
  assert.equal(w.Q.group(rows, ["cf01", "cf02", "cf03", "title"]).length, 3);
  assert.deepStrictEqual(plain(w.Q.group(rows, [])), []);
});

test("sort: nulls last in both directions; natural order", () => {
  const w = world();
  const rows = w.Q.rows(w.db, AS_OF);
  assert.deepStrictEqual(ids(w.Q.sort(rows, "st.days", "desc"), w), [3, 4, 1, 2, 5]);
  const desc = w.Q.sort(rows, "st.days", "desc").map(r => r.v["st.days"]);
  assert.deepStrictEqual(plain(desc), [40, 40, 9, 2, null]);
  const asc = w.Q.sort(rows, "st.days", "asc").map(r => r.v["st.days"]);
  assert.deepStrictEqual(plain(asc), [2, 9, 40, 40, null]);
  assert.deepStrictEqual(ids(w.Q.sort(rows, "cf02", "asc"), w), [1, 5, 2, 3, 4]);
  assert.deepStrictEqual(ids(w.Q.sort(rows, "cf03", "asc"), w).slice(0, 2), [2, 1]);
  assert.notEqual(w.Q.sort(rows, "docNo", "asc"), rows);
});

test("distinctValues", () => {
  const w = world();
  const rows = w.Q.rows(w.db, AS_OF);
  assert.deepStrictEqual(plain(w.Q.distinctValues(rows, "cf02")), ["U-2", "U-10"]);
});

// Progress columns (WP6): stage and percent as of the register's date, manHours as a number.
test("progress columns: catalog, stage and percent per row, grouping by stage, export", () => {
  const w = world();
  w.M.update(w.db, "documents", w.d[2].id, { manHours: 40 });
  // D-3 (target AFC) issued AFC but not closed: counts as IFA (spec 8 rule).
  w.E.actions.addRevisionOnly(w.db, { docId: w.d[2].id, rev: "B", purpose: "AFC", date: "2026-11-05" });
  const cat = w.Q.fieldCatalog(w.db);
  for (const [k, t] of [["manHours", "number"], ["progressStage", "text"], ["progressPct", "number"]]) {
    const f = cat.find((x) => x.key === k);
    assert.ok(f, k);
    assert.equal(f.type, t, k);
  }
  assert.equal(cat.find((x) => x.key === "progressStage").label, "Progress stage");
  assert.equal(cat.find((x) => x.key === "progressPct").label, "Progress %");
  const rows = w.Q.rows(w.db, AS_OF);
  const v = (i) => [rows[i].v.progressStage, rows[i].v.progressPct];
  assert.deepStrictEqual(v(2), ["IFA", 60]);
  assert.equal(rows[2].v.manHours, 40);
  assert.deepStrictEqual(v(0), ["IFR", 30]);
  assert.deepStrictEqual(v(3), ["Not issued", 0]);
  assert.deepStrictEqual(v(4), ["IFI", 100]);
  // As of a date before D-3's AFC issue it was not issued yet.
  assert.deepStrictEqual([w.Q.rows(w.db, "2026-11-03")[2].v.progressStage], ["Not issued"]);
  const g = w.Q.group(rows, ["progressStage"]);
  assert.deepStrictEqual(plain(g.map((n) => [n.label, n.count])), [["IFA", 1], ["IFI", 1], ["IFR", 2], ["Not issued", 1]]);
  const n = w.Q.filter(rows, [{ key: "progressPct", op: "gte", value: 60 }]);
  assert.deepStrictEqual(ids(n, w), [3, 5]);
  const csv = w.E.exporter.registerCsv(w.db, { asOf: AS_OF, columns: ["docNo", "manHours", "progressStage", "progressPct"], groupKeys: [] });
  assert.ok(/Doc No,Man-hours,Progress stage,Progress %/.test(csv), csv);
  assert.ok(/D-3,40,IFA,60/.test(csv), csv);
  assert.ok(/D-4,,Not issued,0/.test(csv), csv);
});

test("progress columns: an AB-FB document shows 'AB-FB' and its percent", () => {
  const w = world();
  const d = w.d[2];
  w.E.actions.addRevisionOnly(w.db, { docId: d.id, rev: "B", purpose: "AFC", date: "2026-11-05" });
  w.M.update(w.db, "documents", d.id, { asBuiltDate: "2026-11-06" });
  // Not closed: the mark alone still counts (the op refuses unclosed documents, the stage does not check).
  const r = w.Q.rows(w.db, AS_OF)[2].v;
  assert.deepStrictEqual([r.progressStage, r.progressPct], ["AB-FB", 100]);
});
