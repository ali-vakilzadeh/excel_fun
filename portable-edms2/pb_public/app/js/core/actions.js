// Composite workflow operations used by the transmittal forms. No DOM access.
// Every action is atomic: it checks its input first, then writes inside model.batch, which
// removes anything already added if a later write fails. One 'db:changed' per action.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var model = EDMS.model, numbering = EDMS.numbering;

  function err(code, msg) { var e = new Error(msg); e.code = code; return e; }
  function isBlank(v) { return v == null || String(v).trim() === ""; }
  function opt(v) { return v === undefined ? null : v; }

  function needItems(items) {
    if (!Array.isArray(items) || !items.length) throw err("REQUIRED", "At least one document is required");
  }
  function needDate(date) {
    if (!EDMS.util.isIsoDate(date)) throw err("BAD_DATE", "Date '" + date + "' is not a valid YYYY-MM-DD date");
  }
  function reviewerOf(db, key) {
    var r = db.settings.reviewers[key];
    if (!r) throw err("BAD_REVIEWER", "Reviewer must be A or B");
    return r;
  }
  function checkResult(db, code) {
    if (!db.settings.lists.reviewResult.some(function (r) { return r.code === code; })) {
      throw err("BAD_RESULT", "Result '" + code + "' is not in the review result list");
    }
  }
  function trItems(items) {
    return items.map(function (it) { return { docId: it.docId, revId: it.revId }; });
  }

  // Incoming TR from an originator: new revisions, optional reply sheets.
  function receiveFromOriginator(db, a) {
    needDate(a.date);
    needItems(a.items);
    if (isBlank(a.fromId)) throw err("REQUIRED", "Originator (fromId) is required");
    a.items.forEach(function (it, i) {
      if (isBlank(it.docId) || isBlank(it.rev)) throw err("REQUIRED", "Item " + (i + 1) + ": document and revision are required");
      if (isBlank(it.purpose)) throw err("REQUIRED", "Item " + (i + 1) + ": issue purpose is required");
      ((it.reply && it.reply.answersCrsIds) || []).forEach(function (id) {
        var c = model.get(db, "commentSheets", id);
        if (!c || c.docId !== it.docId) throw err("BAD_REF", "Item " + (i + 1) + ": comment sheet '" + id + "' is not for this document");
      });
    });
    return model.batch(db, function () {
      // Revisions first (the TR's items must point at existing revisions), then the TR,
      // then link each revision back to the TR.
      var revisions = a.items.map(function (it) {
        return model.add(db, "revisions", {
          docId: it.docId, rev: it.rev, purpose: it.purpose, date: a.date, trInId: null, file: opt(it.file)
        });
      });
      var tr = model.add(db, "transmittals", {
        number: a.number || numbering.nextNumber(db, "trIn"), direction: "in", date: a.date,
        fromId: a.fromId, toId: model.controllerId(db), purpose: a.purpose || "",
        items: revisions.map(function (v) { return { docId: v.docId, revId: v.id }; }),
        file: opt(a.file), notes: a.notes || ""
      });
      revisions.forEach(function (v) { model.update(db, "revisions", v.id, { trInId: tr.id }); });
      var replySheets = [], reserved = [];
      a.items.forEach(function (it, i) {
        var rev = revisions[i];
        if (it.reply) {
          var num = it.reply.number || numbering.nextNumber(db, "rpl", reserved);
          reserved.push(num);
          replySheets.push(model.add(db, "replySheets", {
            number: num, docId: it.docId, revId: rev.id, answersCrsIds: it.reply.answersCrsIds || [],
            date: a.date, trId: tr.id, file: opt(it.reply.file)
          }));
        }
      });
      return { tr: tr, revisions: revisions, replySheets: replySheets };
    });
  }

  // One outgoing TR per reviewer. a.numbers {A?, B?} overrides the automatic numbers.
  function sendToReviewers(db, a) {
    needDate(a.date);
    needItems(a.items);
    var keys = (a.reviewers || []).filter(function (k, i, arr) { return arr.indexOf(k) === i; });
    if (!keys.length) throw err("REQUIRED", "Choose at least one reviewer");
    keys.forEach(function (k) {
      var r = reviewerOf(db, k);
      if (!r.enabled) throw err("REVIEWER_DISABLED", "Reviewer " + k + " (" + r.name + ") is switched off");
    });
    return model.batch(db, function () {
      var reserved = [], given = a.numbers || {};
      keys.forEach(function (k) { if (!isBlank(given[k])) reserved.push(String(given[k]).trim()); });
      return keys.map(function (k) {
        var num = isBlank(given[k]) ? numbering.nextNumber(db, "trOut", reserved) : String(given[k]).trim();
        reserved.push(num);
        return model.add(db, "transmittals", {
          number: num, direction: "out", date: a.date, fromId: model.controllerId(db),
          toId: db.settings.reviewers[k].partyId, purpose: a.purpose || "",
          items: trItems(a.items), file: opt(a.file), notes: a.notes || ""
        });
      });
    });
  }

  // Incoming TR from reviewer A or B carrying one comment sheet per document.
  function receiveFromReviewer(db, a) {
    needDate(a.date);
    needItems(a.items);
    var r = reviewerOf(db, a.reviewer);
    a.items.forEach(function (it) { checkResult(db, it.result); });
    return model.batch(db, function () {
      var tr = model.add(db, "transmittals", {
        number: a.number || numbering.nextNumber(db, "trIn"), direction: "in", date: a.date,
        fromId: r.partyId, toId: model.controllerId(db), purpose: "",
        items: trItems(a.items), file: opt(a.file), notes: a.notes || ""
      });
      var reserved = [];
      var sheets = a.items.map(function (it) {
        var num = it.crsNumber || numbering.nextNumber(db, "crs", reserved);
        reserved.push(num);
        return model.add(db, "commentSheets", {
          number: num, docId: it.docId, revId: it.revId, reviewer: a.reviewer, result: it.result,
          date: a.date, trId: tr.id, file: opt(it.file)
        });
      });
      return { tr: tr, commentSheets: sheets };
    });
  }

  // Outgoing TR returning comments to the originator.
  function forwardToOriginator(db, a) {
    needDate(a.date);
    needItems(a.items);
    if (isBlank(a.toId)) throw err("REQUIRED", "Originator (toId) is required");
    return model.batch(db, function () {
      return model.add(db, "transmittals", {
        number: a.number || numbering.nextNumber(db, "trOut"), direction: "out", date: a.date,
        fromId: model.controllerId(db), toId: a.toId, purpose: a.purpose || "",
        items: trItems(a.items), file: opt(a.file), notes: a.notes || ""
      });
    });
  }

  // A revision without a transmittal (corrections, back-filling history).
  function addRevisionOnly(db, a) {
    if (isBlank(a.purpose)) throw err("REQUIRED", "Issue purpose is required");
    return model.add(db, "revisions", {
      docId: a.docId, rev: a.rev, purpose: a.purpose, date: a.date, trInId: null, file: opt(a.file)
    });
  }

  EDMS.actions = {
    receiveFromOriginator: receiveFromOriginator,
    sendToReviewers: sendToReviewers,
    receiveFromReviewer: receiveFromReviewer,
    forwardToOriginator: forwardToOriginator,
    addRevisionOnly: addRevisionOnly
  };
})(typeof window !== "undefined" ? window : globalThis);
