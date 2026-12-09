// MDR migration: one row per submission (document, revision, incoming transmittal, reviewer A's
// return, the letter to reviewer B and B's reply) becomes documents, revisions, transmittals and
// comment sheets. suggest() builds a profile from the headers, plan() is the dry run (records,
// counts and a report of every adaptation), apply() writes inside model.batch. Pure; no DOM.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var model = EDMS.model, V = EDMS.mdrValues;

  var MIGRATION_NOTE = "Created by the MDR migration";
  var DOC_T = ["doc.docNo", "doc.title", "doc.originator", "doc.docClass", "doc.targetFinal", "doc.manHours"];
  var SUB_T = ["sub.trInNumber", "sub.trInDate", "sub.rev", "sub.revDate", "sub.purpose", "sub.note", "sub.fileStatus"];
  var A_T = ["a.sentDate", "a.result", "a.date", "a.note"];
  var B_T = ["b.letterNo", "b.letterDate", "b.result", "b.date", "b.note"];
  // Column targets; an existing custom field is 'doc.cf:<cfNN>'.
  var TARGETS = ["skip"].concat(DOC_T, ["doc.newField"], SUB_T, A_T, B_T, ["fwd.date"]);
  var MANY = { "sub.note": true, "a.note": true, "b.note": true, "doc.newField": true };
  var DATE_T = ["sub.trInDate", "sub.revDate", "a.sentDate", "a.date", "b.letterDate", "b.date", "fwd.date"];
  var FALLBACK = { "sub.trInDate": "skip", "sub.revDate": "receipt", "a.sentDate": "receipt", "a.date": "skip", "b.letterDate": "receipt", "b.date": "skip" };
  var VALUE_T = ["a.result", "b.result", "sub.purpose", "doc.targetFinal", "sub.fileStatus"];
  var MAX_VALUES = 100;
  var KIND_ORDER = { "in": 0, a: 1, b: 2, fwd: 3 };

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function key(s) { return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, ""); }
  function up(s) { return String(s == null ? "" : s).trim().toUpperCase(); }
  function findCi(list, v) {
    var k = up(v);
    for (var i = 0; i < list.length; i++) if (up(list[i]) === k) return list[i];
    return null;
  }
  function partyOf(db, id) { return db.settings.parties.filter(function (p) { return p.id === id; })[0] || null; }
  function ref(k) { return { $ref: k }; }
  function err(code, msg) { var e = new Error(msg); e.code = code; return e; }

  // ---- suggest --------------------------------------------------------------------------------
  var ALIASES = {
    "doc.docNo": ["docno", "documentno", "documentnumber", "docnumber"],
    "doc.title": ["title", "description", "documenttitle"],
    "doc.originator": ["originator", "vendor"],
    "doc.docClass": ["class", "docclass"],
    "doc.targetFinal": ["finalstatus", "target"],
    "doc.manHours": ["manhours", "mh"],
    "sub.trInNumber": ["transmittal", "transmittalno", "transmittalnumber", "trno", "incomingtransmittal"],
    "sub.trInDate": ["receiveddate", "receiptdate", "datereceived"],
    "sub.rev": ["rev", "revision", "revno"],
    "sub.revDate": ["revdate", "revisiondate"],
    "sub.purpose": ["purpose", "issuepurpose"],
    "sub.fileStatus": ["status", "filestatus"],
    "a.sentDate": ["senttoreviewer", "sentdate", "senttoa"],
    "a.result": ["reviewercode", "reviewcode", "reviewresult", "reviewerresult"],
    "a.date": ["reviewerdate", "reviewdate", "returndate"],
    "a.note": ["reviewer", "reviewers"],
    "b.letterDate": ["letterdate", "ltrdate"],
    "b.date": ["replydate"],
    "fwd.date": ["returnedtooriginator", "returnedtovendor", "forwarddate"]
  };
  var CLIENT_WORDS = ["client", "owner", "company"];

  function guessTarget(db, header, prev) {
    var k = key(header);
    if (!k) return "skip";
    var bp = partyOf(db, db.settings.reviewers.B.partyId);
    var words = CLIENT_WORDS.concat(bp ? [key(bp.name), key(bp.code)] : []).filter(Boolean);
    function clientLed(ends) {
      return words.some(function (w) { return ends.some(function (e) { return k === w + e; }); });
    }
    if (/(ltrno|letterno|letternumber)$/.test(k)) return "b.letterNo";
    if (k === "date" && prev === "b.letterNo") return "b.letterDate";
    if (clientLed(["replydate"])) return "b.date";
    if (clientLed(["status", "code", "result"])) return "b.result";
    if (clientLed(["reply", "comments", "comment", "remarks"])) return "b.note";
    var targets = Object.keys(ALIASES);
    for (var i = 0; i < targets.length; i++) if (ALIASES[targets[i]].indexOf(k) >= 0) return targets[i];
    if (/transmittal$/.test(k)) return "sub.trInNumber";
    var f = db.settings.customFields.filter(function (x) { return key(x.label) === k; })[0];
    return f ? "doc.cf:" + f.id : "sub.note";
  }

  // Fixed word lists for the value step (my call); a word whose code is not in the list is '**'.
  var RESULT_WORDS = [
    { code: "+", words: ["NO COMMENTS", "NO COMMENT", "APPROVED", "ACCEPTED", "NO OBJECTION", "A"] },
    { code: "AN", words: ["APPROVED WITH COMMENTS", "APPROVED WITH NOTES", "APPROVED AS NOTED", "B"] },
    { code: "CM", words: ["COMMENTED", "COMMENTS", "WITH COMMENTS", "REVISE AND RESUBMIT", "C"] },
    { code: "RJ", words: ["REJECTED", "NOT APPROVED", "D"] },
    { code: "", words: ["NOT YET", "PENDING", "UNDER REVIEW", "AWAITING", "WAITING"] }
  ];

  function suggestResult(db, u) {
    var list = db.settings.lists.reviewResult;
    var exact = list.filter(function (r) { return up(r.code) === u || up(r.label) === u; })[0];
    if (exact) return exact.code;
    for (var i = 0; i < RESULT_WORDS.length; i++) {
      var w = RESULT_WORDS[i];
      if (w.words.indexOf(u) < 0) continue;
      if (w.code === "") return "";
      if (w.code === "+") { var ap = list.filter(function (r) { return r.approves === true; })[0]; return ap ? ap.code : "**"; }
      return list.some(function (r) { return r.code === w.code; }) ? w.code : "**";
    }
    return "**";
  }

  function suggestValue(db, t, u) {
    var L = db.settings.lists;
    if (t === "a.result" || t === "b.result") return suggestResult(db, u);
    if (t === "sub.purpose") return findCi(L.issuePurpose, u) || "**";
    if (t === "doc.targetFinal") return findCi(L.finalStatus, u) || "**";
    return u === "OPEN" ? "open" : u === "CLOSED" ? "closed" : "";
  }

  // Worst first: RJ, CM, AN, other non-approving codes, then the approving ones.
  function defaultRank(results) {
    var codes = results.map(function (r) { return r.code; });
    var bad = results.filter(function (r) { return r.approves !== true; }).map(function (r) { return r.code; });
    var first = ["RJ", "CM", "AN"].filter(function (c) { return bad.indexOf(c) >= 0; });
    return first.concat(bad.filter(function (c) { return first.indexOf(c) < 0; }),
      codes.filter(function (c) { return bad.indexOf(c) < 0; }));
  }

  // The distinct values of column c as the planner looks them up: cleaned, split into lines for
  // a review result, upper-trimmed. -> [{value, count}], most frequent first, at most MAX_VALUES.
  function valuesOf(rows, c, t) {
    var freq = {}, seen = [];
    (rows || []).slice(1).forEach(function (r) {
      var cl = V.clean(r && r[c]), x = cl.text, res = t === "a.result" || t === "b.result";
      if (cl.blank || cl.dash || (res && V.isLetterNo(x))) return;   // cells the planner never looks up
      (res ? V.lines(x) : [x]).forEach(function (l) {
        var u = up(l);
        if (!has(freq, u)) { freq[u] = 0; seen.push(u); }
        freq[u]++;
      });
    });
    return seen.sort(function (a, b) { return freq[b] - freq[a]; }).slice(0, MAX_VALUES)
      .map(function (u) { return { value: u, count: freq[u] }; });
  }

  // Fills what profile lacks for its mapped columns (a value map entry per distinct value, a date
  // order per date column, a purpose per revision code), keeping every choice already made.
  function fill(db, rows, profile) {
    var s = db.settings, body = (rows || []).slice(1);
    VALUE_T.forEach(function (t) { if (!profile.values[t]) profile.values[t] = {}; });
    profile.columns.forEach(function (t, c) {
      if (DATE_T.indexOf(t) >= 0 && !has(profile.dateOrder, c)) {
        profile.dateOrder[c] = V.dateOrder(body.map(function (r) { return V.clean(r && r[c]).text; }).filter(Boolean));
      }
      if (VALUE_T.indexOf(t) >= 0) {
        valuesOf(rows, c, t).forEach(function (x) {
          if (!has(profile.values[t], x.value)) profile.values[t][x.value] = suggestValue(db, t, x.value);
        });
      }
      if (t === "sub.rev") {
        body.forEach(function (r) {
          var x = V.clean(r && r[c]).text;
          if (x && !has(profile.revPurpose, x)) profile.revPurpose[x] = V.purposeForRev(x, s.lists.issuePurpose);
        });
      }
    });
    return profile;
  }

  function suggest(db, rows) {
    var H = (rows && rows[0]) || [], s = db.settings;
    var columns = [], used = {}, prev = null;
    H.forEach(function (h, c) {
      var t = guessTarget(db, h, prev);
      if (t !== "skip" && !MANY[t] && used[t]) t = "sub.note";
      used[t] = true; columns[c] = t; prev = t;
    });
    var fallback = {};
    Object.keys(FALLBACK).forEach(function (k) { fallback[k] = FALLBACK[k]; });
    return fill(db, rows, {
      version: 1, columns: columns, dateOrder: {}, values: {}, revPurpose: {},
      addResults: [], resultRank: defaultRank(s.lists.reviewResult),
      defaults: { originatorId: null, docClass: "", targetFinal: "", fallback: fallback, sentToA: true }
    });
  }

  // ---- plan -------------------------------------------------------------------------------------
  function zeroCounts() {
    return { documents: 0, updates: 0, revisions: 0, trIn: 0, trOut: 0, sentToA: 0, letters: 0, returnsA: 0, returnsB: 0,
      forwards: 0, misfits: 0, guessedYears: 0, leftOut: 0, merged: 0 };
  }

  // Works out every write without touching db. -> {fatal, counts, steps, report, addResults,
  // newFields, planned}. steps: [{op:'add'|'update', coll, key, id?, rec, newCustom?}]; rec may hold
  // {$ref: key} objects naming the record an earlier step made.
  function build(db, rows, profile, ctx) {
    var s = db.settings, L = s.lists;
    var P = profile && typeof profile === "object" ? profile : {};
    var columns = Array.isArray(P.columns) ? P.columns : [];
    var D = P.defaults && typeof P.defaults === "object" ? P.defaults : {};
    var values = P.values && typeof P.values === "object" ? P.values : {};
    var dateOrders = P.dateOrder && typeof P.dateOrder === "object" ? P.dateOrder : {};
    var revPurpose = P.revPurpose && typeof P.revPurpose === "object" ? P.revPurpose : {};
    var fallbacks = {};
    Object.keys(FALLBACK).forEach(function (k) { fallbacks[k] = FALLBACK[k]; });
    if (D.fallback && typeof D.fallback === "object") Object.keys(D.fallback).forEach(function (k) { fallbacks[k] = D.fallback[k]; });
    var sentToA = D.sentToA !== false;
    var addResults = Array.isArray(P.addResults) ? P.addResults : [];
    var H = (rows && rows[0]) || [];
    var fatal = [], report = [], counts = zeroCounts();
    var out = { fatal: fatal, counts: counts, steps: [], report: report, addResults: addResults, newFields: [], planned: {} };

    function label(c) { return V.clean(H[c]).text || "Column " + (c + 1); }

    // Columns -> targets.
    var one = {}, many = { "sub.note": [], "a.note": [], "b.note": [] }, custom = [], byPrefix = { doc: [], sub: [], a: [], b: [], fwd: [] };
    var newByKey = {};
    H.forEach(function (h, c) {
      var t = columns[c];
      if (!t || t === "skip") return;
      var isCf = typeof t === "string" && t.indexOf("doc.cf:") === 0;
      if (TARGETS.indexOf(t) < 0 && !isCf) { fatal.push("Column '" + label(c) + "' is mapped to unknown target '" + t + "'"); return; }
      byPrefix[t.split(".")[0]].push(c);
      if (many[t]) { many[t].push(c); return; }
      if (t === "doc.newField") {
        var lb = V.clean(h).text;
        if (!lb) { fatal.push("Column " + (c + 1) + " has no header, so no field can be created for it"); return; }
        var ex = s.customFields.filter(function (f) { return key(f.label) === key(lb); })[0];
        if (ex) { custom.push({ c: c, field: ex }); return; }
        if (!has(newByKey, key(lb))) { newByKey[key(lb)] = out.newFields.length; out.newFields.push({ label: lb }); }
        custom.push({ c: c, field: { type: "text", options: [] }, newIdx: newByKey[key(lb)] });
        return;
      }
      if (one[t] !== undefined) { fatal.push("Two columns are mapped to " + t); return; }
      one[t] = c;
      if (isCf) {
        var f = s.customFields.filter(function (x) { return "doc.cf:" + x.id === t; })[0];
        if (!f) fatal.push("Column '" + label(c) + "' is mapped to unknown field '" + t.slice(7) + "'");
        else custom.push({ c: c, field: f });
      }
    });
    if (one["doc.docNo"] === undefined) fatal.push("No column is mapped to Doc No");
    var agentId = s.reviewers.A.partyId, clientId = s.reviewers.B.partyId;
    var defOrig = partyOf(db, D.originatorId);
    if (!defOrig || !(defOrig.kind === "originator" || defOrig.id === agentId)) fatal.push("Choose a default originator");
    var ctrl = s.parties.filter(function (p) { return p.kind === "controller"; })[0];
    if (!ctrl) fatal.push("The project has no document controller party");
    if ((byPrefix.a.length || sentToA) && !partyOf(db, agentId)) fatal.push("Reviewer A has no party");
    if (byPrefix.b.length && !partyOf(db, clientId)) fatal.push("Reviewer B has no party");
    if (s.customFields.length + out.newFields.length > model.MAX_CUSTOM_FIELDS) {
      fatal.push("Import would create " + out.newFields.length + " new custom fields; " + s.customFields.length +
        " exist and the limit is " + model.MAX_CUSTOM_FIELDS);
    }
    var resultCodes = L.reviewResult.map(function (r) { return r.code; });
    addResults.forEach(function (r) {
      var c = r && typeof r === "object" ? String(r.code == null ? "" : r.code).trim() : "";
      if (!c) fatal.push("A review result to add has no code");
      else if (findCi(resultCodes, c) !== null) fatal.push("Review result '" + c + "' is already in the list");
      else resultCodes.push(c);
    });
    ["a.result", "b.result"].forEach(function (t) {
      var m = values[t] || {};
      Object.keys(m).forEach(function (u) {
        if (m[u] !== "" && m[u] !== "**" && resultCodes.indexOf(m[u]) < 0) fatal.push("'" + u + "' is mapped to unknown review result '" + m[u] + "'");
      });
    });
    [["sub.purpose", L.issuePurpose], ["doc.targetFinal", L.finalStatus]].forEach(function (x) {
      var m = values[x[0]] || {};
      Object.keys(m).forEach(function (u) {
        if (m[u] !== "" && m[u] !== "**" && x[1].indexOf(m[u]) < 0) fatal.push("'" + u + "' is mapped to unknown code '" + m[u] + "'");
      });
    });
    Object.keys(revPurpose).forEach(function (r) {
      var p = revPurpose[r];
      if (p && L.issuePurpose.indexOf(p) < 0) fatal.push("Revision '" + r + "' is given unknown purpose '" + p + "'");
    });
    if (fatal.length) return out;
    var rank = Array.isArray(P.resultRank) && P.resultRank.length ? P.resultRank : defaultRank(L.reviewResult.concat(addResults));

    function order(c) { return dateOrders[c] === "mdy" ? "mdy" : "dmy"; }
    function cellOf(R, c) { return V.clean(R.cells[c]); }
    function rep(R, what, c, original, importedAs, reason) {
      report.push({ row: R.line, docNo: R.docNo || "", what: what, column: c == null ? "" : label(c),
        original: original == null ? "" : String(original), importedAs: importedAs == null ? "" : String(importedAs), reason: reason || "" });
      if (what === "misfit (**)") counts.misfits++;
    }
    function misfitLine(c, text) { return "** " + label(c) + ': "' + text + '"'; }
    // On a transmittal the misfit is its own number; the spec fixes the label: '** Number: "#N/A"'.
    function numberMisfit(text) { return '** Number: "' + text + '"'; }
    function leaveOut(R, cols, reason) {
      cols.forEach(function (c) {
        var cl = cellOf(R, c);
        if (!cl.blank) rep(R, "left out", c, cl.text, "", reason);
      });
    }

    function dateCell(R, t) {
      var c = one[t];
      if (c === undefined) return null;
      var cl = cellOf(R, c);
      var p = V.parseDate(cl.text, order(c), t === "sub.trInDate" ? null : R.receipt);
      return { c: c, text: cl.text, blank: cl.blank || cl.dash, iso: p.iso, guessed: p.guessedYear };
    }
    // A date target of row R with the DCC's fallback; notes into R.notes[bucket]. -> iso or null.
    function resolveDate(R, t, bucket) {
      var d = dateCell(R, t);
      if (d && d.iso) {
        if (d.guessed) {
          R.notes[bucket].push(label(d.c) + ": " + d.text + " (year guessed: " + d.iso + ")");
          rep(R, "guessed year", d.c, d.text, d.iso, "the cell has no year; taken from the receipt date");
          counts.guessedYears++;
        }
        return d.iso;
      }
      var fb = fallbacks[t], iso = null, how = "";
      if (fb === "receipt" && t !== "sub.trInDate") { iso = R.receipt; how = "the receipt date"; }
      else if (DATE_T.indexOf(fb) >= 0 && fb !== t && fb !== "fwd.date") {
        var o = dateCell(R, fb);
        if (o) { iso = o.iso; how = label(o.c); }
      }
      if (!d) return iso;                 // no column: the DCC's default, not a guess
      if (!d.blank) R.notes[bucket].push(misfitLine(d.c, d.text));
      if (iso) {
        if (d.blank) R.notes[bucket].push(label(d.c) + ": blank, " + how + " used (" + iso + ")");
        rep(R, "fallback date", d.c, d.text, iso, (d.blank ? "blank" : "not a date") + "; " + how + " used");
      } else if (!d.blank) rep(R, "misfit (**)", d.c, d.text, "", "not a date");
      return iso;
    }

    function knownOriginator(text) {
      var k = key(text);
      var p = s.parties.filter(function (x) {
        return (x.kind === "originator" || x.id === agentId) && (key(x.name) === k || (x.code && key(x.code) === k));
      })[0];
      return p ? p.id : null;
    }

    // Pass 1: rows, Doc No groups, receipt dates.
    var all = [], groups = Object.create(null), groupList = [];
    for (var r = 1; r < (rows || []).length; r++) {
      var cells = Array.isArray(rows[r]) ? rows[r] : [];
      if (cells.every(function (x) { return V.clean(x).blank; })) continue;
      var R = { line: r + 1, cells: cells, seq: all.length, notes: { rev: [], a: [], b: [] }, noteCols: [] };
      R.docNo = cellOf(R, one["doc.docNo"]).text.split("\n").join(" ");
      all.push(R);
      if (!R.docNo) {
        rep(R, "left out", one["doc.docNo"], "", "", "no Doc No");
        report.pop();
        H.forEach(function (h, c) {
          var cl = cellOf(R, c);
          if (!cl.blank) rep(R, "left out", c, cl.text, "", "the row has no Doc No");
        });
        counts.leftOut++;
        R.out = true;
        continue;
      }
      R.docKey = model.normDocNo(R.docNo);
      if (!groups[R.docKey]) { groups[R.docKey] = { docNo: R.docNo, rows: [] }; groupList.push(groups[R.docKey]); }
      groups[R.docKey].rows.push(R);
      R.receipt = null;
      R.receipt = resolveDate(R, "sub.trInDate", "rev");
      many["sub.note"].concat(one["sub.fileStatus"] === undefined ? [] : [one["sub.fileStatus"]]).forEach(function (c) {
        var l = V.noteLine(label(c), R.cells[c]);
        if (l) R.noteCols.push(l);
      });
      if (!R.receipt) {
        leaveOut(R, byPrefix.sub.concat(byPrefix.a, byPrefix.b, byPrefix.fwd), "no receipt date, so the submission is left out");
        counts.leftOut++;
        R.out = true;
      }
    }
    if (!groupList.length) { fatal.push("Nothing to import: no row has a Doc No"); return out; }

    // Pass 2: documents. The latest submission's non-blank value wins (receipt date, then row).
    var existing = Object.create(null);
    db.documents.forEach(function (d) { existing[model.normDocNo(d.docNo)] = d; });
    var docs = Object.create(null), dn = 0;
    function docValue(R, t, c, cl, field) {   // -> {value, ok}; misfits noted on the row
      var text = cl.text;
      if (t === "doc.title") return cl.misfit ? (misfit(), V.star(text)) : text;
      if (t === "doc.originator") {
        var id = knownOriginator(text);
        if (id) return id;
        R.notes.rev.push(misfitLine(c, text));
        rep(R, "misfit (**)", c, text, defOrig.name, "not an originator party; the default originator is used");
        return D.originatorId;
      }
      if (t === "doc.docClass") {
        var dc = up(text);
        if (dc === "VD" || dc === "DD") return dc;
        return bad("must be VD or DD");
      }
      if (t === "doc.targetFinal") {
        var m = values["doc.targetFinal"] || {}, v = has(m, up(text)) ? m[up(text)] : findCi(L.finalStatus, text);
        return v && v !== "**" ? v : bad("not a final status of this project");
      }
      if (t === "doc.manHours") {
        var n = Number(text);
        return cl.misfit || !isFinite(n) || n < 0 ? bad("must be a number of 0 or more") : n;
      }
      // custom field
      if (field.type === "date") {
        var pd = V.parseDate(text, order(c), null);
        return pd.iso || bad("not a date");
      }
      if (field.type === "number") return !cl.misfit && isFinite(Number(text)) ? Number(text) : bad("not a number");
      if (field.type === "list" && field.options && field.options.length) return findCi(field.options, text) || bad("not one of: " + field.options.join(", "));
      return cl.misfit ? (misfit(), V.star(text)) : text;
      function misfit() { rep(R, "misfit (**)", c, text, V.star(text), "Excel error or TRUE/FALSE"); }
      function bad(why) {
        R.notes.rev.push(misfitLine(c, text));
        rep(R, "misfit (**)", c, text, "", why);
        return null;
      }
    }
    groupList.forEach(function (G) {
      var sorted = G.rows.slice().sort(function (a, b) {
        var x = a.receipt || "", y = b.receipt || "";
        return x < y ? -1 : x > y ? 1 : a.seq - b.seq;
      });
      var fields = DOC_T.filter(function (t) { return t !== "doc.docNo" && one[t] !== undefined; })
        .map(function (t) { return { t: t, c: one[t] }; })
        .concat(custom.map(function (x) { return { t: "custom", c: x.c, field: x.field, newIdx: x.newIdx }; }));
      var won = {};
      fields.forEach(function (F) {
        var vals = [];
        sorted.forEach(function (R) {
          var cl = cellOf(R, F.c);
          if (cl.blank) return;
          vals.push({ R: R, text: cl.text, value: docValue(R, F.t, F.c, cl, F.field) });
        });
        if (!vals.length) return;
        var w = vals[vals.length - 1];
        won[F.c] = { F: F, value: w.value };
        vals.slice(0, -1).forEach(function (v) {
          if (v.text !== w.text) rep(v.R, "differing document value", F.c, v.text, w.text, "a later submission (row " + w.R.line + ") says otherwise; the latest wins");
        });
      });
      var rec = {}, cust = {}, newCustom = [];
      Object.keys(won).forEach(function (c) {
        var x = won[c], F = x.F;
        if (x.value === null || x.value === "") return;
        if (F.t === "doc.title") rec.title = x.value;
        else if (F.t === "doc.originator") rec.originatorId = x.value;
        else if (F.t === "doc.docClass") rec.docClass = x.value;
        else if (F.t === "doc.targetFinal") rec.targetFinal = x.value;
        else if (F.t === "doc.manHours") rec.manHours = x.value;
        else if (F.newIdx !== undefined) newCustom.push([F.newIdx, x.value]);
        else cust[F.field.id] = x.value;
      });
      var ex = existing[sorted[0].docKey] || null;
      var receipts = sorted.map(function (R) { return R.receipt; }).filter(Boolean);
      var doc = { key: "d" + (++dn), docNo: G.docNo, existing: ex, rows: G.rows };
      if (ex) {
        if (!rec.originatorId && !ex.originatorId) rec.originatorId = D.originatorId;
        if (Object.keys(cust).length) rec.custom = cust;
        doc.originatorId = rec.originatorId || ex.originatorId;
        out.steps.push({ op: "update", coll: "documents", key: doc.key, id: ex.id, rec: rec, newCustom: newCustom });
        counts.updates++;
      } else {
        rec.docNo = G.docNo;
        if (!rec.originatorId) rec.originatorId = D.originatorId;
        if (!rec.docClass && (D.docClass === "VD" || D.docClass === "DD")) rec.docClass = D.docClass;
        if (!rec.targetFinal && D.targetFinal && L.finalStatus.indexOf(D.targetFinal) >= 0) rec.targetFinal = D.targetFinal;
        rec.custom = cust;
        rec.createdAt = receipts.length ? receipts.sort()[0] : ctx.today;
        rec.migrated = true;
        doc.originatorId = rec.originatorId;
        out.steps.push({ op: "add", coll: "documents", key: doc.key, rec: rec, newCustom: newCustom });
        counts.documents++;
      }
      docs[sorted[0].docKey] = doc;
      // The file's own Open/Closed for the status cross-check: the latest row's value.
      if (one["sub.fileStatus"] !== undefined) {
        for (var i = sorted.length - 1; i >= 0; i--) {
          var fc = cellOf(sorted[i], one["sub.fileStatus"]);
          if (fc.blank) continue;
          var fm = values["sub.fileStatus"] || {};
          var st = has(fm, up(fc.text)) ? fm[up(fc.text)] : (up(fc.text) === "CLOSED" ? "closed" : up(fc.text) === "OPEN" ? "open" : "");
          if (st === "open" || st === "closed") out.planned[doc.key] = { state: st, row: sorted[i].line, docNo: G.docNo, column: label(one["sub.fileStatus"]), original: fc.text };
          break;
        }
      }
    });

    // Pass 3: submissions in file order.
    var revs = Object.create(null), revList = [], trs = Object.create(null), trList = [], sheets = [];
    var usedIn = Object.create(null), rn = 0, tn = 0;
    all.forEach(function (R) {
      if (R.out) return;
      var c = one["sub.trInNumber"];
      if (c === undefined) return;
      var cl = cellOf(R, c);
      if (!cl.blank && !cl.dash && !cl.misfit) usedIn[up(cl.text)] = true;
    });
    function trOf(k, kind, number, date, fromId, toId, R) {
      if (!trs[k]) {
        trs[k] = { key: "t" + (++tn), kind: kind, number: number, date: date, fromId: fromId, toId: toId, items: [], itemSet: {},
          notes: [], seq: trList.length, R: R, madeUp: !number };
        trList.push(trs[k]);
      }
      return trs[k];
    }
    function addItem(tr, rv) {
      if (tr.itemSet[rv.key]) return;
      tr.itemSet[rv.key] = true;
      tr.items.push(rv);
    }
    // A transmittal number cell: a usable grouping key, or null (made-up number) with the reason noted.
    function numberOf(R, c, tr, taken) {
      if (c === undefined) return null;
      var cl = cellOf(R, c);
      if (cl.blank) return null;
      if (cl.dash || cl.misfit || (taken && taken[up(cl.text)])) {
        tr.push(cl);
        return null;
      }
      return cl.text.split("\n").join(" ");
    }
    function resolveResult(R, x) {
      var t = x + ".result", c = one[t];
      if (c === undefined) return null;
      var cl = cellOf(R, c);
      if (cl.blank) return null;
      if (cl.dash || V.isLetterNo(cl.text)) { R.notes[x].push(V.noteLine(label(c), cl.text)); return null; }
      var m = values[t] || {}, codes = [], unknown = false;
      V.lines(cl.text).forEach(function (l) {
        var u = up(l), v = has(m, u) ? m[u] : (findCi(resultCodes, u) || "**");
        if (v === "**") unknown = true;
        else if (v !== "") codes.push(v);
      });
      var code = V.worst(codes, rank);
      if (code === null) {
        if (unknown) {
          R.notes[x].push(misfitLine(c, cl.text));
          rep(R, "misfit (**)", c, cl.text, "", "not a known review result");
        } else R.notes[x].push(V.noteLine(label(c), cl.text));   // e.g. 'NOT YET': no return
        return null;
      }
      if (unknown) rep(R, "misfit (**)", c, cl.text, code, "some lines are not known review results; the worst known one is used");
      if (cl.text !== code) R.notes[x].push(V.noteLine(label(c), cl.text));
      return { code: code, c: c, text: cl.text };
    }
    // Reviewer x's return on row R for revision rv; cells kept in R.notes[x] when no sheet is made.
    function returnOf(R, X, rv, after) {
      var x = X.toLowerCase();
      many[x + ".note"].forEach(function (c) { var l = V.noteLine(label(c), R.cells[c]); if (l) R.notes[x].push(l); });
      var res = resolveResult(R, x);
      var dc = one[x + ".date"];
      if (!res) {
        if (dc !== undefined) { var l = V.noteLine(label(dc), R.cells[dc]); if (l) R.notes[x].push(l); }
        return null;
      }
      var date = resolveDate(R, x + ".date", x);
      if (!date) {
        if (res.text === res.code) R.notes[x].push(V.noteLine(label(res.c), res.text));
        rep(R, "left out", res.c, res.text, "", "reviewer " + X + "'s return has no date");
        return null;
      }
      if (after && date < after.date) {
        rep(R, "date out of order", dc, cellOf(R, dc).text, date, "before " + after.what + " (" + after.date + "); kept as written");
      }
      var sh = { key: "c" + (sheets.length + 1), reviewer: X, rv: rv, result: res.code, date: date, R: R, seq: sheets.length };
      sheets.push(sh);
      rv.sheets.push(sh);
      if (X === "A") counts.returnsA++; else counts.returnsB++;
      return sh;
    }

    all.forEach(function (R) {
      if (R.out) return;
      var doc = docs[R.docKey];
      // Revision
      var rc = one["sub.rev"], rcl = rc === undefined ? V.clean("") : cellOf(R, rc), revText;
      if (rcl.blank || rcl.dash) {
        revText = "**row " + R.line;
        rep(R, "misfit (**)", rc === undefined ? null : rc, rcl.text, revText, "no revision code");
      } else if (rcl.misfit) {
        revText = V.star(rcl.text);
        rep(R, "misfit (**)", rc, rcl.text, revText, "Excel error or TRUE/FALSE");
      } else revText = rcl.text.split("\n").join(" ");
      var rk = R.docKey + "|" + up(revText), rv = revs[rk];
      if (rv) {
        rep(R, "merged duplicate", rc, rcl.text, revText, "the same revision as row " + rv.rows[0].line + "; its notes are added to that revision");
        counts.merged++;
        rv.rows.push(R);
      } else {
        var rdate = resolveDate(R, "sub.revDate", "rev");
        if (!rdate) {
          leaveOut(R, byPrefix.sub.concat(byPrefix.a, byPrefix.b, byPrefix.fwd), "no revision date, so the submission is left out");
          counts.leftOut++;
          R.out = true;
          return;
        }
        var purpose = "";
        var pc = one["sub.purpose"];
        if (pc !== undefined) {
          var pcl = cellOf(R, pc);
          if (!pcl.blank) {
            var pm = values["sub.purpose"] || {}, pv = has(pm, up(pcl.text)) ? pm[up(pcl.text)] : findCi(L.issuePurpose, pcl.text);
            if (pv && pv !== "**") { purpose = pv; if (pcl.text !== pv) R.notes.rev.push(V.noteLine(label(pc), pcl.text)); }
            else { R.notes.rev.push(misfitLine(pc, pcl.text)); rep(R, "misfit (**)", pc, pcl.text, "", "not an issue purpose of this project"); }
          }
        } else {
          purpose = has(revPurpose, revText) ? revPurpose[revText] || "" : V.purposeForRev(revText, L.issuePurpose);
          if (!purpose && rc !== undefined) rep(R, "misfit (**)", rc, rcl.text, revText, "no issue purpose for this revision code; left blank");
        }
        rv = revs[rk] = { key: "r" + (++rn), doc: doc, rev: revText, date: rdate, purpose: purpose, rows: [R], sheets: [], seq: revList.length, trIn: null };
        revList.push(rv);
        counts.revisions++;
      }
      R.rv = rv;
      // Incoming transmittal
      var bad = [];
      var num = numberOf(R, one["sub.trInNumber"], bad, null);
      var tk = num ? "in|" + up(num) : "in?|" + R.receipt + "|" + doc.originatorId;
      var tr = trOf(tk, "in", num, R.receipt, doc.originatorId, ctrl.id, R);
      bad.forEach(function (cl) {
        tr.notes.push(numberMisfit(cl.text));
        rep(R, "misfit (**)", one["sub.trInNumber"], cl.text, "(made-up number)", "not a transmittal number");
      });
      if (tr.date !== R.receipt) {
        tr.notes.push("Row " + R.line + " gives receipt date " + R.receipt);
        rep(R, "merged duplicate", one["sub.trInDate"], cellOf(R, one["sub.trInDate"]).text, tr.date, "transmittal " + (num || "") + " is dated by its first row (row " + tr.R.line + ")");
      }
      addItem(tr, rv);
      if (!rv.trIn) rv.trIn = tr;
      R.trIn = tr;
      // Sent to A (one per incoming transmittal, or per mapped sent date)
      var sc = one["a.sentDate"];
      if (sentToA && doc.originatorId !== agentId) {
        var sd = sc === undefined ? tr.date : resolveDate(R, "a.sentDate", "a");
        if (sd) addItem(trOf("a|" + tr.key + "|" + sd, "a", null, sd, ctrl.id, agentId, R), rv);
      } else if (sc !== undefined) {
        var sl = V.noteLine(label(sc), R.cells[sc]);
        if (sl) R.notes.a.push(sl);
      }
      R.sheetA = returnOf(R, "A", rv, { date: R.receipt, what: "the receipt date" });
      // Letter to B
      var lc = one["b.letterNo"], ldc = dateCell(R, "b.letterDate"), lcl = lc === undefined ? null : cellOf(R, lc);
      var letter = null;
      if ((lcl && !lcl.blank) || (ldc && !ldc.blank)) {
        var ld = resolveDate(R, "b.letterDate", "b");
        if (!ld) {
          if (lcl && !lcl.blank) rep(R, "left out", lc, lcl.text, "", "the letter to reviewer B has no date");
        } else {
          var lbad = [];
          var lnum = numberOf(R, lc, lbad, usedIn);
          letter = trOf(lnum ? "b|" + up(lnum) : "b?|" + ld, "b", lnum, ld, ctrl.id, clientId, R);
          lbad.forEach(function (cl) {
            letter.notes.push(numberMisfit(cl.text));
            rep(R, "misfit (**)", lc, cl.text, "(made-up number)", usedIn[up(cl.text)] ? "the number is already an incoming transmittal" : "not a letter number");
          });
          if (letter.date !== ld) {
            letter.notes.push("Row " + R.line + " gives letter date " + ld);
            rep(R, "merged duplicate", ldc ? ldc.c : null, ldc ? ldc.text : "", letter.date, "letter " + (lnum || "") + " is dated by its first row (row " + letter.R.line + ")");
          }
          addItem(letter, rv);
        }
      }
      R.sheetB = returnOf(R, "B", rv, letter ? { date: letter.date, what: "the letter date" } : null);
    });

    // Return to the originator: per revision with returns, grouped by (date, originator).
    revList.forEach(function (rv) {
      if (!rv.sheets.length) {
        if (one["fwd.date"] !== undefined) rv.rows.forEach(function (R) { var l = V.noteLine(label(one["fwd.date"]), R.cells[one["fwd.date"]]); if (l) R.notes.rev.push(l); });
        return;
      }
      var date = null;
      for (var i = rv.rows.length - 1; i >= 0 && !date; i--) {
        var d = dateCell(rv.rows[i], "fwd.date");
        if (!d || d.blank) continue;
        if (d.iso) date = d.iso;
        else { rv.rows[i].notes.rev.push(misfitLine(d.c, d.text)); rep(rv.rows[i], "misfit (**)", d.c, d.text, "", "not a date; the later return date is used"); }
      }
      if (!date) date = rv.sheets.map(function (x) { return x.date; }).sort().pop();
      var f = trOf("f|" + date + "|" + rv.doc.originatorId, "fwd", null, date, ctrl.id, rv.doc.originatorId, rv.rows[0]);
      addItem(f, rv);
      rv.sheets.forEach(function (x) { x.fwd = f; });
    });

    // Numbers: made-up ones continue after the highest number in the project or the file.
    var reserved = trList.filter(function (t) { return t.number; }).map(function (t) { return t.number; });
    var counters = {};
    function madeUp(k) {
      var pat = s.numbering[k], cnt = counters[pat];
      if (!cnt) {
        var p = EDMS.numbering.parsePattern(pat), first = EDMS.numbering.nextNumber(db, k, reserved);
        cnt = counters[pat] = { p: p, n: parseInt(p.re.exec(first)[1], 10) - 1 };
      }
      cnt.n++;
      var t = String(cnt.n);
      while (t.length < cnt.p.width) t = "0" + t;
      return cnt.p.pre + t + cnt.p.post;
    }
    trList.sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.seq - b.seq;
    });
    trList.forEach(function (t) {
      if (t.kind === "in") counts.trIn++;
      else if (t.kind === "a") counts.sentToA++;
      else if (t.kind === "b") counts.letters++;
      else counts.forwards++;
      if (t.number) return;
      t.number = madeUp(t.kind === "in" ? "trIn" : "trOut");
      t.notes.push(MIGRATION_NOTE);
      var why = t.kind === "in" ? "the incoming transmittal has no usable number" : t.kind === "a" ? "sent to reviewer A (the file does not record it)" :
        t.kind === "b" ? "the letter to reviewer B has no usable number" : "returned to the originator (the file does not record it)";
      rep(t.R, "made-up transmittal", null, "", t.number, why);
    });
    counts.trOut = counts.sentToA + counts.letters + counts.forwards;

    // Notes. A reviewer's cells go to its sheet, or to the revision when no sheet was made.
    function rowNote(R) {
      var lines = R.noteCols.concat(R.notes.rev, R.sheetA ? [] : R.notes.a, R.sheetB ? [] : R.notes.b);
      lines.push("MDR row " + R.line);
      return lines.join("\n");
    }
    function itemsOf(t) {
      return t.items.map(function (rv) { return { docId: docRef(rv.doc), revId: ref(rv.key) }; });
    }
    function docRef(doc) { return doc.existing ? doc.existing.id : ref(doc.key); }

    revList.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq; }).forEach(function (rv) {
      out.steps.push({ op: "add", coll: "revisions", key: rv.key, rec: {
        docId: docRef(rv.doc), rev: rv.rev, date: rv.date, purpose: rv.purpose, trInId: null,
        note: rv.rows.map(rowNote).join("\n"), migrated: true
      } });
    });
    trList.forEach(function (t) {
      out.steps.push({ op: "add", coll: "transmittals", key: t.key, rec: {
        number: t.number, direction: t.kind === "in" ? "in" : "out", date: t.date, fromId: t.fromId, toId: t.toId,
        purpose: "", items: itemsOf(t), file: null, notes: t.notes.join("\n"), migrated: true
      } });
    });
    revList.forEach(function (rv) {
      out.steps.push({ op: "update", coll: "revisions", id: ref(rv.key), rec: { trInId: ref(rv.trIn.key) } });
    });
    sheets.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq; }).forEach(function (x) {
      var notes = x.R.notes[x.reviewer === "A" ? "a" : "b"];
      out.steps.push({ op: "add", coll: "commentSheets", key: x.key, rec: {
        number: madeUp("crs"), docId: docRef(x.rv.doc), revId: ref(x.rv.key), reviewer: x.reviewer, result: x.result, date: x.date,
        trId: null, file: null, forwardedTrId: ref(x.fwd.key), note: notes.concat(["MDR row " + x.R.line]).join("\n"), migrated: true
      } });
    });
    return out;
  }

  // Writes a built plan into db (caller wraps it in model.batch). -> {key: record id}
  function write(db, B) {
    var ids = Object.create(null);
    function res(v) {
      if (Array.isArray(v)) return v.map(res);
      if (v && typeof v === "object") {
        if (has(v, "$ref")) {
          if (!ids[v.$ref]) throw new Error("mdr-import: step refers to '" + v.$ref + "' before it exists");
          return ids[v.$ref];
        }
        var o = {};
        Object.keys(v).forEach(function (k) { o[k] = res(v[k]); });
        return o;
      }
      return v;
    }
    B.addResults.forEach(function (r) {
      model.addListValue(db, "reviewResult", { code: String(r.code).trim(), label: r.label, approves: r.approves === true });
    });
    var fieldIds = B.newFields.map(function (f) {
      var ex = db.settings.customFields.filter(function (x) { return key(x.label) === key(f.label); })[0];
      return ex ? ex.id : model.addCustomField(db, { label: f.label, type: "text" }).id;
    });
    B.steps.forEach(function (st) {
      var rec = res(st.rec);
      if (st.newCustom && st.newCustom.length) {
        rec.custom = rec.custom || {};
        st.newCustom.forEach(function (p) { rec.custom[fieldIds[p[0]]] = p[1]; });
      }
      if (st.op === "add") ids[st.key] = model.add(db, st.coll, rec).id;
      else {
        var id = res(st.id);
        if (Object.keys(rec).length) model.update(db, st.coll, id, rec);
        if (st.key) ids[st.key] = id;
      }
    });
    return ids;
  }

  // planned: {docId: 'open'|'closed' | {state, row, docNo, column, original}} -> 'status differs' rows.
  function statusCheck(db, planned, today) {
    var all = EDMS.status.all(db, today), rows = [];
    Object.keys(planned).forEach(function (id) {
      var p = typeof planned[id] === "string" ? { state: planned[id] } : planned[id], st = all[id];
      if (!st || (p.state === "closed") === st.closed) return;
      var doc = db.documents.filter(function (d) { return d.id === id; })[0];
      rows.push({ row: p.row || "", docNo: p.docNo || (doc ? doc.docNo : ""), what: "status differs", column: p.column || "",
        original: p.original || p.state, importedAs: st.stateLabel,
        reason: "the file says " + (p.state === "closed" ? "Closed" : "Open") + ", the system says " + st.stateLabel });
    });
    return rows;
  }

  function checkStatus(db, B, ids, today) {
    var planned = {};
    Object.keys(B.planned).forEach(function (k) { if (ids[k]) planned[ids[k]] = B.planned[k]; });
    var rows = statusCheck(db, planned, today);
    B.counts.statusDiffer = rows.length;
    B.counts.statusAgree = Object.keys(planned).length - rows.length;
    rows.forEach(function (r) { B.report.push(r); });
  }

  // plan(db, rows, profile, ctx{today}) -> {fatal, counts, steps, report}. Dry run on a copy of
  // db: a write the model would refuse becomes a fatal error here, not at Import.
  function plan(db, rows, profile, ctx) {
    var B = build(db, rows, profile, ctx || {});
    if (B.fatal.length) return B;
    var copy = JSON.parse(JSON.stringify(db));
    try {
      var ids = model.batch(copy, function () { return write(copy, B); });
      checkStatus(copy, B, ids, ctx.today);
    } catch (e) {
      B.fatal.push("The import would fail: " + (e && e.message ? e.message : String(e)));
    }
    return B;
  }

  // apply(db, rows, profile, ctx{today}) -> {counts, report}; throws IMPORT_FATAL (e.fatal).
  function apply(db, rows, profile, ctx) {
    var B = build(db, rows, profile, ctx);
    if (B.fatal.length) { var e = err("IMPORT_FATAL", B.fatal.join("; ")); e.fatal = B.fatal; throw e; }
    model.batch(db, function () {
      var ids = write(db, B);
      checkStatus(db, B, ids, ctx.today);
    });
    db.settings.mdrImportedAt = ctx.today;
    if (!db.settings.mdlImportedAt) db.settings.mdlImportedAt = ctx.today;
    return { counts: B.counts, report: B.report };
  }

  EDMS.mdrImport = { TARGETS: TARGETS, DATE_TARGETS: DATE_T, VALUE_TARGETS: VALUE_T, FALLBACK: FALLBACK, MAX_VALUES: MAX_VALUES,
    suggest: suggest, fill: fill, valuesOf: valuesOf, defaultRank: defaultRank, plan: plan, apply: apply, statusCheck: statusCheck };
})(typeof window !== "undefined" ? window : globalThis);
