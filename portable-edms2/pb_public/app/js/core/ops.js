// Op registry: every v2 write is a named op with its role check, forced fields and state checks.
// Runs the same in the browser (applied locally first) and in the server hooks. Synchronous; no DOM.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  var STATUS = { FORBIDDEN: 403, NOT_FOUND: 404, BAD_STATE: 409, CONFLICT: 409, MDL_DONE: 409 };
  var OPS = Object.create(null);

  function err(code, msg) { var e = new Error(msg); e.code = code; e.status = STATUS[code] || 400; return e; }
  function isBlank(v) { return v == null || String(v).trim() === ""; }
  function str(v) { return v == null ? "" : String(v); }

  // def(name, roles, upload, run(db, user, args, ctx))
  function def(name, roles, upload, run) { OPS[name] = { roles: roles, upload: !!upload, run: run }; }

  function names() { return Object.keys(OPS); }
  function allowed(user, name) {
    var op = OPS[name];
    return !!(op && user && op.roles.indexOf(user.role) >= 0);
  }
  function needsUpload(name) { return !!(OPS[name] && OPS[name].upload); }

  function run(db, user, name, args, ctx) {
    var op = OPS[name];
    if (!op) throw err("NOT_FOUND", "There is no operation '" + name + "'");
    if (!allowed(user, name)) throw err("FORBIDDEN", "You are not allowed to do this");
    var c = { today: (ctx && ctx.today) || EDMS.util.today() };
    try {
      return EDMS.model.batch(db, function () { return op.run(db, user, args || {}, c); });
    } catch (e) {
      if (e && e.code && e.status == null) e.status = STATUS[e.code] || 400;
      throw e;
    }
  }

  // ---- helpers ---------------------------------------------------------------
  // A stored file {path, name, size}; the route replaces {upload} parts before run.
  function storedFile(f, what) {
    var ok = f && typeof f === "object" && !Array.isArray(f) && typeof f.path === "string" && f.path.trim() !== "" &&
      typeof f.name === "string" && f.name.trim() !== "" && (f.size == null || (typeof f.size === "number" && f.size >= 0));
    if (!ok) throw err("BAD_FILE", what + ": the file was not stored");
    return { path: f.path, name: f.name, size: f.size == null ? null : f.size };
  }
  function optFile(f, what) { return f == null ? null : storedFile(f, what); }
  function needItems(items) {
    if (!Array.isArray(items) || !items.length) throw err("REQUIRED", "At least one document is required");
  }
  function needDoc(db, docId) {
    var doc = isBlank(docId) ? null : EDMS.model.get(db, "documents", docId);
    if (!doc) throw err("NOT_FOUND", "Document not found");
    return doc;
  }
  function noRepeats(items) {
    var seen = Object.create(null);
    items.forEach(function (it) {
      if (seen[it.docId]) throw err("BAD_VALUE", "A document is listed twice");
      seen[it.docId] = true;
    });
  }
  function needParty(user) {
    if (isBlank(user.partyId)) throw err("FORBIDDEN", "Your account is not linked to a company");
    return user.partyId;
  }

  // ---- originators: vendors and the review agent ------------------------------
  // The ball must be with the originator (not issued, revise) or the document closed (re-issue);
  // a re-issue waiting for the controller or the reviewers counts as with them.
  function checkSubmittable(db, doc, today) {
    var st = EDMS.status.of(db, doc.id, today);
    var pending = Object.keys(st.reviewers).some(function (k) { return st.reviewers[k].pending; });
    var where = null;
    if (st.state === "UNDER_REVIEW" || (st.closed && st.reissuedRev && pending)) where = "is under review";
    else if (st.state === "WITH_CTRL" || (st.closed && st.reissuedRev && !answered(db, st))) where = "is with the controller";
    if (where) throw err("BAD_STATE", doc.docNo + " " + where);
  }
  // Has any reviewer answered the latest revision?
  function answered(db, st) {
    return db.commentSheets.some(function (c) { return c.revId === st.latestRev.id; });
  }

  def("submit", ["vendor", "agent"], true, function (db, user, a, ctx) {
    var party = needParty(user);
    needItems(a.items);
    var items = a.items.map(function (it, i) {
      it = it || {};
      var doc = needDoc(db, it.docId);
      if (doc.originatorId !== party) throw err("FORBIDDEN", "You can only submit your own documents");
      if (!Array.isArray(it.files) || !it.files.length) throw err("REQUIRED", doc.docNo + ": at least one file is required");
      var files = it.files.map(function (f) { return storedFile(f, doc.docNo); });
      var reply = null;
      if (it.reply) {
        var ids = Array.isArray(it.reply.answersCrsIds) ? it.reply.answersCrsIds.slice() : [];
        ids.forEach(function (id) {
          var c = EDMS.model.get(db, "commentSheets", id);
          if (!c || c.docId !== doc.id || !c.forwardedTrId) throw err("BAD_REF", doc.docNo + ": the reply answers a comment sheet you have not received");
        });
        var rf = optFile(it.reply.file, doc.docNo + " reply sheet");
        reply = { answersCrsIds: ids, file: rf ? rf.path : null };
      }
      return { doc: doc, docId: doc.id, rev: str(it.rev).trim(), purpose: str(it.purpose).trim(), files: files, reply: reply, i: i };
    });
    noRepeats(items);
    items.forEach(function (it) { checkSubmittable(db, it.doc, ctx.today); });
    var cover = optFile(a.file, "Cover file");
    var res = EDMS.actions.receiveFromOriginator(db, {
      date: ctx.today, fromId: party, file: cover ? cover.path : null, notes: str(a.notes),
      items: items.map(function (it) { return { docId: it.docId, rev: it.rev, purpose: it.purpose, file: null, reply: it.reply || undefined }; })
    });
    res.revisions = res.revisions.map(function (r, i) { return EDMS.model.update(db, "revisions", r.id, { files: items[i].files }); });
    return res;
  });

  def("requestAddition", ["vendor", "agent"], false, function (db, user, a, ctx) {
    var party = needParty(user);
    var f = a.fields && typeof a.fields === "object" ? a.fields : {};
    var fields = {
      docNo: str(f.docNo).trim(), title: str(f.title).trim(), docClass: f.docClass == null ? null : f.docClass,
      targetFinal: f.targetFinal == null ? null : f.targetFinal, manHours: f.manHours == null || f.manHours === "" ? null : f.manHours,
      custom: f.custom && typeof f.custom === "object" && !Array.isArray(f.custom) ? f.custom : {}
    };
    if (!fields.docNo) throw err("REQUIRED", "Document number is required");
    if (!fields.title) throw err("REQUIRED", "Title is required");
    if (fields.manHours !== null && !(typeof fields.manHours === "number" && isFinite(fields.manHours) && fields.manHours >= 0)) {
      throw err("BAD_VALUE", "Man-hours must be a number of 0 or more");
    }
    if (EDMS.model.findDocByNo(db, fields.docNo)) throw err("DUPLICATE", "Document " + fields.docNo + " is already in the register");
    return EDMS.model.add(db, "additionRequests", {
      number: EDMS.numbering.nextNumber(db, "ar"), date: ctx.today, partyId: party, requestedBy: str(user.username),
      fields: fields, reason: str(a.reason).trim(), state: "pending", decision: null
    });
  });

  // ---- reviewers: the agent as A, the client as B ------------------------------
  // The revision must have been sent to this reviewer and not answered by it yet.
  function awaiting(db, key, doc, revId, today) {
    var rev = isBlank(revId) ? null : EDMS.model.get(db, "revisions", revId);
    if (!rev || rev.docId !== doc.id) return false;
    var st = EDMS.status.of(db, doc.id, today);
    // pending describes the latest revision: an older one is no longer under review.
    if (!st.latestRev || st.latestRev.id !== revId) return false;
    if (!st.reviewers[key] || !st.reviewers[key].pending) return false;
    var party = db.settings.reviewers[key].partyId;
    var sent = db.transmittals.some(function (t) {
      return t.direction === "out" && t.toId === party && (t.items || []).some(function (x) { return x.revId === revId; });
    });
    var done = db.commentSheets.some(function (c) { return c.revId === revId && c.reviewer === key; });
    return sent && !done;
  }

  def("returnComments", ["agent", "client"], true, function (db, user, a, ctx) {
    var key = EDMS.roles.reviewerKey(db, user);
    if (!key) throw err("FORBIDDEN", "Your account is not linked to a reviewer");
    needItems(a.items);
    var items = a.items.map(function (it) {
      it = it || {};
      var doc = needDoc(db, it.docId);
      var result = str(it.result).trim();
      var rr = db.settings.lists.reviewResult.filter(function (r) { return r.code === result; })[0];
      if (!rr) throw err("BAD_RESULT", doc.docNo + ": result '" + result + "' is not in the review result list");
      if (!awaiting(db, key, doc, it.revId, ctx.today)) throw err("BAD_STATE", doc.docNo + " is not waiting for your review");
      var file = optFile(it.file, doc.docNo + " comment sheet");
      // Only a plain approval may come without a comment sheet.
      if (!file && !rr.approves) throw err("REQUIRED", doc.docNo + ": a comment sheet file is required unless the result approves");
      return { docId: doc.id, revId: it.revId, result: result, file: file ? file.path : null, note: str(it.note) };
    });
    noRepeats(items);
    var cover = optFile(a.file, "Cover file");
    var res = EDMS.actions.receiveFromReviewer(db, {
      reviewer: key, date: ctx.today, file: cover ? cover.path : null, notes: str(a.notes),
      items: items.map(function (it) { return { docId: it.docId, revId: it.revId, result: it.result, file: it.file }; })
    });
    res.commentSheets = res.commentSheets.map(function (c, i) { return EDMS.model.update(db, "commentSheets", c.id, { note: items[i].note }); });
    return res;
  });

  EDMS.ops = { names: names, allowed: allowed, needsUpload: needsUpload, run: run };
})(typeof window !== "undefined" ? window : globalThis);
