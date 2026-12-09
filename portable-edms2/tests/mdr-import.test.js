const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/status.js", "io/csv.js", "io/mdr-values.js", "io/mdr-import.js"];
const TODAY = "2026-12-09";
const CTX = { today: TODAY };

function rowsOf(E) {
  const bytes = fs.readFileSync(path.join(__dirname, "fixtures", "mdr-messy.csv"));
  const d = E.csv.decode(bytes);
  return E.csv.parse(typeof d === "string" ? d : d.text);
}

function setup() {
  const E = load(FILES);
  const M = E.model;
  const db = M.createEmptyDb("P");
  M.add(db, "parties", { id: "p_AC", name: "Acme Engineering", kind: "originator", code: "AC" });
  const rows = rowsOf(E);
  const profile = E.mdrImport.suggest(db, rows);
  profile.defaults.originatorId = "p_AC";
  return { E, M, db, rows, profile, H: rows[0] };
}
const col = (H, name) => H.indexOf(name);
const docByNo = (db, no) => db.documents.find((d) => d.docNo === no);
const revsOf = (db, d) => db.revisions.filter((r) => r.docId === d.id).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
const reportOf = (res, what) => res.report.filter((r) => r.what === what);

test("suggest: header aliases, date order, purpose from rev code, result words", () => {
  const { profile, H } = setup();
  const t = (name) => profile.columns[col(H, name)];
  assert.equal(t("Document No."), "doc.docNo");
  assert.equal(t("Description"), "doc.title");
  assert.equal(t("Acme Transmittal"), "sub.trInNumber");
  assert.equal(t("Rev."), "sub.rev");
  assert.equal(t("Received Date"), "sub.trInDate");
  assert.equal(t("Reviewer Code"), "a.result");
  assert.equal(t("Client LTR. NO."), "b.letterNo");
  assert.equal(t("STATUS"), "sub.fileStatus");
  assert.equal(t("Client STATUS"), "b.result");
  assert.equal(t("Duration"), "sub.note");
  assert.equal(t("S/N"), "sub.note");
  assert.equal(profile.dateOrder[col(H, "Reviewer Date")], "mdy");
  assert.equal(profile.revPurpose.D0, "IFR");
  assert.equal(profile.revPurpose.C1, "IFA");
  assert.equal(profile.revPurpose["00"], "AFC");
  assert.equal(profile.values["a.result"]["NO COMMENTS"], "AP");
  assert.equal(profile.values["a.result"]["NOT YET"], "");
  assert.equal(profile.values["a.result"].COMMENTED, "CM");
  assert.equal(profile.defaults.sentToA, true);
  assert.equal(profile.defaults.originatorId, "p_AC");   // set by setup(); suggest leaves it null
});

test("plan: fatal without a default originator or a Doc No column", () => {
  const { E, db, rows, profile, H } = setup();
  const p1 = JSON.parse(JSON.stringify(profile));
  p1.defaults.originatorId = null;
  assert.deepStrictEqual(plain(E.mdrImport.plan(db, rows, p1, CTX).fatal), ["Choose a default originator"]);
  const p2 = JSON.parse(JSON.stringify(profile));
  p2.columns[col(H, "Document No.")] = "skip";
  assert.ok(E.mdrImport.plan(db, rows, p2, CTX).fatal.some((f) => /Doc No/.test(f)));
  const p3 = JSON.parse(JSON.stringify(profile));
  p3.columns[col(H, "Description")] = "doc.docNo";
  assert.ok(E.mdrImport.plan(db, rows, p3, CTX).fatal.some((f) => /Two columns are mapped to/.test(f)));
});

test("plan: counts, grouping, merged duplicate, left out and made-up transmittals", () => {
  const { E, db, rows, profile } = setup();
  const res = E.mdrImport.plan(db, rows, profile, CTX);
  assert.deepStrictEqual(plain(res.fatal), []);
  const docNos = new Set(rows.slice(1).map((r) => r[1].trim()).filter(Boolean));
  assert.equal(res.counts.documents, docNos.size);
  assert.ok(reportOf(res, "left out").some((r) => r.row === 15));
  assert.ok(reportOf(res, "merged duplicate").some((r) => r.row === 7));
  assert.equal(res.counts.merged, 1);
  assert.ok(reportOf(res, "made-up transmittal").length > 0);
  assert.ok(reportOf(res, "guessed year").some((r) => r.row === 17));
  assert.ok(reportOf(res, "date out of order").some((r) => r.row === 25));
  assert.ok(reportOf(res, "differing document value").some((r) => r.row === 4 && r.original === "General arrangement (revised)"));
  assert.ok(res.counts.misfits > 0);
});

test("apply: records valid and migrated, revisions in order with purposes, notes and settings", () => {
  const { E, M, db, rows, profile } = setup();
  const res = E.mdrImport.apply(db, rows, profile, CTX);
  assert.deepStrictEqual(plain(M.validateDb(db)), []);
  assert.equal(db.settings.mdrImportedAt, TODAY);
  ["documents", "revisions", "transmittals", "commentSheets"].forEach((c) => {
    assert.ok(db[c].length > 0, c);
    assert.ok(db[c].every((r) => r.migrated === true), c + " all migrated");
  });
  assert.equal(res.counts.documents, db.documents.length);

  const ga = docByNo(db, "AC-GEN-DW-0001");
  assert.equal(ga.title, "General arrangement");   // the latest submission wins
  const gaRevs = revsOf(db, ga);
  assert.deepStrictEqual(plain(gaRevs.map((r) => r.rev)), ["D0", "D1", "00", "1"]);
  assert.deepStrictEqual(plain(gaRevs.map((r) => r.purpose)), ["IFR", "IFR", "AFC", "AFC"]);
  assert.ok(db.revisions.every((r) => /MDR row \d+$/.test(r.note)), "every revision note ends with 'MDR row N'");

  // leading tab trimmed; repeat of the same revision on a second TR is one revision, two items
  const pd = docByNo(db, "AC-PRO-DS-0002");
  assert.ok(pd, "tab trimmed from the Doc No");
  const pdRevs = revsOf(db, pd);
  assert.equal(pdRevs.length, 1);
  const trs = db.transmittals.filter((t) => t.direction === "in" && t.items.some((i) => i.revId === pdRevs[0].id));
  assert.deepStrictEqual(plain(trs.map((t) => t.number).sort()), ["AC-T-0001", "AC-T-0006"]);
  // multi-line result: worst wins, full text in the sheet note; letter cell whole in B's note
  const pdA = db.commentSheets.filter((c) => c.docId === pd.id && c.reviewer === "A");
  assert.ok(pdA.some((c) => c.result === "CM" && /COMMENTED \/ NO COMMENTS \/ NOT YET/.test(c.note)));
  const pdB = db.commentSheets.find((c) => c.docId === pd.id && c.reviewer === "B");
  assert.ok(pdB && /LT-HC-25-105 \/ C0 \/ 10-27-25/.test(pdB.note));

  // '#N/A' in a note column is kept as '** <col>: "#N/A"'
  const sp = docByNo(db, "AC-MEC-SP-0003");
  assert.ok(revsOf(db, sp).some((r) => r.note.indexOf('** Duration: "#N/A"') >= 0));
  // a misfit letter number gets a made-up number and its text in the notes
  assert.ok(db.transmittals.some((t) => t.toId === "p_B" && t.notes.indexOf('** Client LTR. NO.: "#N/A"') >= 0 && /^TR-OUT-\d{4}$/.test(t.number)));

  // sent to A: one TR-OUT to A per TR-IN with the migration note; every return is forwarded
  const trIn = db.transmittals.filter((t) => t.direction === "in");
  const toA = db.transmittals.filter((t) => t.direction === "out" && t.toId === "p_A");
  assert.equal(toA.length, trIn.length);
  assert.ok(toA.every((t) => t.notes.indexOf("Created by the MDR migration") >= 0));
  assert.ok(db.commentSheets.every((c) => c.forwardedTrId && M.get(db, "transmittals", c.forwardedTrId).toId === "p_AC"));

  // unknown originator -> default + note + report
  const tq = docByNo(db, "TQ-AC-0001");
  assert.equal(tq.originatorId, "p_AC");
  assert.ok(revsOf(db, tq)[0].note.indexOf('** Originator: "Zenith Partners"') >= 0);
  assert.ok(res.report.some((r) => r.row === 12 && r.what === "misfit (**)" && r.column === "Originator"));

  // Received Date '-' with fallback 'skip': the revision is left out, the document stays
  const cv = docByNo(db, "AC-CIV-DW-0005");
  assert.ok(cv);
  assert.equal(revsOf(db, cv).length, 0);
  assert.ok(res.report.some((r) => r.row === 16 && r.what === "left out"));

  // status: GA closed (A and B approve the last revision); the instrument index waits for B
  const st = E.status.all(db, TODAY);
  assert.equal(st[ga.id].closed, true);
  const ii = docByNo(db, "AC-INS-IL-0007");
  assert.equal(st[ii.id].stateLabel, "With controller");
  assert.ok(res.report.some((r) => r.what === "status differs" && r.docNo === "AC-INS-IL-0007" && /With controller/.test(r.importedAs)));

  // a second apply on the result fails (the op refuses earlier with NOT_EMPTY)
  assert.throws(() => E.mdrImport.apply(db, rows, profile, CTX));
});

test("apply: a hand-made document is updated, not duplicated, and not marked migrated", () => {
  const { E, M, db, rows, profile } = setup();
  const pre = M.add(db, "documents", { docNo: "AC-GEN-DW-0001", title: "Old title", originatorId: "p_AC" });
  E.mdrImport.apply(db, rows, profile, CTX);
  const same = db.documents.filter((d) => M.normDocNo(d.docNo) === "AC-GEN-DW-0001");
  assert.equal(same.length, 1);
  assert.equal(same[0].id, pre.id);
  assert.equal(same[0].title, "General arrangement");
  assert.notEqual(same[0].migrated, true);
});

test("plan: a fatal plan makes apply throw IMPORT_FATAL and write nothing", () => {
  const { E, db, rows, profile } = setup();
  profile.defaults.originatorId = null;
  let e = null;
  try { E.mdrImport.apply(db, rows, profile, CTX); } catch (x) { e = x; }
  assert.equal(e && e.code, "IMPORT_FATAL");
  assert.deepStrictEqual(plain(e.fatal), ["Choose a default originator"]);
  assert.equal(db.documents.length, 0);
});

test("nothing lost: every non-blank source cell is in a field, a note or the report", () => {
  const { E, db, rows, profile } = setup();
  const V = E.mdrValues;
  const res = E.mdrImport.apply(db, rows, profile, CTX);
  const strings = [];
  (function walk(v) {
    if (typeof v === "string") strings.push(v);
    else if (v && typeof v === "object") Object.keys(v).forEach((k) => walk(v[k]));
  })({ documents: db.documents, revisions: db.revisions, transmittals: db.transmittals, commentSheets: db.commentSheets });
  const has = (s) => strings.some((x) => x.indexOf(s) >= 0);
  const H = rows[0];
  const missing = [];
  for (let r = 1; r < rows.length; r++) {
    for (let c = 0; c < H.length; c++) {
      const cl = V.clean(rows[r][c]);
      if (cl.blank) continue;
      if (res.report.some((x) => x.row === r + 1 && x.column === H[c])) continue;
      if (V.lines(cl.text).every(has)) continue;
      // An Originator that names a party is kept as the document's originatorId.
      const doc = db.documents.find((d) => d.docNo === V.clean(rows[r][1]).text);
      const party = doc && db.settings.parties.find((p) => p.id === doc.originatorId);
      if (H[c] === "Originator" && party && [party.name, party.code].some((n) => n && n.toUpperCase() === cl.text.toUpperCase())) continue;
      const d = V.parseDate(cl.text, profile.dateOrder[c] || "dmy", null);
      if (d.iso && has(d.iso)) continue;
      missing.push("row " + (r + 1) + " " + H[c] + ": " + JSON.stringify(cl.text));
    }
  }
  assert.deepStrictEqual(missing, []);
});
