// Data model: empty db, migration, validation, CRUD with invariants, settings mutators.
// No DOM access (loads in Node).
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var util = EDMS.util;

  var SCHEMA_VERSION = 2;
  var MAX_CUSTOM_FIELDS = 50;
  var FIELD_TYPES = ["text", "list", "number", "date"];
  var REVIEWERS = ["A", "B"];
  var AR_STATES = ["pending", "approved", "rejected"];
  var CODE_RE = /^[A-Za-z0-9-]{1,20}$/;   // party codes
  // Party codes become folder names under dcc-files/: never a Windows reserved device name.
  var RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
  var BS = String.fromCharCode(92);

  // Collection name -> id prefix. 'parties' lives in db.settings.parties.
  var PREFIX = {
    documents: "doc", revisions: "rev", transmittals: "tr",
    commentSheets: "crs", replySheets: "rpl", additionRequests: "ar", parties: "p"
  };
  var DATA_COLLECTIONS = ["documents", "revisions", "transmittals", "commentSheets", "replySheets", "additionRequests"];

  function err(code, msg) { var e = new Error(msg); e.code = code; return e; }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function isBlank(v) { return v == null || String(v).trim() === ""; }
  function norm(s) { return String(s == null ? "" : s).trim().toUpperCase(); }

  function defaultSettings(projectName) {
    return {
      projectName: projectName || "",
      reviewers: {
        A: { name: "Review agent", enabled: true, partyId: "p_A" },
        B: { name: "Client", enabled: true, partyId: "p_B" }
      },
      parties: [
        { id: "p_A", name: "Review agent", kind: "reviewer", code: "A" },
        { id: "p_B", name: "Client", kind: "reviewer", code: "B" },
        { id: "p_CTRL", name: "Document controller", kind: "controller", code: "CTRL" }
      ],
      lists: {
        finalStatus: ["IFI", "AFD", "AFP", "AFC"],
        issuePurpose: ["IFR", "IFA", "IFI", "AFD", "AFP", "AFC"],
        reviewResult: [
          { code: "AP", label: "Approved", approves: true },
          { code: "AN", label: "Approved with notes", approves: false },
          { code: "RJ", label: "Rejected", approves: false },
          { code: "CM", label: "Commented", approves: false }
        ]
      },
      numbering: { trIn: "TR-IN-{0000}", trOut: "TR-OUT-{0000}", crs: "CRS-{0000}", rpl: "RPL-{0000}", ar: "AR-{0000}" },
      customFields: [],
      progress: { NOT_ISSUED: 0, IFR: 30, IFA: 60, IFI: 100, AFD: 90, AFP: 90, AFC: 90, AB_FB: 100 },
      mdlImportedAt: null,
      mdrImportedAt: null,
      maxUploadMb: 200
    };
  }

  function createEmptyDb(projectName) {
    return {
      schemaVersion: SCHEMA_VERSION,
      settings: defaultSettings(projectName),
      documents: [], revisions: [], transmittals: [], commentSheets: [], replySheets: [], additionRequests: []
    };
  }

  // ---- v2 record helpers ----------------------------------------------------
  // A file reference {path, name, size}; name is the last path segment (either slash).
  function fileEntry(path) {
    var s = String(path).trim();
    var parts = s.split("/");
    return { path: s, name: parts[parts.length - 1].split(BS).pop(), size: null };
  }
  // v1 revisions had one 'file' (path or null); v2 has 'files'. Mutates r.
  function normFiles(r) {
    if ("file" in r) {
      if (!Array.isArray(r.files)) r.files = isBlank(r.file) ? [] : [fileEntry(r.file)];
      delete r.file;
    }
    if (r.files == null) r.files = [];
  }

  // Party codes: from the name (A-Z 0-9, upper case, max 20), else from the id; unique ignoring case.
  function baseCode(p) {
    var c = String(p.name == null ? "" : p.name).toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!c) c = String(p.id == null ? "" : p.id).toUpperCase().replace(/[^A-Z0-9]/g, "");
    return (c || "P").slice(0, 20);
  }
  function uniqueCode(base, taken) {
    if (!taken[norm(base)] && !RESERVED_RE.test(base)) return base;
    for (var n = 2; ; n++) {
      var suf = "-" + n, c = base.slice(0, 20 - suf.length) + suf;
      if (!taken[norm(c)]) return c;
    }
  }
  function takenCodes(parties) {
    var t = Object.create(null);
    parties.forEach(function (p) { if (!isBlank(p.code)) t[norm(p.code)] = true; });
    return t;
  }
  function fillPartyCodes(parties) {
    var taken = takenCodes(parties);
    parties.forEach(function (p) {
      if (typeof p.code === "string") p.code = p.code.trim();
      if (isBlank(p.code)) { p.code = uniqueCode(baseCode(p), taken); taken[norm(p.code)] = true; }
    });
  }

  // The documents a record concerns (used for the change journal).
  function docIdsOf(name, rec) {
    if (!rec) return [];
    var out = [];
    function push(id) { if (!isBlank(id) && out.indexOf(id) < 0) out.push(id); }
    if (name === "documents") push(rec.id);
    else if (name === "revisions" || name === "commentSheets" || name === "replySheets") push(rec.docId);
    else if (name === "transmittals") (rec.items || []).forEach(function (it) { if (it) push(it.docId); });
    else if (name === "additionRequests") { if (rec.decision) push(rec.decision.docId); }
    return out;
  }

  // Runtime field db.__journal (array, set by the server): add/update/remove push
  // {op, coll, id, docIds} there. Parties and settings are not journaled.
  function journal(db, op, name, id, docIds) {
    if (name === "parties" || !Array.isArray(db.__journal)) return;
    db.__journal.push({ op: op, coll: name, id: id, docIds: docIds });
  }

  // Fill missing keys with defaults and upgrade v1 to v2 (mutates and returns db). Idempotent.
  function migrate(db) {
    if (!db || typeof db !== "object") throw err("BAD_DB", "Database is not an object");
    var from = db.schemaVersion == null ? 1 : db.schemaVersion;
    if (from > SCHEMA_VERSION) {
      throw err("SCHEMA_TOO_NEW", "Database schemaVersion " + db.schemaVersion +
        " is newer than this app supports (" + SCHEMA_VERSION + "). Update the app.");
    }
    var d = defaultSettings("");
    var s = db.settings = db.settings || {};
    if (s.projectName == null) s.projectName = "";
    s.reviewers = s.reviewers || {};
    REVIEWERS.forEach(function (k) {
      var r = s.reviewers[k] = s.reviewers[k] || {};
      Object.keys(d.reviewers[k]).forEach(function (key) { if (r[key] == null) r[key] = d.reviewers[k][key]; });
    });
    if (!Array.isArray(s.parties)) s.parties = d.parties;
    s.lists = s.lists || {};
    Object.keys(d.lists).forEach(function (k) { if (!Array.isArray(s.lists[k])) s.lists[k] = d.lists[k]; });
    s.numbering = s.numbering || {};
    Object.keys(d.numbering).forEach(function (k) { if (!s.numbering[k]) s.numbering[k] = d.numbering[k]; });
    if (!Array.isArray(s.customFields)) s.customFields = [];
    // v1 -> v2: 'Commented' joins the review results once (a v2 db that removed it keeps it removed).
    if (from < 2 && !hasCode(s.lists.reviewResult, "CM")) s.lists.reviewResult.push(clone(d.lists.reviewResult[3]));
    delete s.views;   // v2 keeps saved views in the browser
    if (!s.progress || typeof s.progress !== "object") s.progress = d.progress;
    if (s.mdlImportedAt === undefined) s.mdlImportedAt = null;
    if (s.mdrImportedAt === undefined) s.mdrImportedAt = null;
    if (typeof s.maxUploadMb !== "number" || !(s.maxUploadMb > 0)) s.maxUploadMb = d.maxUploadMb;
    fillPartyCodes(s.parties);
    DATA_COLLECTIONS.forEach(function (c) { if (!Array.isArray(db[c])) db[c] = []; });
    db.documents.forEach(function (doc) {
      if (!doc.custom || typeof doc.custom !== "object") doc.custom = {};
      if (doc.manHours === undefined) doc.manHours = null;
      if (doc.asBuiltDate === undefined) doc.asBuiltDate = null;
    });
    db.revisions.forEach(normFiles);
    db.commentSheets.forEach(function (c) {
      if (c.forwardedTrId === undefined) c.forwardedTrId = null;
      if (c.note == null) c.note = "";
    });
    db.schemaVersion = SCHEMA_VERSION;
    return db;
  }

  function coll(db, name) {
    if (name === "parties") return db.settings.parties;
    if (DATA_COLLECTIONS.indexOf(name) < 0) throw err("BAD_COLLECTION", "Unknown collection '" + name + "'");
    return db[name];
  }

  // Inside model.batch, lookups use maps built lazily from the arrays and kept up to date by
  // add/update (all writes in a batch go through the model). Outside a batch they scan.
  var batchIdx = null;

  function idIndex(db, name) {
    var key = "id:" + name;
    if (!batchIdx[key]) {
      var m = new Map();
      coll(db, name).forEach(function (r) { m.set(r.id, r); });
      batchIdx[key] = m;
    }
    return batchIdx[key];
  }
  function docNoIndex(db) {
    if (!batchIdx.docNo) {
      var m = new Map();
      db.documents.forEach(function (d) { var k = norm(d.docNo); if (!m.has(k)) m.set(k, d); });
      batchIdx.docNo = m;
    }
    return batchIdx.docNo;
  }

  function get(db, name, id) {
    if (batchIdx && batchIdx.db === db) return idIndex(db, name).get(id);
    var list = coll(db, name);
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return undefined;
  }

  function findDocByNo(db, docNo) {
    var n = norm(docNo);
    if (batchIdx && batchIdx.db === db) return docNoIndex(db).get(n);
    for (var i = 0; i < db.documents.length; i++) if (norm(db.documents[i].docNo) === n) return db.documents[i];
    return undefined;
  }

  // Records by a uniqueness key (a revision's docId|rev, a numbered record's number): key ->
  // records that had it when indexed. Callers re-check the record's current value, so a record
  // whose key changed later is only a stale entry (update adds it under its new key).
  function revKey(r) { return r.docId + "|" + norm(r.rev); }
  function multiIndex(db, key, name, keyFn) {
    if (!batchIdx[key]) {
      var m = new Map();
      coll(db, name).forEach(function (r) { multiAdd(m, keyFn(r), r); });
      batchIdx[key] = m;
    }
    return batchIdx[key];
  }
  function multiAdd(m, k, r) { var l = m.get(k); if (l) { if (l.indexOf(r) < 0) l.push(r); } else m.set(k, [r]); }
  function indexKeys(db, name, r) {
    if (batchIdx["id:" + name]) batchIdx["id:" + name].set(r.id, r);
    if (name === "documents" && batchIdx.docNo) batchIdx.docNo.set(norm(r.docNo), r);
    if (name === "revisions" && batchIdx.rev) multiAdd(batchIdx.rev, revKey(r), r);
    if (batchIdx["num:" + name] && !isBlank(r.number)) multiAdd(batchIdx["num:" + name], norm(r.number), r);
  }
  function indexAdded(db, name, r) {
    if (!batchIdx || batchIdx.db !== db) return;
    indexKeys(db, name, r);
  }
  function indexUpdated(db, name, r) {
    if (!batchIdx || batchIdx.db !== db) return;
    if (name === "revisions" && batchIdx.rev) multiAdd(batchIdx.rev, revKey(r), r);
    if (batchIdx["num:" + name] && !isBlank(r.number)) multiAdd(batchIdx["num:" + name], norm(r.number), r);
  }
  function indexDocNoChanged(db, rec, oldDocNo) {
    if (!batchIdx || batchIdx.db !== db || !batchIdx.docNo) return;
    var m = batchIdx.docNo, oldK = norm(oldDocNo);
    if (m.get(oldK) === rec) m.delete(oldK);
    m.set(norm(rec.docNo), rec);
  }

  function hasCode(list, code) {
    for (var i = 0; i < list.length; i++) if ((list[i] && list[i].code) === code) return true;
    return false;
  }

  // ---- record checks ---------------------------------------------------
  // Live lookups scan the arrays (used by add/update). validateDb passes indexed lookups.
  function liveLookup(db) {
    return {
      has: function (name, id) { return !!get(db, name, id); },
      rev: function (id) { return get(db, "revisions", id); },
      docNoTaken: function (docNo, selfId) {
        var d = findDocByNo(db, docNo); return !!d && d.id !== selfId;
      },
      revTaken: function (docId, rev, selfId) {
        var n = norm(rev);
        var list = batchIdx && batchIdx.db === db ? multiIndex(db, "rev", "revisions", revKey).get(docId + "|" + n) || [] : db.revisions;
        return list.some(function (r) { return r.docId === docId && norm(r.rev) === n && r.id !== selfId; });
      },
      numberTaken: function (name, number, selfId) {
        var n = norm(number);
        var list = batchIdx && batchIdx.db === db ?
          multiIndex(db, "num:" + name, name, function (r) { return norm(r.number); }).get(n) || [] : coll(db, name);
        return list.some(function (r) { return norm(r.number) === n && r.id !== selfId; });
      },
      codeTaken: function (code, selfId) {
        var n = norm(code);
        return db.settings.parties.some(function (p) { return norm(p.code) === n && p.id !== selfId; });
      }
    };
  }

  function badFiles(files) {
    if (!Array.isArray(files)) return true;
    return files.some(function (f) {
      return !f || typeof f !== "object" || typeof f.path !== "string" || isBlank(f.path) ||
        typeof f.name !== "string" || isBlank(f.name) ||
        (f.size != null && !(typeof f.size === "number" && f.size >= 0));
    });
  }

  // Returns [{code, msg}] for one record of a collection.
  function problems(db, name, r, L) {
    var out = [];
    function p(code, msg) { out.push({ code: code, msg: name + " " + (r.id || "(new)") + ": " + msg }); }
    function req(field) { if (isBlank(r[field])) { p("REQUIRED", field + " is required"); return false; } return true; }
    function date(field) {
      if (req(field) && !util.isIsoDate(r[field])) p("BAD_DATE", field + " '" + r[field] + "' is not a valid YYYY-MM-DD date");
    }
    function ref(field, target) {
      if (!isBlank(r[field]) && !L.has(target, r[field])) p("BAD_REF", field + " '" + r[field] + "' does not exist");
    }
    function revOfDoc(docId, revId, label) {
      var rev = L.rev(revId);
      if (!rev) p("BAD_REF", label + "revId '" + revId + "' does not exist");
      else if (rev.docId !== docId) p("BAD_REF", label + "revision '" + revId + "' does not belong to document '" + docId + "'");
    }
    function number() {
      if (!isBlank(r.number) && L.numberTaken(name, r.number, r.id)) p("DUPLICATE", "number '" + r.number + "' already exists");
    }

    switch (name) {
      case "documents":
        if (req("docNo") && L.docNoTaken(r.docNo, r.id)) p("DUPLICATE", "docNo '" + r.docNo + "' already exists");
        ref("originatorId", "parties");
        if (!isBlank(r.docClass) && r.docClass !== "VD" && r.docClass !== "DD") p("BAD_VALUE", "docClass must be VD or DD");
        if (!isBlank(r.createdAt) && !util.isIsoDate(r.createdAt)) p("BAD_DATE", "createdAt '" + r.createdAt + "' is not a valid date");
        if (r.manHours != null && !(typeof r.manHours === "number" && isFinite(r.manHours) && r.manHours >= 0)) p("BAD_VALUE", "manHours must be empty or a number of 0 or more");
        if (r.asBuiltDate != null && !util.isIsoDate(r.asBuiltDate)) p("BAD_DATE", "asBuiltDate '" + r.asBuiltDate + "' is not a valid date");
        break;
      case "revisions":
        if (req("docId")) ref("docId", "documents");
        if (req("rev") && !isBlank(r.docId) && L.revTaken(r.docId, r.rev, r.id)) p("DUPLICATE", "rev '" + r.rev + "' already exists for this document");
        date("date");
        if (!isBlank(r.purpose) && db.settings.lists.issuePurpose.indexOf(r.purpose) < 0) p("BAD_PURPOSE", "purpose '" + r.purpose + "' is not in the issue purpose list");
        ref("trInId", "transmittals");
        if (badFiles(r.files)) p("BAD_VALUE", "files must be a list of {path, name, size}");
        break;
      case "transmittals":
        req("number"); number();
        if (r.direction !== "in" && r.direction !== "out") p("REQUIRED", "direction must be 'in' or 'out'");
        date("date");
        if (isBlank(r.toId) && isBlank(r.fromId)) p("REQUIRED", "toId or fromId is required");
        ref("toId", "parties"); ref("fromId", "parties");
        if (!Array.isArray(r.items) || !r.items.length) p("REQUIRED", "items must list at least one document");
        else r.items.forEach(function (it, i) {
          if (!it || isBlank(it.docId) || isBlank(it.revId)) p("REQUIRED", "item " + (i + 1) + " needs docId and revId");
          else revOfDoc(it.docId, it.revId, "item " + (i + 1) + " ");
        });
        break;
      case "commentSheets":
        number();
        if (req("docId") && req("revId")) revOfDoc(r.docId, r.revId, "");
        if (REVIEWERS.indexOf(r.reviewer) < 0) p("BAD_REVIEWER", "reviewer must be A or B");
        if (req("result") && !hasCode(db.settings.lists.reviewResult, r.result)) p("BAD_RESULT", "result '" + r.result + "' is not in the review result list");
        date("date");
        ref("trId", "transmittals");
        ref("forwardedTrId", "transmittals");
        break;
      case "replySheets":
        number();
        if (req("docId") && req("revId")) revOfDoc(r.docId, r.revId, "");
        date("date");
        ref("trId", "transmittals");
        (r.answersCrsIds || []).forEach(function (id) {
          if (!L.has("commentSheets", id)) p("BAD_REF", "answersCrsIds '" + id + "' does not exist");
        });
        break;
      case "parties":
        req("name");
        if (req("code")) {
          if (!CODE_RE.test(r.code)) p("BAD_VALUE", "code '" + r.code + "' must be 1-20 letters, digits or '-'");
          else if (RESERVED_RE.test(r.code)) p("BAD_VALUE", "code '" + r.code + "' is a name Windows reserves; choose another");
          else if (L.codeTaken(r.code, r.id)) p("DUPLICATE", "code '" + r.code + "' already exists");
        }
        break;
      case "additionRequests":
        req("number"); number();
        date("date");
        if (req("partyId")) ref("partyId", "parties");
        if (AR_STATES.indexOf(r.state) < 0) p("BAD_VALUE", "state must be one of " + AR_STATES.join(", "));
        if (!r.fields || typeof r.fields !== "object") p("BAD_VALUE", "fields must be an object");
        if (r.decision != null && typeof r.decision !== "object") p("BAD_VALUE", "decision must be empty or an object");
        break;
    }
    return out;
  }

  function assertOk(db, name, rec) {
    var probs = problems(db, name, rec, liveLookup(db));
    if (probs.length) throw err(probs[0].code, probs[0].msg);
  }

  // ---- events and batches ------------------------------------------------
  var batchDepth = 0, batchDirty = false;
  function changed(info) {
    if (batchDepth > 0) { batchDirty = true; return; }
    if (EDMS.bus) EDMS.bus.emit("db:changed", info);
  }

  // Runs fn(); if it throws, records ADDED during fn are removed again (updates are not undone),
  // and the error is rethrown. Emits one 'db:changed' at the end if anything changed.
  function batch(db, fn) {
    var lists = DATA_COLLECTIONS.map(function (c) { return db[c]; })
      .concat([db.settings.parties, db.settings.customFields]);
    var lengths = lists.map(function (l) { return l.length; });
    var outer = batchDepth === 0;
    if (outer) { batchDirty = false; batchIdx = { db: db }; }
    batchDepth++;
    try {
      var result = fn();
      batchDepth--;
      if (outer) { batchIdx = null; if (batchDirty) changed({ op: "batch" }); }
      return result;
    } catch (e) {
      lists.forEach(function (l, i) { l.length = lengths[i]; });
      batchDepth--;
      if (outer) { batchDirty = false; batchIdx = null; }
      else if (batchIdx) batchIdx = { db: batchIdx.db };   // rolled back: rebuild maps lazily
      throw e;
    }
  }

  // ---- CRUD ------------------------------------------------------------------
  function withDefaults(name, rec) {
    var r = clone(rec);
    if (name === "documents") {
      if (typeof r.docNo === "string") r.docNo = r.docNo.trim();
      if (r.title == null) r.title = "";
      if (r.originatorId === undefined) r.originatorId = null;
      if (r.docClass === undefined) r.docClass = null;
      if (r.targetFinal === undefined) r.targetFinal = null;
      if (!r.custom || typeof r.custom !== "object") r.custom = {};
      if (!r.createdAt) r.createdAt = util.today();
      if (r.manHours === undefined) r.manHours = null;
      if (r.asBuiltDate === undefined) r.asBuiltDate = null;
    } else if (name === "revisions") {
      if (typeof r.rev === "string") r.rev = r.rev.trim();
      if (r.purpose == null) r.purpose = "";
      if (r.trInId === undefined) r.trInId = null;
      if (r.note == null) r.note = "";
    } else if (name === "transmittals") {
      if (r.fromId === undefined) r.fromId = null;
      if (r.toId === undefined) r.toId = null;
      if (r.purpose == null) r.purpose = "";
      if (r.file === undefined) r.file = null;
      if (r.notes == null) r.notes = "";
    } else if (name === "commentSheets") {
      if (r.number == null) r.number = "";
      if (r.trId === undefined) r.trId = null;
      if (r.file === undefined) r.file = null;
      if (r.forwardedTrId === undefined) r.forwardedTrId = null;
      if (r.note == null) r.note = "";
    } else if (name === "replySheets") {
      if (r.number == null) r.number = "";
      if (!Array.isArray(r.answersCrsIds)) r.answersCrsIds = [];
      if (r.trId === undefined) r.trId = null;
      if (r.file === undefined) r.file = null;
    } else if (name === "additionRequests") {
      if (r.number == null) r.number = "";
      if (r.requestedBy == null) r.requestedBy = "";
      if (!r.fields || typeof r.fields !== "object") r.fields = {};
      if (r.reason == null) r.reason = "";
      if (r.state == null) r.state = "pending";
      if (r.decision === undefined) r.decision = null;
    } else if (name === "parties") {
      if (!r.kind) r.kind = "other";
      if (typeof r.code === "string") r.code = r.code.trim();
    }
    normalize(name, r);
    return r;
  }

  // Normalisation shared by add and update.
  function normalize(name, r) {
    if (name === "revisions") normFiles(r);
    else if (name === "documents" && isBlank(r.asBuiltDate)) r.asBuiltDate = null;
  }

  function add(db, name, rec) {
    var list = coll(db, name);
    var r = withDefaults(name, rec || {});
    if (!r.id) r.id = util.uid(PREFIX[name]);
    else if (get(db, name, r.id)) throw err("DUPLICATE", name + ": id '" + r.id + "' already exists");
    if (name === "parties" && isBlank(r.code)) r.code = uniqueCode(baseCode(r), takenCodes(list));
    assertOk(db, name, r);
    list.push(r);
    indexAdded(db, name, r);
    journal(db, "add", name, r.id, docIdsOf(name, r));
    changed({ op: "add", coll: name, id: r.id });
    return r;
  }

  // Shallow merge; 'custom' is merged key by key, and a blank custom value deletes that key.
  function update(db, name, id, patch) {
    var rec = get(db, name, id);
    if (!rec) throw err("NOT_FOUND", name + ": '" + id + "' not found");
    var next = clone(rec);
    Object.keys(patch || {}).forEach(function (k) {
      if (k === "id") return;
      if (k === "custom" && name === "documents") {
        var c = next.custom || {};
        Object.keys(patch.custom || {}).forEach(function (cf) {
          if (isBlank(patch.custom[cf])) delete c[cf]; else c[cf] = patch.custom[cf];
        });
        next.custom = c;
      } else if (k === "file" && name === "revisions") {
        next.files = isBlank(patch.file) ? [] : [fileEntry(patch.file)];   // v1 callers
      } else {
        next[k] = clone(patch[k] === undefined ? null : patch[k]);
      }
    });
    if (name === "documents" && typeof next.docNo === "string") next.docNo = next.docNo.trim();
    normalize(name, next);
    assertOk(db, name, next);
    var docIds = docIdsOf(name, rec);
    var oldDocNo = rec.docNo;
    Object.keys(rec).forEach(function (k) { if (!(k in next)) delete rec[k]; });
    Object.keys(next).forEach(function (k) { rec[k] = next[k]; });
    if (name === "documents" && oldDocNo !== rec.docNo) indexDocNoChanged(db, rec, oldDocNo);
    indexUpdated(db, name, rec);
    docIdsOf(name, rec).forEach(function (x) { if (docIds.indexOf(x) < 0) docIds.push(x); });
    journal(db, "update", name, id, docIds);
    changed({ op: "update", coll: name, id: id });
    return rec;
  }

  function usedBy(db, name, id) {
    var s = db.settings;
    function any(list, pred) { return list.some(pred); }
    switch (name) {
      case "documents":
        return any(db.revisions, function (r) { return r.docId === id; }) ? "it has revisions" : null;
      case "revisions":
        if (any(db.transmittals, function (t) { return (t.items || []).some(function (it) { return it.revId === id; }); })) return "it is on a transmittal";
        if (any(db.commentSheets, function (c) { return c.revId === id; })) return "it has comment sheets";
        if (any(db.replySheets, function (c) { return c.revId === id; })) return "it has reply sheets";
        return null;
      case "transmittals":
        if (any(db.revisions, function (r) { return r.trInId === id; })) return "revisions were received on it";
        if (any(db.commentSheets.concat(db.replySheets), function (c) { return c.trId === id; })) return "sheets refer to it";
        if (any(db.commentSheets, function (c) { return c.forwardedTrId === id; })) return "comment sheets were forwarded on it";
        return null;
      case "commentSheets":
        return any(db.replySheets, function (r) { return (r.answersCrsIds || []).indexOf(id) >= 0; }) ? "a reply sheet answers it" : null;
      case "parties":
        if (REVIEWERS.some(function (k) { return s.reviewers[k].partyId === id; })) return "it is a reviewer";
        if (any(db.documents, function (d) { return d.originatorId === id; })) return "documents use it as originator";
        if (any(db.transmittals, function (t) { return t.fromId === id || t.toId === id; })) return "transmittals use it";
        if (any(db.additionRequests || [], function (a) { return a.partyId === id; })) return "addition requests use it";
        return null;
      default:
        return null;
    }
  }

  function remove(db, name, id) {
    var list = coll(db, name);
    var i = -1;
    for (var k = 0; k < list.length; k++) if (list[k].id === id) { i = k; break; }
    if (i < 0) throw err("NOT_FOUND", name + ": '" + id + "' not found");
    var why = usedBy(db, name, id);
    if (why) throw err("IN_USE", "Cannot delete " + name + " '" + id + "': " + why);
    var docIds = docIdsOf(name, list[i]);
    list.splice(i, 1);
    if (batchIdx && batchIdx.db === db) batchIdx = { db: db };
    journal(db, "remove", name, id, docIds);
    changed({ op: "remove", coll: name, id: id });
  }

  // ---- settings mutators ---------------------------------------------------
  function setReviewerEnabled(db, key, enabled) {
    if (REVIEWERS.indexOf(key) < 0) throw err("BAD_REVIEWER", "Reviewer must be A or B");
    var other = db.settings.reviewers[key === "A" ? "B" : "A"];
    if (!enabled && !other.enabled) throw err("LAST_REVIEWER", "At least one reviewer must stay enabled");
    db.settings.reviewers[key].enabled = !!enabled;
    changed({ op: "settings", key: "reviewers" });
  }

  function cfId(n) { return "cf" + (n < 10 ? "0" : "") + n; }

  function addCustomField(db, spec) {
    var fields = db.settings.customFields;
    spec = spec || {};
    var label = String(spec.label == null ? "" : spec.label).trim();
    if (!label) throw err("REQUIRED", "Custom field label is required");
    if (fields.some(function (f) { return norm(f.label) === norm(label); })) throw err("DUPLICATE", "Custom field '" + label + "' already exists");
    var type = spec.type || "text";
    if (FIELD_TYPES.indexOf(type) < 0) throw err("BAD_TYPE", "Field type must be one of " + FIELD_TYPES.join(", "));
    if (fields.length >= MAX_CUSTOM_FIELDS) throw err("FIELD_LIMIT", "At most " + MAX_CUSTOM_FIELDS + " custom fields");
    var used = {};
    fields.forEach(function (f) { used[f.id] = true; });
    var n = 1;
    while (used[cfId(n)]) n++;
    var field = { id: cfId(n), label: label, type: type, options: (spec.options || []).map(String) };
    fields.push(field);
    changed({ op: "settings", key: "customFields" });
    return field;
  }

  function removeCustomField(db, id) {
    var fields = db.settings.customFields;
    var i = fields.findIndex(function (f) { return f.id === id; });
    if (i < 0) throw err("NOT_FOUND", "Custom field '" + id + "' not found");
    fields.splice(i, 1);
    db.documents.forEach(function (d) {
      if (d.custom && Object.prototype.hasOwnProperty.call(d.custom, id)) {
        delete d.custom[id];
        journal(db, "update", "documents", d.id, [d.id]);
      }
    });
    changed({ op: "settings", key: "customFields" });
  }

  // ---- code lists, custom field edits, reviewer and party names (Settings tab) --------------
  var LISTS = ["finalStatus", "issuePurpose", "reviewResult"];
  var PARTY_KINDS = ["originator", "reviewer", "controller", "other"];
  var LIST_USE = {
    finalStatus: { coll: "documents", field: "targetFinal", one: "document", many: "documents" },
    issuePurpose: { coll: "revisions", field: "purpose", one: "revision", many: "revisions" },
    reviewResult: { coll: "commentSheets", field: "result", one: "comment sheet", many: "comment sheets" }
  };
  function listOf(db, key) {
    if (LISTS.indexOf(key) < 0) throw err("BAD_LIST", "Unknown list '" + key + "'");
    return db.settings.lists[key];
  }
  function codeOf(v) { return v && typeof v === "object" ? v.code : v; }

  // Number of records whose field holds this code (documents, revisions or comment sheets).
  function listUsage(db, key, code) {
    listOf(db, key);
    var u = LIST_USE[key];
    return db[u.coll].filter(function (r) { return r[u.field] === code; }).length;
  }

  // value: a string, or {code, label, approves} for reviewResult.
  function addListValue(db, key, value) {
    var list = listOf(db, key);
    var isResult = key === "reviewResult";
    var code = String(codeOf(value) == null ? "" : codeOf(value)).trim();
    if (!code) throw err("REQUIRED", "A code is required");
    if (list.some(function (v) { return norm(codeOf(v)) === norm(code); })) throw err("DUPLICATE", "'" + code + "' is already in the list");
    var item = isResult ? { code: code, label: String(value.label == null ? "" : value.label).trim() || code, approves: value.approves === true } : code;
    list.push(item);
    changed({ op: "settings", key: "lists" });
    return item;
  }

  function approvingCount(db) {
    return db.settings.lists.reviewResult.filter(function (r) { return r.approves === true; }).length;
  }

  function removeListValue(db, key, code) {
    var list = listOf(db, key);
    var i = -1;
    for (var k = 0; k < list.length; k++) if (codeOf(list[k]) === code) { i = k; break; }
    if (i < 0) throw err("NOT_FOUND", "'" + code + "' is not in the list");
    var n = listUsage(db, key, code), u = LIST_USE[key];
    if (n) throw err("IN_USE", "'" + code + "' is used by " + n + " " + (n === 1 ? u.one : u.many) + ", so it cannot be removed");
    if (key === "reviewResult" && list[i].approves === true && approvingCount(db) === 1) {
      throw err("LAST_APPROVAL", "At least one review result must count as approval");
    }
    list.splice(i, 1);
    changed({ op: "settings", key: "lists" });
  }

  // The code itself is not renamed (records refer to it); label and approves are.
  function updateReviewResult(db, code, patch) {
    var r = db.settings.lists.reviewResult.filter(function (x) { return x.code === code; })[0];
    if (!r) throw err("NOT_FOUND", "Review result '" + code + "' not found");
    patch = patch || {};
    if (patch.approves === false && r.approves === true && approvingCount(db) === 1) {
      throw err("LAST_APPROVAL", "At least one review result must count as approval");
    }
    if (patch.label !== undefined) r.label = String(patch.label).trim() || r.code;
    if (patch.approves !== undefined) r.approves = patch.approves === true;
    changed({ op: "settings", key: "lists" });
    return r;
  }

  function updateCustomField(db, id, patch) {
    var fields = db.settings.customFields;
    var f = fields.filter(function (x) { return x.id === id; })[0];
    if (!f) throw err("NOT_FOUND", "Custom field '" + id + "' not found");
    patch = patch || {};
    var next = { label: f.label, type: f.type || "text", options: (f.options || []).slice() };
    if (patch.label !== undefined) {
      next.label = String(patch.label == null ? "" : patch.label).trim();
      if (!next.label) throw err("REQUIRED", "Custom field label is required");
      if (fields.some(function (x) { return x !== f && norm(x.label) === norm(next.label); })) throw err("DUPLICATE", "Custom field '" + next.label + "' already exists");
    }
    if (patch.type !== undefined) {
      if (FIELD_TYPES.indexOf(patch.type) < 0) throw err("BAD_TYPE", "Field type must be one of " + FIELD_TYPES.join(", "));
      next.type = patch.type;
    }
    if (patch.options !== undefined) {
      next.options = (patch.options || []).map(function (o) { return String(o).trim(); }).filter(function (o) { return o; });
    }
    f.label = next.label; f.type = next.type; f.options = next.options;
    changed({ op: "settings", key: "customFields" });
    return f;
  }

  // A reviewer's name is also its party's name (the timeline and the TR list use the party).
  function renameReviewer(db, key, name) {
    if (REVIEWERS.indexOf(key) < 0) throw err("BAD_REVIEWER", "Reviewer must be A or B");
    var n = String(name == null ? "" : name).trim();
    if (!n) throw err("REQUIRED", "Reviewer name is required");
    var r = db.settings.reviewers[key];
    r.name = n;
    var p = get(db, "parties", r.partyId);
    if (p) p.name = n;
    changed({ op: "settings", key: "reviewers" });
  }

  function updateParty(db, id, patch) {
    var p = get(db, "parties", id);
    if (!p) throw err("NOT_FOUND", "Party '" + id + "' not found");
    patch = patch || {};
    var name = patch.name !== undefined ? String(patch.name == null ? "" : patch.name).trim() : p.name;
    if (!name) throw err("REQUIRED", "Party name is required");
    var kind = patch.kind !== undefined ? patch.kind : p.kind;
    if (PARTY_KINDS.indexOf(kind) < 0) throw err("BAD_VALUE", "Kind must be one of " + PARTY_KINDS.join(", "));
    if (p.kind === "controller" && kind !== "controller" &&
      !db.settings.parties.some(function (x) { return x !== p && x.kind === "controller"; })) {
      throw err("LAST_CONTROLLER", "One party must stay the document controller");
    }
    if (patch.code !== undefined) {
      var code = String(patch.code == null ? "" : patch.code).trim();
      assertOk(db, "parties", { id: p.id, name: name, kind: kind, code: code });
      p.code = code;
    }
    p.name = name;
    p.kind = kind;
    REVIEWERS.forEach(function (k) { if (db.settings.reviewers[k].partyId === id) db.settings.reviewers[k].name = name; });
    changed({ op: "settings", key: "parties" });
    return p;
  }

  // setNumbering(db, 'trIn'|'trOut'|'crs'|'rpl'|'ar', pattern): one {0000} counter in the pattern.
  function setNumbering(db, key, pattern) {
    if (!Object.prototype.hasOwnProperty.call(db.settings.numbering, key)) throw err("BAD_KEY", "No numbering pattern for '" + key + "'");
    var s = String(pattern == null ? "" : pattern).trim();
    var counters = s.match(/[{]0+[}]/g) || [];
    if (counters.length !== 1) throw err("BAD_PATTERN", "Numbering pattern '" + s + "' needs exactly one {0000} counter");
    db.settings.numbering[key] = s;
    changed({ op: "settings", key: "numbering" });
    return s;
  }

  function partyName(db, id) {
    if (!id) return "";
    var p = get(db, "parties", id);
    return p ? p.name : String(id);
  }

  function controllerId(db) {
    var p = db.settings.parties.find(function (x) { return x.kind === "controller"; });
    return p ? p.id : null;
  }

  // ---- whole-db validation --------------------------------------------------
  function validateDb(db) {
    var errors = [];
    if (!db || typeof db !== "object" || !db.settings) return ["Database is missing or has no settings"];
    if (db.schemaVersion !== SCHEMA_VERSION) errors.push("schemaVersion must be " + SCHEMA_VERSION);
    var s = db.settings;
    if (!s.reviewers || !REVIEWERS.some(function (k) { return s.reviewers[k] && s.reviewers[k].enabled; })) {
      errors.push("At least one reviewer (A or B) must be enabled");
    }
    var fields = s.customFields || [];
    if (fields.length > MAX_CUSTOM_FIELDS) errors.push("More than " + MAX_CUSTOM_FIELDS + " custom fields");
    var seenCf = {};
    fields.forEach(function (f) {
      if (!/^cf(0[1-9]|[1-4]\d|50)$/.test(f.id)) errors.push("Custom field id '" + f.id + "' is not cf01..cf50");
      if (seenCf[f.id]) errors.push("Duplicate custom field id '" + f.id + "'");
      seenCf[f.id] = true;
    });

    var ids = {};
    var names = ["parties"].concat(DATA_COLLECTIONS);
    names.forEach(function (name) {
      var m = ids[name] = Object.create(null);
      (coll(db, name) || []).forEach(function (r) {
        if (m[r.id]) errors.push(name + ": duplicate id '" + r.id + "'");
        m[r.id] = r;
      });
    });
    var L = {
      has: function (name, id) { return !!ids[name][id]; },
      rev: function (id) { return ids.revisions[id]; },
      docNoTaken: function () { return false; },
      revTaken: function () { return false; },
      numberTaken: function () { return false; },
      codeTaken: function () { return false; }
    };
    names.forEach(function (name) {
      coll(db, name).forEach(function (r) {
        problems(db, name, r, L).forEach(function (p) { errors.push(p.msg); });
      });
    });

    function dups(list, keyFn, label) {
      var seen = Object.create(null);
      list.forEach(function (r) {
        var k = keyFn(r);
        if (k === null) return;
        if (seen[k]) errors.push("Duplicate " + label + " '" + k + "' (" + seen[k] + ", " + r.id + ")");
        else seen[k] = r.id;
      });
    }
    dups(db.documents, function (d) { return isBlank(d.docNo) ? null : norm(d.docNo); }, "docNo");
    dups(db.revisions, function (r) { return isBlank(r.rev) ? null : r.docId + " rev " + norm(r.rev); }, "revision");
    ["transmittals", "commentSheets", "replySheets", "additionRequests"].forEach(function (name) {
      dups(db[name], function (r) { return isBlank(r.number) ? null : norm(r.number); }, name + " number");
    });
    dups(s.parties || [], function (p) { return isBlank(p.code) ? null : norm(p.code); }, "party code");
    return errors;
  }

  EDMS.model = {
    SCHEMA_VERSION: SCHEMA_VERSION,
    MAX_CUSTOM_FIELDS: MAX_CUSTOM_FIELDS,
    FIELD_TYPES: FIELD_TYPES,
    DATA_COLLECTIONS: DATA_COLLECTIONS,
    AR_STATES: AR_STATES,
    docIdsOf: docIdsOf,
    createEmptyDb: createEmptyDb,
    migrate: migrate,
    validateDb: validateDb,
    normDocNo: norm,
    get: get,
    findDocByNo: findDocByNo,
    add: add,
    update: update,
    remove: remove,
    batch: batch,
    setReviewerEnabled: setReviewerEnabled,
    addCustomField: addCustomField,
    removeCustomField: removeCustomField,
    LISTS: LISTS,
    PARTY_KINDS: PARTY_KINDS,
    listUsage: listUsage,
    addListValue: addListValue,
    removeListValue: removeListValue,
    updateReviewResult: updateReviewResult,
    updateCustomField: updateCustomField,
    renameReviewer: renameReviewer,
    updateParty: updateParty,
    setNumbering: setNumbering,
    partyName: partyName,
    controllerId: controllerId
  };
})(typeof window !== "undefined" ? window : globalThis);
