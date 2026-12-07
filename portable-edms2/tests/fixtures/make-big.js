"use strict";
// Builds a large project straight into a stopped server's pb_data/data.db for the perf tests
// (EDMS_PERF=1): 10,000 documents, 50,000 revisions, 1,000 transmittals, 50,000 comment sheets.
// Every document has revisions A..E from its vendor; each revision went to reviewer A (and the
// latest also to B); A returned a sheet on every revision (RJ on A..D, CM on E); B has not
// answered E, so every document is 'Under review'. lastState is precomputed with the core.
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { load } = require("../helpers/load");

const N_DOCS = 10000, REVS = ["A", "B", "C", "D", "E"], PER_TR = 160;   // 1,040 transmittals

function pad(n, w) { let s = String(n); while (s.length < w) s = "0" + s; return s; }
// PocketBase row ids: 15 characters of [a-z0-9].
function rowId(kind, n) { return "b" + kind + pad(n, 13); }

function buildDb(today) {
  const docs = [], revs = [], trs = [], crs = [];
  for (let i = 0; i < N_DOCS; i++) {
    docs.push({ docNo: "BIG-" + pad(i + 1, 5), title: "Big document " + (i + 1), originatorId: "p_V" + ((i % 5) + 1),
      targetFinal: "AFC", docClass: null, custom: {}, createdAt: "2026-01-01", manHours: 10, asBuiltDate: null, id: "doc_big" + pad(i, 6) });
  }
  // Revisions grouped into transmittals of PER_TR items: TR-IN from the vendor, TR-OUT to A,
  // TR-IN from A with the sheets; the latest revisions (E) also go to B.
  const counters = { in: 0, out: 0, crs: 0 };
  const num = (k) => (k === "in" ? "TR-IN-" : "TR-OUT-") + pad(++counters[k], 4);
  REVS.forEach((rev, ri) => {
    for (let v = 1; v <= 5; v++) {
      const mine = docs.filter((d, i) => i % 5 === v - 1);
      for (let start = 0; start < mine.length; start += PER_TR) {
        const chunk = mine.slice(start, start + PER_TR);
        const day = pad(ri * 2 + 1, 2), items = [];
        const trIn = { number: num("in"), direction: "in", date: "2026-02-" + day, fromId: "p_V" + v, toId: "p_CTRL", purpose: "",
          items, file: null, notes: "", id: "tr_bigin" + counters.in };
        chunk.forEach((d) => {
          const r = { docId: d.id, rev, purpose: "IFR", date: trIn.date, trInId: trIn.id, files: [], id: "rev_big" + rev + d.id.slice(7) };
          revs.push(r);
          items.push({ docId: d.id, revId: r.id });
        });
        trs.push(trIn);
        const to = rev === "E" ? ["p_A", "p_B"] : ["p_A"];
        to.forEach((p) => trs.push({ number: num("out"), direction: "out", date: "2026-02-" + pad(ri * 2 + 2, 2), fromId: "p_CTRL", toId: p,
          purpose: "", items: items.slice(), file: null, notes: "", id: "tr_bigout" + counters.out }));
        const back = { number: num("in"), direction: "in", date: "2026-02-" + pad(ri * 2 + 3, 2), fromId: "p_A", toId: "p_CTRL", purpose: "",
          items: items.slice(), file: null, notes: "", id: "tr_bigin" + counters.in };
        trs.push(back);
        items.forEach((it) => crs.push({ number: "CRS-" + pad(++counters.crs, 5), docId: it.docId, revId: it.revId, reviewer: "A",
          result: rev === "E" ? "CM" : "RJ", date: back.date, trId: back.id, file: null, forwardedTrId: null, note: "", id: "crs_big" + counters.crs }));
      }
    }
  });
  return { documents: docs, revisions: revs, transmittals: trs, commentSheets: crs, replySheets: [], additionRequests: [], today };
}

// Writes the data into pbData/data.db (the server must be stopped). Returns counts.
function build(pbData, today) {
  const data = buildDb(today);
  const E = load(["core/ns.js", "core/model.js", "core/numbering.js", "core/status.js"]);
  const sql = new DatabaseSync(path.join(pbData, "data.db"));
  try {
    const settings = JSON.parse(sql.prepare("SELECT data FROM edms_meta WHERE key = 'settings'").get().data);
    const db = Object.assign({ schemaVersion: 2, settings }, data);
    E.model.migrate(db);
    const states = E.status.all(db, today);
    sql.exec("BEGIN");
    const insDoc = sql.prepare("INSERT INTO documents (id, key, data, lastState) VALUES (?, ?, ?, ?)");
    db.documents.forEach((d, i) => insDoc.run(rowId("d", i), d.id, JSON.stringify(d), states[d.id].stateLabel));
    [["revisions", "r"], ["transmittals", "t"], ["commentSheets", "c"]].forEach(([c, k]) => {
      const ins = sql.prepare("INSERT INTO " + c + " (id, key, data) VALUES (?, ?, ?)");
      db[c].forEach((r, i) => ins.run(rowId(k, i), r.id, JSON.stringify(r)));
    });
    sql.exec("COMMIT");
    const labels = {};
    Object.keys(states).forEach((id) => { labels[states[id].stateLabel] = (labels[states[id].stateLabel] || 0) + 1; });
    return { documents: db.documents.length, revisions: db.revisions.length, transmittals: db.transmittals.length, commentSheets: db.commentSheets.length, labels };
  } finally {
    sql.close();
  }
}

module.exports = { build, buildDb };
