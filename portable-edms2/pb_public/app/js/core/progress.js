// Progress: each document's stage (from its status) earns settings.progress[stage] percent of its
// man-hours. Pure and derived, never stored. No DOM access.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var util = EDMS.util;

  function byDateThenRev(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : util.naturalCompare(a.rev, b.rev); }

  // docId -> revisions dated <= asOf, oldest first (the status engine's order).
  function revIndex(db, asOf, onlyDocId) {
    var ix = Object.create(null);
    db.revisions.forEach(function (r) {
      if (!r.date || r.date > asOf || (onlyDocId && r.docId !== onlyDocId)) return;
      (ix[r.docId] = ix[r.docId] || []).push(r);
    });
    Object.keys(ix).forEach(function (k) { ix[k].sort(byDateThenRev); });
    return ix;
  }

  // Stage of an issue purpose: a final status other than IFI, before closure, counts as IFA.
  function purposeStage(db, p) {
    return db.settings.lists.finalStatus.indexOf(p) >= 0 && p !== "IFI" ? "IFA" : p;
  }

  function stageWith(db, doc, st, revs) {
    if (doc.asBuiltDate && doc.asBuiltDate <= st.asOf) return "AB_FB";
    if (st.closed && doc.targetFinal) return doc.targetFinal;
    if (!st.latestRev) return "NOT_ISSUED";
    var p = st.latestPurpose;
    // Closed without a target final status: the closing issue's purpose earns its own stage.
    if (st.closed && p !== "IFI") return p;
    if (p === "IFI" && doc.targetFinal !== "IFI") {
      // An information issue does not move the document: use the latest earlier non-IFI revision.
      for (var i = revs.length - 1; i >= 0; i--) if (revs[i].purpose !== "IFI") return purposeStage(db, revs[i].purpose);
      return "NOT_ISSUED";
    }
    return purposeStage(db, p);
  }

  // stage(db, doc, st) -> stage code; st is EDMS.status.of(db, doc.id, asOf).
  function stage(db, doc, st) {
    return stageWith(db, doc, st, revIndex(db, st.asOf, doc.id)[doc.id] || []);
  }

  // stagesAll(db, asOf, statuses?) -> {docId: stage}; one pass for every document.
  // statuses: EDMS.status.all(db, asOf) when the caller already has it.
  function stagesAll(db, asOf, statuses) {
    asOf = asOf || util.today();
    statuses = statuses || EDMS.status.all(db, asOf);
    var ix = revIndex(db, asOf, null), out = {};
    db.documents.forEach(function (d) { out[d.id] = stageWith(db, d, statuses[d.id], ix[d.id] || []); });
    return out;
  }

  function percent(db, code) {
    var v = (db.settings.progress || {})[code];
    return typeof v === "number" ? v : 0;
  }

  function round1(x) { return Math.round(x * 10) / 10; }

  // summarize(db, asOf, docIds?, statuses?) -> {manHours, earned, pct, missingManHours, byStage}
  // statuses: EDMS.status.all(db, asOf) when the caller already has it (one pass for many groups).
  function summarize(db, asOf, docIds, statuses) {
    asOf = asOf || util.today();
    var only = null;
    if (docIds) { only = Object.create(null); docIds.forEach(function (id) { only[id] = true; }); }
    var stages = stagesAll(db, asOf, statuses);
    var out = { manHours: 0, earned: 0, pct: 0, missingManHours: 0, byStage: {} };
    db.documents.forEach(function (d) {
      if (only && !only[d.id]) return;
      var code = stages[d.id];
      out.byStage[code] = (out.byStage[code] || 0) + 1;
      if (typeof d.manHours !== "number" || !(d.manHours > 0)) { out.missingManHours++; return; }
      out.manHours += d.manHours;
      out.earned += d.manHours * percent(db, code) / 100;
    });
    out.pct = out.manHours > 0 ? round1(out.earned / out.manHours * 100) : 0;
    return out;
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  // monthly(db, 'YYYY-MM', 'YYYY-MM', docIds?) -> [{month, asOf (last day), pct}]
  function monthly(db, fromMonth, toMonth, docIds) {
    var y = parseInt(String(fromMonth).slice(0, 4), 10), m = parseInt(String(fromMonth).slice(5, 7), 10);
    var out = [];
    while (y + "-" + pad2(m) <= toMonth && out.length < 1200) {
      var month = y + "-" + pad2(m);
      var asOf = month + "-" + pad2(new Date(Date.UTC(y, m, 0)).getUTCDate());
      out.push({ month: month, asOf: asOf, pct: summarize(db, asOf, docIds).pct });
      if (++m > 12) { m = 1; y++; }
    }
    return out;
  }

  EDMS.progress = { stage: stage, stagesAll: stagesAll, percent: percent, summarize: summarize, monthly: monthly };
})(typeof window !== "undefined" ? window : globalThis);
