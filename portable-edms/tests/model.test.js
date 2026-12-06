const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js"];
function fresh() { const E = load(FILES); return { E, M: E.model, db: E.model.createEmptyDb("P") }; }
function code(fn) { try { fn(); } catch (e) { return e.code; } return "no throw"; }

function seed(M, db) {
  const doc = M.add(db, "documents", { docNo: "DOC-001", title: "Plot plan" });
  const rev = M.add(db, "revisions", { docId: doc.id, rev: "A", purpose: "IFR", date: "2026-11-01" });
  return { doc, rev };
}

test("createEmptyDb is valid with defaults", () => {
  const { M, db } = fresh();
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
  assert.equal(db.schemaVersion, 1);
  assert.ok(db.settings.reviewers.A.enabled && db.settings.reviewers.B.enabled);
  assert.equal(db.settings.lists.reviewResult.find(r => r.code === "AP").approves, true);
  assert.equal(db.settings.lists.reviewResult.find(r => r.code === "AN").approves, false);
  assert.deepStrictEqual(plain(db.settings.lists.finalStatus), ["IFI", "AFD", "AFP", "AFC"]);
  assert.deepStrictEqual(plain(db.settings.lists.issuePurpose), ["IFR", "IFA", "IFI", "AFD", "AFP", "AFC"]);
  assert.deepStrictEqual(plain(db.settings.numbering), { trIn: "TR-IN-{0000}", trOut: "TR-OUT-{0000}", crs: "CRS-{0000}", rpl: "RPL-{0000}" });
  assert.deepStrictEqual(plain(db.settings.parties.map(p => p.id + ":" + p.kind)), ["p_A:reviewer", "p_B:reviewer", "p_CTRL:controller"]);
  assert.equal(db.settings.reviewers.A.partyId, "p_A");
  assert.equal(db.settings.projectName, "P");
});

test("duplicate docNo differing by case/spaces throws DUPLICATE", () => {
  const { M, db } = fresh();
  M.add(db, "documents", { docNo: "DOC-001" });
  assert.equal(code(() => M.add(db, "documents", { docNo: " doc-001 " })), "DUPLICATE");
  assert.equal(db.documents.length, 1);
  assert.equal(M.findDocByNo(db, "doc-001 ").docNo, "DOC-001");
  assert.equal(M.normDocNo(" doc-1 "), "DOC-1");
});

test("add assigns ids, defaults and emits db:changed", () => {
  const { E, M, db } = fresh();
  let events = 0; E.bus.on("db:changed", () => events++);
  const d = M.add(db, "documents", { docNo: "X-1" });
  assert.match(d.id, /^doc_/);
  assert.deepStrictEqual(plain(d.custom), {});
  assert.ok(E.util.isIsoDate(d.createdAt));
  assert.equal(events, 1);
  assert.equal(M.get(db, "documents", d.id), d);
});

test("add validates required fields, dates and references", () => {
  const { M, db } = fresh();
  const { doc, rev } = seed(M, db);
  assert.equal(code(() => M.add(db, "documents", { title: "no number" })), "REQUIRED");
  assert.equal(code(() => M.add(db, "revisions", { docId: doc.id, rev: "B", date: "2026-13-01" })), "BAD_DATE");
  assert.equal(code(() => M.add(db, "revisions", { docId: "doc_missing", rev: "B", date: "2026-11-02" })), "BAD_REF");
  assert.equal(code(() => M.add(db, "revisions", { docId: doc.id, rev: " a ", date: "2026-11-02" })), "DUPLICATE");
  assert.equal(code(() => M.add(db, "commentSheets", { docId: doc.id, revId: rev.id, reviewer: "A", result: "XX", date: "2026-11-05" })), "BAD_RESULT");
  assert.equal(code(() => M.add(db, "transmittals", { number: "T1", direction: "in", date: "2026-11-01", items: [{ docId: doc.id, revId: rev.id }] })), "REQUIRED");
});

test("update merges patch, keeps id, validates", () => {
  const { M, db } = fresh();
  const { doc } = seed(M, db);
  M.add(db, "documents", { docNo: "DOC-002" });
  M.update(db, "documents", doc.id, { title: "New", custom: { cf01: "x" } });
  assert.equal(doc.title, "New");
  assert.equal(doc.custom.cf01, "x");
  assert.equal(code(() => M.update(db, "documents", doc.id, { docNo: "doc-002" })), "DUPLICATE");
  assert.equal(doc.docNo, "DOC-001");
  M.update(db, "documents", doc.id, { docNo: "doc-001" });
  assert.equal(doc.docNo, "doc-001");
});

test("reviewers: cannot disable both", () => {
  const { M, db } = fresh();
  M.setReviewerEnabled(db, "A", false);
  assert.equal(db.settings.reviewers.A.enabled, false);
  assert.equal(code(() => M.setReviewerEnabled(db, "B", false)), "LAST_REVIEWER");
  assert.equal(db.settings.reviewers.B.enabled, true);
  M.setReviewerEnabled(db, "A", true);
  M.setReviewerEnabled(db, "B", false);
  assert.equal(db.settings.reviewers.B.enabled, false);
});

test("custom fields: 50 max, ids cf01..cf50", () => {
  const { M, db } = fresh();
  let f;
  for (let i = 1; i <= 50; i++) f = M.addCustomField(db, { label: "F" + i, type: "text" });
  assert.equal(f.id, "cf50");
  assert.equal(db.settings.customFields[0].id, "cf01");
  assert.equal(code(() => M.addCustomField(db, { label: "F51" })), "FIELD_LIMIT");
  assert.equal(db.settings.customFields.length, 50);
});

test("removeCustomField deletes values from every document", () => {
  const { M, db } = fresh();
  const f1 = M.addCustomField(db, { label: "Area" });
  const f2 = M.addCustomField(db, { label: "Disc" });
  M.add(db, "documents", { docNo: "D1", custom: { [f1.id]: "10", [f2.id]: "PI" } });
  M.add(db, "documents", { docNo: "D2", custom: { [f1.id]: "20" } });
  M.removeCustomField(db, f1.id);
  assert.ok(db.documents.every(d => !(f1.id in d.custom)));
  assert.equal(db.documents[0].custom[f2.id], "PI");
  assert.deepStrictEqual(plain(db.settings.customFields.map(f => f.id)), [f2.id]);
  assert.equal(M.addCustomField(db, { label: "Again" }).id, "cf01");
});

test("remove refuses records still referenced (IN_USE)", () => {
  const { M, db } = fresh();
  const { doc, rev } = seed(M, db);
  M.add(db, "transmittals", { number: "TR-OUT-0001", direction: "out", date: "2026-11-02", fromId: "p_CTRL", toId: "p_A", items: [{ docId: doc.id, revId: rev.id }] });
  assert.equal(code(() => M.remove(db, "revisions", rev.id)), "IN_USE");
  assert.equal(code(() => M.remove(db, "documents", doc.id)), "IN_USE");
  assert.equal(code(() => M.remove(db, "parties", "p_A")), "IN_USE");
  const r2 = M.add(db, "revisions", { docId: doc.id, rev: "B", purpose: "IFA", date: "2026-11-09" });
  M.remove(db, "revisions", r2.id);
  assert.equal(db.revisions.length, 1);
});

test("migrate fills defaults; newer schema throws", () => {
  const { M } = fresh();
  const db = M.migrate({ schemaVersion: 1, documents: [] });
  assert.deepStrictEqual(plain(db.settings.lists.finalStatus), ["IFI", "AFD", "AFP", "AFC"]);
  assert.deepStrictEqual(plain(db.revisions), []);
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
  assert.equal(code(() => M.migrate({ schemaVersion: 2 })), "SCHEMA_TOO_NEW");
});

test("validateDb flags bad dates, duplicates, dangling refs, both reviewers off", () => {
  const { M, db } = fresh();
  const { doc } = seed(M, db);
  db.revisions[0].date = "2026-13-01";
  db.documents.push({ id: "doc_x", docNo: "doc-001", custom: {} });
  db.revisions.push({ id: "rev_x", docId: "doc_gone", rev: "A", date: "2026-11-01" });
  db.settings.reviewers.A.enabled = false; db.settings.reviewers.B.enabled = false;
  const errs = M.validateDb(db).join("\n");
  assert.match(errs, /2026-13-01/);
  assert.match(errs, /duplicate docNo/i);
  assert.match(errs, /doc_gone/);
  assert.match(errs, /reviewer/i);
  assert.ok(doc);
});

test("partyName", () => {
  const { M, db } = fresh();
  assert.equal(M.partyName(db, "p_B"), "Client");
  assert.equal(M.partyName(db, null), "");
});

test("batch keeps docNo/id lookups correct across add, update, rollback", () => {
  const { M, db } = fresh();
  M.add(db, "documents", { docNo: "K-1" });
  M.batch(db, () => {
    const d = M.add(db, "documents", { docNo: "K-2" });
    assert.equal(M.findDocByNo(db, "k-2"), d);
    assert.equal(M.get(db, "documents", d.id), d);
    M.update(db, "documents", d.id, { docNo: "K-3" });
    assert.equal(M.findDocByNo(db, "K-2"), undefined);
    assert.equal(code(() => M.add(db, "documents", { docNo: "k-3" })), "DUPLICATE");
    M.add(db, "documents", { docNo: "K-2" });
  });
  assert.deepStrictEqual(plain(db.documents.map(d => d.docNo)), ["K-1", "K-3", "K-2"]);
  assert.throws(() => M.batch(db, () => { M.add(db, "documents", { docNo: "K-9" }); throw new Error("boom"); }));
  assert.equal(M.findDocByNo(db, "K-9"), undefined);
  M.add(db, "documents", { docNo: "K-9" });
  assert.equal(db.documents.length, 4);
});

test("settings.views: empty in a new db, filled in by migrate, kept when present", () => {
  const { M, db } = fresh();
  assert.deepStrictEqual(plain(db.settings.views), []);
  const old = M.createEmptyDb("Old");
  delete old.settings.views;
  assert.deepStrictEqual(plain(M.migrate(old).settings.views), []);
  const kept = M.createEmptyDb("Kept");
  kept.settings.views = [{ name: "By area", groupKeys: ["cf01"], filters: [], columns: ["docNo"] }];
  assert.equal(M.migrate(kept).settings.views[0].name, "By area");
  assert.deepStrictEqual(plain(M.validateDb(kept)), []);
});
