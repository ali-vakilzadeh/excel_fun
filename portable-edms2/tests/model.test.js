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
  assert.equal(db.schemaVersion, 2);
  assert.ok(db.settings.reviewers.A.enabled && db.settings.reviewers.B.enabled);
  assert.equal(db.settings.lists.reviewResult.find(r => r.code === "AP").approves, true);
  assert.equal(db.settings.lists.reviewResult.find(r => r.code === "AN").approves, false);
  assert.deepStrictEqual(plain(db.settings.lists.finalStatus), ["IFI", "AFD", "AFP", "AFC"]);
  assert.deepStrictEqual(plain(db.settings.lists.issuePurpose), ["IFR", "IFA", "IFI", "AFD", "AFP", "AFC"]);
  assert.deepStrictEqual(plain(db.settings.numbering), { trIn: "TR-IN-{0000}", trOut: "TR-OUT-{0000}", crs: "CRS-{0000}", rpl: "RPL-{0000}", ar: "AR-{0000}" });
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
  assert.equal(code(() => M.migrate({ schemaVersion: 3 })), "SCHEMA_TOO_NEW");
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

test("settings.views: not in a new db; migrate deletes it (v2 keeps views in the browser)", () => {
  const { M, db } = fresh();
  assert.equal("views" in db.settings, false);
  const old = M.createEmptyDb("Old");
  old.schemaVersion = 1;
  old.settings.views = [{ name: "By area", groupKeys: ["cf01"], filters: [], columns: ["docNo"] }];
  assert.equal("views" in M.migrate(old).settings, false);
  assert.deepStrictEqual(plain(M.validateDb(old)), []);
});

// ---- settings mutators used by the Settings tab (WP5) ------------------------------------
test("listUsage counts records that use a code; removeListValue refuses a used code with the count", () => {
  const { E, M, db } = fresh();
  seed(M, db);
  M.add(db, "documents", { docNo: "DOC-002", targetFinal: "AFC" });
  assert.equal(M.listUsage(db, "issuePurpose", "IFR"), 1);
  assert.equal(M.listUsage(db, "finalStatus", "AFC"), 1);
  assert.equal(M.listUsage(db, "reviewResult", "AN"), 0);
  let e = null; try { M.removeListValue(db, "issuePurpose", "IFR"); } catch (x) { e = x; }
  assert.equal(e.code, "IN_USE");
  assert.equal(e.message, "'IFR' is used by 1 revision, so it cannot be removed");
  M.removeListValue(db, "issuePurpose", "AFP");
  assert.ok(db.settings.lists.issuePurpose.indexOf("AFP") < 0);
  assert.equal(code(() => M.removeListValue(db, "finalStatus", "AFC")), "IN_USE");
  assert.equal(code(() => M.removeListValue(db, "finalStatus", "nope")), "NOT_FOUND");
  assert.equal(code(() => M.removeListValue(db, "bogus", "x")), "BAD_LIST");
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
});

test("addListValue trims, refuses blanks and duplicates (any case); review results carry label and approves", () => {
  const { M, db } = fresh();
  M.addListValue(db, "issuePurpose", " IFC ");
  assert.equal(db.settings.lists.issuePurpose.slice(-1)[0], "IFC");
  assert.equal(code(() => M.addListValue(db, "issuePurpose", "ifc")), "DUPLICATE");
  assert.equal(code(() => M.addListValue(db, "finalStatus", "  ")), "REQUIRED");
  M.addListValue(db, "reviewResult", { code: "NR", label: "Not reviewed", approves: false });
  assert.deepStrictEqual(plain(db.settings.lists.reviewResult.slice(-1)[0]), { code: "NR", label: "Not reviewed", approves: false });
  assert.equal(code(() => M.addListValue(db, "reviewResult", { code: "ap", label: "x" })), "DUPLICATE");
});

test("review results: label and approves are editable; the last approving code cannot go", () => {
  const { M, db } = fresh();
  M.updateReviewResult(db, "AN", { label: "Approved as noted", approves: true });
  assert.deepStrictEqual(plain(db.settings.lists.reviewResult[1]), { code: "AN", label: "Approved as noted", approves: true });
  M.updateReviewResult(db, "AN", { approves: false });
  assert.equal(code(() => M.updateReviewResult(db, "AP", { approves: false })), "LAST_APPROVAL");
  assert.equal(code(() => M.removeListValue(db, "reviewResult", "AP")), "LAST_APPROVAL");
  assert.equal(code(() => M.updateReviewResult(db, "XX", { label: "x" })), "NOT_FOUND");
  M.removeListValue(db, "reviewResult", "RJ");
  assert.deepStrictEqual(plain(db.settings.lists.reviewResult.map((r) => r.code)), ["AP", "AN", "CM"]);
});

test("updateCustomField changes label, type and options; labels stay unique", () => {
  const { M, db } = fresh();
  const a = M.addCustomField(db, { label: "Area" });
  M.addCustomField(db, { label: "Unit" });
  M.updateCustomField(db, a.id, { label: " Plant area ", type: "list", options: ["100", " 200 ", ""] });
  assert.deepStrictEqual(plain(db.settings.customFields[0]), { id: "cf01", label: "Plant area", type: "list", options: ["100", "200"] });
  assert.equal(code(() => M.updateCustomField(db, a.id, { label: "unit" })), "DUPLICATE");
  assert.equal(code(() => M.updateCustomField(db, a.id, { label: "" })), "REQUIRED");
  assert.equal(code(() => M.updateCustomField(db, a.id, { type: "money" })), "BAD_TYPE");
  assert.equal(code(() => M.updateCustomField(db, "cf09", { label: "x" })), "NOT_FOUND");
});

test("renameReviewer renames the reviewer and its party; updateParty keeps one controller", () => {
  const { M, db } = fresh();
  M.renameReviewer(db, "B", " Owner Co ");
  assert.equal(db.settings.reviewers.B.name, "Owner Co");
  assert.equal(M.partyName(db, "p_B"), "Owner Co");
  assert.equal(code(() => M.renameReviewer(db, "B", " ")), "REQUIRED");
  assert.equal(code(() => M.renameReviewer(db, "C", "x")), "BAD_REVIEWER");
  assert.equal(code(() => M.updateParty(db, "p_CTRL", { kind: "other" })), "LAST_CONTROLLER");
  const p = M.add(db, "parties", { name: "DCC 2", kind: "controller" });
  M.updateParty(db, "p_CTRL", { kind: "other" });
  assert.equal(M.controllerId(db), p.id);
  M.updateParty(db, "p_A", { name: "Agent X" });
  assert.equal(db.settings.reviewers.A.name, "Agent X", "a reviewer's party name is the reviewer's name");
  assert.equal(code(() => M.updateParty(db, p.id, { kind: "boss" })), "BAD_VALUE");
});

// ---- v2 (WP1 T1.1) --------------------------------------------------------------------------
const fs = require("node:fs");
const path = require("node:path");
function sampleV1() {
  const text = fs.readFileSync(path.join(__dirname, "fixtures", "sample-data.js"), "utf8");
  const body = text.slice(text.indexOf("=") + 1).trim();
  return JSON.parse(body.endsWith(";") ? body.slice(0, -1) : body);
}
const BS = String.fromCharCode(92);
const PRESET = { NOT_ISSUED: 0, IFR: 30, IFA: 60, IFI: 100, AFD: 90, AFP: 90, AFC: 90, AB_FB: 100 };

test("v2: createEmptyDb has the v2 defaults", () => {
  const { M, db } = fresh();
  assert.equal(M.SCHEMA_VERSION, 2);
  assert.deepStrictEqual(plain(db.settings.lists.reviewResult.find(r => r.code === "CM")), { code: "CM", label: "Commented", approves: false });
  assert.deepStrictEqual(plain(db.settings.progress), PRESET);
  assert.equal(db.settings.maxUploadMb, 200);
  assert.equal(db.settings.mdlImportedAt, null);
  assert.deepStrictEqual(plain(db.settings.parties.map(p => p.id + ":" + p.code)), ["p_A:A", "p_B:B", "p_CTRL:CTRL"]);
  assert.deepStrictEqual(plain(db.additionRequests), []);
});

test("v2: migrate upgrades the v1 sample db", () => {
  const { M } = fresh();
  const db = M.migrate(sampleV1());
  assert.equal(db.schemaVersion, 2);
  assert.ok(db.revisions.length > 0 && db.revisions.every(r => Array.isArray(r.files) && !("file" in r)));
  assert.ok(db.settings.lists.reviewResult.some(r => r.code === "CM"));
  assert.equal("views" in db.settings, false);
  assert.ok(db.documents.every(d => d.manHours === null && d.asBuiltDate === null));
  assert.ok(db.commentSheets.every(c => c.forwardedTrId === null && c.note === ""));
  assert.deepStrictEqual(plain(db.settings.progress), PRESET);
  assert.equal(db.settings.maxUploadMb, 200);
  assert.equal(db.settings.mdlImportedAt, null);
  assert.equal(db.settings.numbering.ar, "AR-{0000}");
  assert.deepStrictEqual(plain(db.additionRequests), []);
  assert.deepStrictEqual(plain(db.settings.parties.map(p => p.code)), ["REVIEWAGENT", "CLIENT", "DOCUMENTCONTROLLER", "ALPHAPUMPSLTD", "BETAVALVESCO", "DETAILDESIGNER"]);
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
});

test("v2: migrate turns a revision's file into files (both slash kinds), null into []", () => {
  const { M } = fresh();
  const v1 = M.createEmptyDb("P");
  v1.schemaVersion = 1;
  v1.documents.push({ id: "doc_1", docNo: "D-1", title: "", custom: {} });
  v1.revisions.push({ id: "rev_1", docId: "doc_1", rev: "A", purpose: "IFR", date: "2026-01-01", trInId: null, file: "files/V1/D-1_A.pdf" });
  v1.revisions.push({ id: "rev_2", docId: "doc_1", rev: "B", purpose: "IFR", date: "2026-01-02", trInId: null, file: "C:" + BS + "docs" + BS + "D-1_B.pdf" });
  v1.revisions.push({ id: "rev_3", docId: "doc_1", rev: "C", purpose: "IFR", date: "2026-01-03", trInId: null, file: null });
  const db = M.migrate(v1);
  assert.deepStrictEqual(plain(db.revisions.map(r => r.files)), [
    [{ path: "files/V1/D-1_A.pdf", name: "D-1_A.pdf", size: null }],
    [{ path: "C:" + BS + "docs" + BS + "D-1_B.pdf", name: "D-1_B.pdf", size: null }],
    []
  ]);
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
});

test("v2: migrate is idempotent; CM is added once and only on the upgrade from v1", () => {
  const { M } = fresh();
  const once = plain(M.migrate(sampleV1()));
  const twice = plain(M.migrate(M.migrate(sampleV1())));
  assert.deepStrictEqual(twice, once);
  assert.equal(once.settings.lists.reviewResult.filter(r => r.code === "CM").length, 1);
  const v2 = M.createEmptyDb("P");
  v2.settings.lists.reviewResult = v2.settings.lists.reviewResult.filter(r => r.code !== "CM");
  assert.equal(M.migrate(v2).settings.lists.reviewResult.some(r => r.code === "CM"), false, "a v2 db whose CM was removed keeps it removed");
});

test("v2: party codes come from the name, stay unique and within 20 characters", () => {
  const { M, db } = fresh();
  const a = M.add(db, "parties", { name: "Alpha Pumps Ltd", kind: "originator" });
  const b = M.add(db, "parties", { name: "alpha pumps ltd.", kind: "originator" });
  const c = M.add(db, "parties", { name: "Alpha Pumps Ltd", kind: "originator" });
  const long = M.add(db, "parties", { name: "International Engineering Contractors", kind: "originator" });
  const long2 = M.add(db, "parties", { name: "International Engineering Contractors", kind: "originator" });
  const fa = M.add(db, "parties", { id: "p_0042", name: "شرکت پارس", kind: "originator" });
  const own = M.add(db, "parties", { name: "Whatever", code: "V9", kind: "originator" });
  assert.deepStrictEqual([a.code, b.code, c.code], ["ALPHAPUMPSLTD", "ALPHAPUMPSLTD-2", "ALPHAPUMPSLTD-3"]);
  assert.equal(long.code, "INTERNATIONALENGINEE");
  assert.equal(long2.code, "INTERNATIONALENGIN-2");
  assert.equal(fa.code, "P0042");
  assert.equal(own.code, "V9");
  assert.ok(db.settings.parties.every(p => /^[A-Za-z0-9-]{1,20}$/.test(p.code)));
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
});

test("v2: validation of manHours, asBuiltDate, files, party codes and addition requests", () => {
  const { M, db } = fresh();
  const doc = M.add(db, "documents", { docNo: "D-1", manHours: 120, asBuiltDate: "2026-05-01" });
  assert.equal(M.add(db, "documents", { docNo: "D-2" }).manHours, null);
  assert.equal(code(() => M.add(db, "documents", { docNo: "D-3", manHours: -1 })), "BAD_VALUE");
  assert.equal(code(() => M.add(db, "documents", { docNo: "D-3", manHours: "12" })), "BAD_VALUE");
  assert.equal(code(() => M.add(db, "documents", { docNo: "D-3", asBuiltDate: "2026-13-01" })), "BAD_DATE");
  const rev = M.add(db, "revisions", { docId: doc.id, rev: "A", purpose: "IFR", date: "2026-01-01", files: [{ path: "V1/D-1/A/a.pdf", name: "a.pdf", size: 10 }] });
  assert.equal(rev.files.length, 1);
  assert.deepStrictEqual(plain(M.add(db, "revisions", { docId: doc.id, rev: "B", purpose: "IFR", date: "2026-01-02" }).files), []);
  assert.deepStrictEqual(plain(M.add(db, "revisions", { docId: doc.id, rev: "C", purpose: "IFR", date: "2026-01-03", file: "x/c.pdf" }).files), [{ path: "x/c.pdf", name: "c.pdf", size: null }]);
  assert.equal(code(() => M.add(db, "revisions", { docId: doc.id, rev: "D", purpose: "IFR", date: "2026-01-04", files: [{ name: "x" }] })), "BAD_VALUE");
  assert.equal(code(() => M.add(db, "revisions", { docId: doc.id, rev: "D", purpose: "IFR", date: "2026-01-04", files: "a.pdf" })), "BAD_VALUE");
  assert.equal(code(() => M.add(db, "parties", { name: "X", code: "ctrl" })), "DUPLICATE");
  assert.equal(code(() => M.add(db, "parties", { name: "X", code: "A B" })), "BAD_VALUE");
  assert.equal(code(() => M.add(db, "parties", { name: "X", code: "A123456789012345678901" })), "BAD_VALUE");
  const ar = M.add(db, "additionRequests", { number: "AR-0001", date: "2026-02-01", partyId: "p_A", requestedBy: "agent", fields: { docNo: "N-1" }, reason: "missing", state: "pending", decision: null });
  assert.match(ar.id, /^ar_/);
  assert.equal(code(() => M.add(db, "additionRequests", { number: "AR-0002", date: "2026-02-01", partyId: "p_A", state: "maybe" })), "BAD_VALUE");
  assert.equal(code(() => M.add(db, "additionRequests", { number: "ar-0001", date: "2026-02-01", partyId: "p_A", state: "pending" })), "DUPLICATE");
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
  db.settings.parties[0].code = "B";
  assert.match(M.validateDb(db).join("|"), /code/i);
});

test("v2: a new comment sheet gets forwardedTrId null and note ''", () => {
  const { M, db } = fresh();
  const { doc, rev } = seed(M, db);
  const c = M.add(db, "commentSheets", { number: "CRS-0001", docId: doc.id, revId: rev.id, reviewer: "A", result: "CM", date: "2026-11-05" });
  assert.equal(c.forwardedTrId, null);
  assert.equal(c.note, "");
});

test("v2: party codes are never Windows reserved names (they become folder names)", () => {
  const { M, db } = fresh();
  const con = M.add(db, "parties", { name: "Con", kind: "originator" });
  const lpt = M.add(db, "parties", { name: "LPT 1", kind: "originator" });
  assert.equal(con.code, "CON-2");
  assert.equal(lpt.code, "LPT1-2");
  ["nul", "CON", "Aux", "PRN", "COM1", "lpt9"].forEach((c) => {
    assert.equal(code(() => M.add(db, "parties", { name: "X " + c, code: c, kind: "originator" })), "BAD_VALUE", c);
  });
  assert.equal(M.add(db, "parties", { name: "Conveyors", code: "CONV", kind: "originator" }).code, "CONV");
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
});

test("MI1: revisions get note '' by default; a migrated flag is kept through update and validateDb", () => {
  const { M, db } = fresh();
  const doc = M.add(db, "documents", { docNo: "DOC-001", title: "Plot plan", migrated: true });
  const rev = M.add(db, "revisions", { docId: doc.id, rev: "A", date: "2026-11-01" });
  assert.equal(rev.note, "");
  const r2 = M.add(db, "revisions", { docId: doc.id, rev: "B", date: "2026-11-02", migrated: true, note: "Rev.: B" });
  M.update(db, "revisions", r2.id, { purpose: "" });
  assert.equal(M.get(db, "revisions", r2.id).migrated, true);
  assert.equal(M.get(db, "revisions", r2.id).note, "Rev.: B");
  M.update(db, "documents", doc.id, { title: "Plot plan 2" });
  assert.equal(M.get(db, "documents", doc.id).migrated, true);
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
});

test("inside a batch the indexed duplicate checks see adds and updates (rev per document, numbers)", () => {
  const { M, db } = fresh();
  const { doc, rev } = seed(M, db);
  const tr = (number) => M.add(db, "transmittals", { number, direction: "out", date: "2026-11-02", fromId: "p_CTRL", toId: "p_A", items: [{ docId: doc.id, revId: rev.id }] });
  M.batch(db, () => {
    tr("TR-OUT-0001");
    assert.equal(code(() => M.add(db, "revisions", { docId: doc.id, rev: " a ", date: "2026-11-02" })), "DUPLICATE");
    assert.equal(code(() => tr("tr-out-0001")), "DUPLICATE");
    const b = M.add(db, "revisions", { docId: doc.id, rev: "B", date: "2026-11-03" });
    assert.equal(code(() => M.add(db, "revisions", { docId: doc.id, rev: "b", date: "2026-11-04" })), "DUPLICATE", "an add in the batch is seen");
    // a changed key: the new one is taken, the old one is free
    M.update(db, "revisions", b.id, { rev: "C" });
    assert.equal(code(() => M.add(db, "revisions", { docId: doc.id, rev: "C", date: "2026-11-04" })), "DUPLICATE");
    M.add(db, "revisions", { docId: doc.id, rev: "B", date: "2026-11-05" });
    const t2 = tr("TR-OUT-0002");
    M.update(db, "transmittals", t2.id, { number: "TR-OUT-0009" });
    assert.equal(code(() => tr("TR-OUT-0009")), "DUPLICATE");
    tr("TR-OUT-0002");
  });
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
});
