// Op registry: every v2 write is a named op with its role check, forced fields and state checks.
// Runs the same in the browser (applied locally first) and in the server hooks. Synchronous; no DOM.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  var STATUS = { FORBIDDEN: 403, NOT_FOUND: 404, BAD_STATE: 409, CONFLICT: 409, MDL_DONE: 409, NOT_EMPTY: 409 };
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
    var where = place(db, EDMS.status.of(db, doc.id, today));
    if (where === "review") throw err("BAD_STATE", doc.docNo + " is under review");
    if (where === "ctrl") throw err("BAD_STATE", doc.docNo + " is with the controller");
  }
  // Where the latest revision waits: "review" (with a reviewer), "ctrl" (with the controller,
  // including a re-issue of a closed document nobody has answered yet) or null.
  function place(db, st) {
    var pending = Object.keys(st.reviewers).some(function (k) { return st.reviewers[k].pending; });
    if (st.state === "UNDER_REVIEW" || (st.closed && st.reissuedRev && pending)) return "review";
    if (st.state === "WITH_CTRL" || (st.closed && st.reissuedRev && !answered(db, st))) return "ctrl";
    return null;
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

  // ---- the document controller (DCC) and the sys admin ---------------------------
  var DCC = ["dcc"], ADMIN = ["sysadmin"], DCC_ADMIN = ["dcc", "sysadmin"];
  function obj(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  // The DCC may date its own records; a blank date is today.
  function dateOr(d, ctx) { return isBlank(d) ? ctx.today : d; }
  function sentTo(db, partyId, revId) {
    return db.transmittals.some(function (t) {
      return t.direction === "out" && t.toId === partyId && (t.items || []).some(function (x) { return x.revId === revId; });
    });
  }

  def("forwardToReviewers", DCC, false, function (db, user, a, ctx) {
    needItems(a.items);
    var keys = Array.isArray(a.reviewers) ? a.reviewers : [];
    if (!keys.length) throw err("REQUIRED", "Choose at least one reviewer");
    keys.forEach(function (k) { if (k !== "A" && k !== "B") throw err("BAD_REVIEWER", "Reviewer must be A or B"); });
    var items = a.items.map(function (it) {
      it = it || {};
      var doc = needDoc(db, it.docId);
      var st = EDMS.status.of(db, doc.id, ctx.today);
      if (!st.latestRev || st.latestRev.id !== it.revId) throw err("BAD_STATE", doc.docNo + ": only its latest revision can be forwarded");
      var where = place(db, st);
      if (where === "review") throw err("BAD_STATE", doc.docNo + " was already forwarded");
      if (where !== "ctrl") throw err("BAD_STATE", doc.docNo + " is not with the controller");
      keys.forEach(function (k) {
        var r = db.settings.reviewers[k];
        if (!isBlank(doc.originatorId) && r.partyId === doc.originatorId) throw err("BAD_STATE", r.name + " cannot review its own document (" + doc.docNo + ")");
        if (sentTo(db, r.partyId, it.revId)) throw err("BAD_STATE", doc.docNo + " was already forwarded to " + r.name);
      });
      return { docId: doc.id, revId: it.revId };
    });
    noRepeats(items);
    return EDMS.actions.sendToReviewers(db, {
      reviewers: keys, date: dateOr(a.date, ctx), purpose: str(a.purpose), notes: str(a.notes), items: items
    });
  });

  // One TR-OUT per originator; two sheets on one revision make one item.
  def("forwardComments", DCC, false, function (db, user, a, ctx) {
    var ids = Array.isArray(a.crsIds) ? a.crsIds : [];
    if (!ids.length) throw err("REQUIRED", "Choose at least one comment sheet");
    var seen = Object.create(null), groups = [], byParty = Object.create(null);
    ids.forEach(function (id) {
      if (seen[id]) throw err("BAD_VALUE", "A comment sheet is listed twice");
      seen[id] = true;
      var c = isBlank(id) ? null : EDMS.model.get(db, "commentSheets", id);
      if (!c) throw err("NOT_FOUND", "Comment sheet not found");
      if (c.forwardedTrId) throw err("BAD_STATE", c.number + " was already forwarded");
      var doc = needDoc(db, c.docId);
      if (isBlank(doc.originatorId)) throw err("BAD_STATE", doc.docNo + " has no originator to forward to");
      var g = byParty[doc.originatorId];
      if (!g) { g = byParty[doc.originatorId] = { toId: doc.originatorId, items: [], keys: Object.create(null), crs: [] }; groups.push(g); }
      var k = c.docId + "|" + c.revId;
      if (!g.keys[k]) { g.keys[k] = true; g.items.push({ docId: c.docId, revId: c.revId }); }
      g.crs.push(c.id);
    });
    var date = dateOr(a.date, ctx);
    return groups.map(function (g) {
      var tr = EDMS.actions.forwardToOriginator(db, { date: date, toId: g.toId, notes: str(a.notes), items: g.items });
      g.crs.forEach(function (id) { EDMS.model.update(db, "commentSheets", id, { forwardedTrId: tr.id }); });
      return tr;
    });
  });

  // A document's originator is an originator party or the review agent's party.
  function originatorParty(db, id) {
    if (isBlank(id)) throw err("REQUIRED", "Originator is required");
    var p = EDMS.model.get(db, "parties", id);
    if (!p || !(p.kind === "originator" || id === db.settings.reviewers.A.partyId)) {
      throw err("BAD_REF", "The originator must be a vendor party or the review agent");
    }
    return id;
  }
  var DOC_FIELDS = ["docClass", "targetFinal", "manHours", "custom"];
  function addDoc(db, f, originatorId, ctx) {
    var docNo = str(f.docNo).trim();
    if (!docNo) throw err("REQUIRED", "Document number is required");
    if (EDMS.model.findDocByNo(db, docNo)) throw err("DUPLICATE", "Document " + docNo + " is already in the register");
    var rec = { docNo: docNo, title: str(f.title).trim(), originatorId: originatorParty(db, originatorId), createdAt: ctx.today };
    DOC_FIELDS.forEach(function (k) { if (f[k] !== undefined) rec[k] = f[k]; });
    return EDMS.model.add(db, "documents", rec);
  }

  def("addDocument", DCC, false, function (db, user, a, ctx) {
    return addDoc(db, a, a.originatorId, ctx);
  });

  // Approve: the document is created first, so a refusal leaves the request pending.
  def("decideAddition", DCC, false, function (db, user, a, ctx) {
    var ar = isBlank(a.id) ? null : EDMS.model.get(db, "additionRequests", a.id);
    if (!ar) throw err("NOT_FOUND", "Addition request not found");
    if (ar.state !== "pending") throw err("BAD_STATE", ar.number + " was already " + ar.state);
    var by = str(user.username);
    if (a.approve === true) {
      var given = obj(a.fields), f = {};
      ["docNo", "title"].concat(DOC_FIELDS).forEach(function (k) { f[k] = has(given, k) ? given[k] : obj(ar.fields)[k]; });
      var doc = addDoc(db, f, ar.partyId, ctx);
      var req = EDMS.model.update(db, "additionRequests", ar.id, { state: "approved", decision: { by: by, date: ctx.today, docId: doc.id } });
      return { request: req, document: doc };
    }
    if (a.approve !== false) throw err("BAD_VALUE", "Approve or reject the request");
    var reason = str(a.reason).trim();
    if (!reason) throw err("REQUIRED", "A reason is required to reject a request");
    return { request: EDMS.model.update(db, "additionRequests", ar.id, { state: "rejected", decision: { by: by, date: ctx.today, reason: reason } }), document: null };
  });

  var AS_BUILT = ["AFC", "AFD", "AFP"];
  def("markAsBuilt", DCC, false, function (db, user, a, ctx) {
    var doc = needDoc(db, a.docId);
    if (a.date === undefined) throw err("REQUIRED", "A date is required (or null to clear the mark)");
    if (isBlank(a.date)) return EDMS.model.update(db, "documents", doc.id, { asBuiltDate: null });
    if (!EDMS.util.isIsoDate(a.date)) throw err("BAD_DATE", "'" + a.date + "' is not a YYYY-MM-DD date");
    var st = EDMS.status.of(db, doc.id, ctx.today);
    if (!st.closed || AS_BUILT.indexOf(doc.targetFinal) < 0) {
      throw err("BAD_STATE", doc.docNo + ": only a closed AFC, AFD or AFP document can be marked as built");
    }
    return EDMS.model.update(db, "documents", doc.id, { asBuiltDate: a.date });
  });

  // Once, all or nothing: any row error refuses the whole file before anything is written.
  def("importMdl", DCC, false, function (db, user, a, ctx) {
    if (db.settings.mdlImportedAt) throw err("MDL_DONE", "The MDL was already imported on " + db.settings.mdlImportedAt);
    if (!Array.isArray(a.rows) || !a.rows.every(Array.isArray) || !a.mapping || typeof a.mapping !== "object") {
      throw err("BAD_VALUE", "The MDL must be a table with a column mapping");
    }
    var opts = { createParties: false };
    var pre = EDMS.importer.preview(db, a.rows, a.mapping, opts);
    if (pre.errors.length) {
      var e = err("IMPORT_ERRORS", pre.errors.slice(0, 5).map(function (x) { return "Row " + x.row + ": " + x.msg; }).join("; ") +
        (pre.errors.length > 5 ? " (and " + (pre.errors.length - 5) + " more)" : ""));
      e.errors = pre.errors;
      throw e;
    }
    if (!pre.creates && !pre.updates) throw err("REQUIRED", "The MDL has no documents");
    var sum = EDMS.importer.apply(db, a.rows, a.mapping, opts);
    db.settings.mdlImportedAt = ctx.today;
    return sum;
  });

  // MDR migration (spec 6): once, on a project with no history; all or nothing.
  function mdrChecks(db, a) {
    if (db.settings.mdrImportedAt) throw err("MDL_DONE", "The MDR was already migrated on " + db.settings.mdrImportedAt);
    if (db.revisions.length || db.transmittals.length) {
      throw err("NOT_EMPTY", "The project already has revisions or transmittals; the MDR can be migrated only into a project with no history");
    }
    if (!Array.isArray(a.rows) || a.rows.length < 2 || !a.rows.every(Array.isArray) || !a.profile || typeof a.profile !== "object" || Array.isArray(a.profile)) {
      throw err("BAD_VALUE", "The MDR must be a table with a header row and an import profile");
    }
  }
  function fatalErr(fatal) {
    var e = err("IMPORT_FATAL", fatal.join("; "));
    e.fatal = fatal;
    return e;
  }
  def("importMdr", DCC, false, function (db, user, a, ctx) {
    mdrChecks(db, a);
    try {
      return EDMS.mdrImport.apply(db, a.rows, a.profile, ctx);
    } catch (e) {
      if (e && e.code === "IMPORT_FATAL") throw fatalErr(e.fatal || [e.message]);
      throw e;
    }
  });

  // Corrections by the DCC (v1 rules). record.update refuses an edit made on a stale copy.
  var RECORD_COLLS = ["documents", "revisions", "transmittals", "commentSheets", "replySheets"];
  function needColl(c) {
    if (RECORD_COLLS.indexOf(c) < 0) throw err("BAD_VALUE", "Records of '" + c + "' cannot be edited here");
  }
  function same(x, y) { return JSON.stringify(x === undefined ? null : x) === JSON.stringify(y === undefined ? null : y); }

  def("record.update", DCC, false, function (db, user, a) {
    needColl(a.coll);
    var rec = isBlank(a.id) ? null : EDMS.model.get(db, a.coll, a.id);
    if (!rec) throw err("NOT_FOUND", "Record not found");
    if (!a.base || typeof a.base !== "object" || Array.isArray(a.base)) throw err("REQUIRED", "The record as you last saw it (base) is required");
    var patch = obj(a.patch);
    if (has(patch, "id")) throw err("BAD_VALUE", "A record's id cannot be changed");
    if (a.coll === "documents" && has(patch, "asBuiltDate")) throw err("BAD_VALUE", "As-built is set with Mark as built");
    Object.keys(a.base).forEach(function (k) {
      if (!same(rec[k], a.base[k])) throw err("CONFLICT", "Someone changed this record since you opened it; reload and try again");
    });
    return EDMS.model.update(db, a.coll, a.id, patch);
  });

  def("record.remove", DCC, false, function (db, user, a) {
    needColl(a.coll);
    EDMS.model.remove(db, a.coll, a.id);
    return { coll: a.coll, id: a.id };
  });

  // The v1 actions unchanged: the DCC records on behalf of others, with its own dates and numbers.
  ["receiveFromOriginator", "sendToReviewers", "receiveFromReviewer", "addRevisionOnly"].forEach(function (n) {
    def("v1." + n, DCC, false, function (db, user, a) { return EDMS.actions[n](db, a); });
  });

  // Forwarding a revision to its own originator also releases that revision's comment sheets not yet
  // forwarded, as forwardComments does: otherwise the vendor never sees them.
  def("v1.forwardToOriginator", DCC, false, function (db, user, a) {
    var tr = EDMS.actions.forwardToOriginator(db, a);
    (tr.items || []).forEach(function (it) {
      var doc = EDMS.model.get(db, "documents", it.docId);
      if (!doc || doc.originatorId !== tr.toId) return;
      db.commentSheets.filter(function (c) { return c.revId === it.revId && !c.forwardedTrId; }).forEach(function (c) {
        EDMS.model.update(db, "commentSheets", c.id, { forwardedTrId: tr.id });
      });
    });
    return tr;
  });

  // Whitelisted settings mutators: settings.<name> {args: [...]} -> model.<name>(db, ...args).
  // Parties and reviewer names are also the sys admin's (setup, spec section 7).
  var SETTINGS = {
    addListValue: DCC, removeListValue: DCC, updateReviewResult: DCC, setReviewerEnabled: DCC,
    addCustomField: DCC, updateCustomField: DCC, removeCustomField: DCC, setNumbering: DCC,
    renameReviewer: DCC_ADMIN, updateParty: DCC_ADMIN, addParty: DCC_ADMIN
  };
  Object.keys(SETTINGS).forEach(function (n) {
    def("settings." + n, SETTINGS[n], false, function (db, user, a) {
      if (!Array.isArray(a.args)) throw err("BAD_VALUE", "args must be a list");
      if (n === "addParty") {
        var p = obj(a.args[0]);
        return EDMS.model.add(db, "parties", { name: p.name, kind: p.kind, code: p.code });
      }
      return EDMS.model[n].apply(null, [db].concat(a.args));
    });
  });

  def("admin.setProjectName", ADMIN, false, function (db, user, a) {
    var name = str(a.name).trim();
    if (!name) throw err("REQUIRED", "Project name is required");
    if (name.length > 120) throw err("BAD_VALUE", "Project name must be at most 120 characters");
    db.settings.projectName = name;
    return name;
  });

  // Merges into the map: stages not given keep their percentage.
  def("admin.setProgress", ADMIN, false, function (db, user, a) {
    var map = obj(a.map), L = db.settings.lists;
    var codes = ["NOT_ISSUED", "AB_FB"].concat(L.issuePurpose, L.finalStatus);
    var keys = Object.keys(map);
    if (!keys.length) throw err("REQUIRED", "No percentages given");
    keys.forEach(function (k) {
      if (codes.indexOf(k) < 0) throw err("BAD_CODE", "'" + k + "' is not an issue purpose, a final status, NOT_ISSUED or AB_FB");
      var v = map[k];
      if (typeof v !== "number" || Math.floor(v) !== v || v < 0 || v > 100) throw err("BAD_VALUE", k + ": the percentage must be a whole number from 0 to 100");
    });
    keys.forEach(function (k) { db.settings.progress[k] = map[k]; });
    return db.settings.progress;
  });

  // precheck(name, db, user, args, ctx?): the refusals of an expensive op, without writing, so the
  // server takes no snapshot for a request that will be refused. undefined when it would run.
  function precheck(name, db, user, args, ctx) {
    if (name !== "importMdr") return undefined;
    if (!allowed(user, name)) throw err("FORBIDDEN", "You are not allowed to do this");
    var a = args || {};
    mdrChecks(db, a);
    var p = EDMS.mdrImport.plan(db, a.rows, a.profile, { today: (ctx && ctx.today) || EDMS.util.today() });
    if (p.fatal.length) throw fatalErr(p.fatal);
    return undefined;
  }

  EDMS.ops = { names: names, allowed: allowed, needsUpload: needsUpload, run: run, precheck: precheck };
})(typeof window !== "undefined" ? window : globalThis);
