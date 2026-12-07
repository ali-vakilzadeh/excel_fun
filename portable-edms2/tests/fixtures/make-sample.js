// Writes tests/fixtures/sample-data.js: a realistic, deterministic database for smoke tests
// and demos. Run from anywhere: node portable-edms/tests/fixtures/make-sample.js
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("../helpers/load");

const E = load(["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js"]);
const M = E.model, A = E.actions;

// Deterministic ids and randomness.
let idCounter = 0;
E.util.uid = (prefix) => prefix + "_" + (++idCounter).toString(36).padStart(4, "0");
let seed = 20261206;
function rnd() { // mulberry32
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const chance = (p) => rnd() < p;
function addDays(iso, n) { return new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10); }

const db = M.createEmptyDb("Sample Gas Plant Expansion");
const fields = ["Area", "Unit", "Discipline", "Doc Type", "Package", "WBS"].map((label) => M.addCustomField(db, { label }));
const vendors = [
  M.add(db, "parties", { name: "Alpha Pumps Ltd", kind: "originator" }),
  M.add(db, "parties", { name: "Beta Valves Co", kind: "originator" })
];
const designer = M.add(db, "parties", { name: "Detail Designer", kind: "originator" });

const AREAS = ["100", "200", "300", "400"];
const DISC = { VD: ["Mechanical", "Instrument", "Electrical"], DD: ["Piping", "Civil", "Process", "Electrical", "Instrument"] };
const TYPES = { VD: ["Datasheet", "GA Drawing", "Calculation", "Manual"], DD: ["Drawing", "Specification", "Calculation", "Isometric", "Report"] };
const TITLES = ["layout", "general arrangement", "calculation note", "datasheet", "specification", "cable schedule", "isometric", "foundation plan", "P&ID", "line list"];

// 200 documents: 80 vendor (VD), 120 designer (DD).
const docs = [];
for (let i = 0; i < 200; i++) {
  const vd = i < 80;
  const cls = vd ? "VD" : "DD";
  const orig = vd ? vendors[i % 2] : designer;
  const area = pick(AREAS);
  const disc = pick(DISC[cls]);
  const no = (vd ? "VD-" + (i % 2 ? "BV" : "AP") : "DD-" + disc.slice(0, 2).toUpperCase()) + "-" + String(1001 + i);
  const target = chance(0.1) ? "IFI" : pick(["AFD", "AFP", "AFC", "AFC"]);
  const unit = "U-" + pick([1, 2, 5, 10, 12, 20]);
  docs.push(M.add(db, "documents", {
    docNo: no, title: disc + " " + pick(TITLES) + " " + (i + 1), originatorId: orig.id, docClass: cls,
    targetFinal: target, createdAt: "2026-07-01",
    custom: {
      [fields[0].id]: area, [fields[1].id]: unit, [fields[2].id]: disc, [fields[3].id]: pick(TYPES[cls]),
      [fields[4].id]: vd ? "PKG-" + (i % 2 ? "V2" : "V1") : (chance(0.2) ? "" : "PKG-D" + (1 + (i % 3))),
      [fields[5].id]: "WBS-" + area + "." + (1 + (i % 4))
    }
  }));
}

// Lifecycle per batch of up to 5 documents from the same originator.
const LAST_DAY = "2026-11-30";
const byOrig = {};
docs.forEach((d) => (byOrig[d.originatorId] = byOrig[d.originatorId] || []).push(d));
const batches = [];
Object.values(byOrig).forEach((list) => { for (let i = 0; i < list.length; i += 5) batches.push(list.slice(i, i + 5)); });

const revLetters = ["A", "B", "C", "D", "E"];
batches.forEach((batch, bi) => {
  // ~12% of batches never sent anything (Awaiting originator).
  if (bi % 8 === 7) return;
  let day = addDays("2026-08-01", bi * 2);
  const orig = batch[0].originatorId;
  const received = A.receiveFromOriginator(db, {
    date: day, fromId: orig,
    items: batch.map((d) => ({ docId: d.id, rev: d.targetFinal === "IFI" ? "0" : "A", purpose: d.targetFinal === "IFI" ? "IFI" : "IFR" }))
  });
  const review = received.revisions.filter((r, i) => batch[i].targetFinal !== "IFI");
  // Some batches stay with the controller.
  if (!review.length || bi % 8 === 6) return;
  day = addDays(day, 2);
  A.sendToReviewers(db, { reviewers: ["A", "B"], date: day, purpose: "IFR", items: review.map((r) => ({ docId: r.docId, revId: r.id })) });

  review.forEach((rev0) => {
    const doc = M.get(db, "documents", rev0.docId);
    let rev = rev0, d = day, cycle = 0;
    const result = { A: null, B: null };
    const pendingFor = { A: true, B: true };
    for (;;) {
      // Reviewers answer (some stay pending in the latest cycle).
      const answered = [];
      for (const x of ["A", "B"]) {
        if (!pendingFor[x]) continue;
        if (chance(cycle === 0 ? 0.1 : 0.15)) continue; // still under review
        const res = chance(0.45 + cycle * 0.2) ? "AP" : pick(["AN", "AN", "RJ"]);
        const rd = addDays(d, 6 + Math.floor(rnd() * 10));
        if (rd > LAST_DAY) continue;
        answered.push(A.receiveFromReviewer(db, { reviewer: x, date: rd, items: [{ docId: doc.id, revId: rev.id, result: res }] }).commentSheets[0]);
        result[x] = res; pendingFor[x] = false;
      }
      if (pendingFor.A || pendingFor.B) return;                  // UNDER_REVIEW
      const needing = ["A", "B"].filter((x) => result[x] !== "AP");
      if (!needing.length) {
        // Closed; ~25% get a later re-issue for information.
        if (chance(0.25)) {
          const rd = addDays(answered.length ? answered[answered.length - 1].date : d, 20);
          if (rd <= LAST_DAY) A.receiveFromOriginator(db, { date: rd, fromId: doc.originatorId, items: [{ docId: doc.id, rev: revLetters[cycle + 1], purpose: "IFI" }] });
        }
        return;
      }
      const lastSheet = answered.reduce((m, c) => (c.date > m ? c.date : m), d);
      d = addDays(lastSheet, 1);
      A.forwardToOriginator(db, { toId: doc.originatorId, date: d, items: [{ docId: doc.id, revId: rev.id }] });
      if (chance(0.3) || cycle >= 3) return;                     // REVISE
      d = addDays(d, 8 + Math.floor(rnd() * 8));
      if (d > LAST_DAY) return;
      const crsIds = db.commentSheets.filter((c) => c.revId === rev.id).map((c) => c.id);
      rev = A.receiveFromOriginator(db, {
        date: d, fromId: doc.originatorId,
        items: [{ docId: doc.id, rev: revLetters[cycle + 1], purpose: "IFA", reply: { answersCrsIds: crsIds } }]
      }).revisions[0];
      if (chance(0.2)) return;                                   // WITH_CTRL
      d = addDays(d, 2);
      if (d > LAST_DAY) return;
      A.sendToReviewers(db, { reviewers: needing, date: d, purpose: "IFA", items: [{ docId: doc.id, revId: rev.id }] });
      needing.forEach((x) => (pendingFor[x] = true));
      cycle++;
    }
  });
});

const errors = M.validateDb(db);
if (errors.length) { console.error(errors.slice(0, 10).join("\n")); process.exit(1); }
const out = path.join(__dirname, "sample-data.js");
fs.writeFileSync(out, "window.EDMS_DATA = " + JSON.stringify(db, null, 1) + ";\n");
// The same file is shipped as the demo project that demo.html opens.
fs.copyFileSync(out, path.join(__dirname, "..", "..", "demo", "demo-data.js"));
const counts = {};
Object.values(E.status.all(db, "2026-12-06")).forEach((s) => { counts[s.state] = (counts[s.state] || 0) + 1; });
console.log("wrote " + out + ": " + db.documents.length + " docs, " + db.revisions.length + " revisions, " +
  db.transmittals.length + " TRs, " + db.commentSheets.length + " CRS, " + db.replySheets.length + " RPL; states " + JSON.stringify(counts));
