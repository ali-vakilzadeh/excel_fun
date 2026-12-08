// CSV exports: register (current view, any as-of date), transmittal register, sheet register.
// Returns CSV text; the browser download is done by the UI. No DOM access.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var util = EDMS.util;

  var PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

  // Excel runs cells starting with = + - @ (or tab/CR) as formulas. Prefix those with an
  // apostrophe, except plain numbers such as -12.
  function safe(v) {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return v;
    var s = String(v);
    if (/^[=+\-@\t\r]/.test(s) && !PLAIN_NUMBER.test(s)) return "'" + s;
    return s;
  }

  function table(rows) {
    return EDMS.csv.stringify(rows.map(function (r) { return r.map(safe); }));
  }

  // opts: {asOf, columns, groupKeys, filters, search, sortKey, sortDir}
  function registerCsv(db, opts) {
    opts = opts || {};
    var Q = EDMS.query;
    var groupKeys = opts.groupKeys || [];
    var cols = [];
    groupKeys.concat(opts.columns || []).forEach(function (k) { if (cols.indexOf(k) < 0) cols.push(k); });
    var labels = {};
    Q.fieldCatalog(db).forEach(function (f) { labels[f.key] = f.label; });

    var rows = Q.filter(Q.rows(db, opts.asOf), opts.filters, opts.search);
    if (opts.sortKey) rows = Q.sort(rows, opts.sortKey, opts.sortDir || "asc");
    // Stable sorts from the innermost group key outwards keep each group together, in group order.
    for (var i = groupKeys.length - 1; i >= 0; i--) rows = Q.sort(rows, groupKeys[i], "asc");

    var out = [cols.map(function (k) { return labels[k] || k; })];
    rows.forEach(function (r) { out.push(cols.map(function (k) { return r.v[k]; })); });
    return table(out);
  }

  function registerFilename(db, asOf) {
    var name = String(db.settings.projectName || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "project";
    return name + "_register_" + (asOf || util.today()) + ".csv";
  }

  function lookups(db) {
    var docs = Object.create(null), revs = Object.create(null), parties = Object.create(null), crs = Object.create(null);
    db.documents.forEach(function (d) { docs[d.id] = d; });
    db.revisions.forEach(function (r) { revs[r.id] = r; });
    db.settings.parties.forEach(function (p) { parties[p.id] = p; });
    db.commentSheets.forEach(function (c) { crs[c.id] = c; });
    return {
      docNo: function (id) { return docs[id] ? docs[id].docNo : id; },
      rev: function (id) { return revs[id] ? revs[id].rev : ""; },
      party: function (id) { return id ? (parties[id] ? parties[id].name : id) : ""; },
      crsNo: function (id) { return crs[id] ? crs[id].number : id; }
    };
  }

  function byDateThenNumber(a, b) {
    return a.date < b.date ? -1 : a.date > b.date ? 1 : util.naturalCompare(a.number, b.number);
  }

  function transmittalsCsv(db) {
    var L = lookups(db);
    var out = [["TR number", "Direction", "Date", "From", "To", "Purpose", "Doc No", "Rev"]];
    db.transmittals.slice().sort(byDateThenNumber).forEach(function (t) {
      (t.items || []).forEach(function (it) {
        out.push([t.number, t.direction, t.date, L.party(t.fromId), L.party(t.toId), t.purpose || "", L.docNo(it.docId), L.rev(it.revId)]);
      });
    });
    return table(out);
  }

  function sheetsCsv(db) {
    var L = lookups(db);
    var list = db.commentSheets.map(function (c) { return { type: "CRS", rec: c, date: c.date, number: c.number }; })
      .concat(db.replySheets.map(function (c) { return { type: "RPL", rec: c, date: c.date, number: c.number }; }));
    list.sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : a.type < b.type ? -1 : a.type > b.type ? 1 : util.naturalCompare(a.number, b.number);
    });
    var out = [["Type", "Number", "Date", "Doc No", "Rev", "Reviewer", "Result", "Answers"]];
    list.forEach(function (x) {
      var r = x.rec;
      out.push([x.type, r.number, r.date, L.docNo(r.docId), L.rev(r.revId),
        x.type === "CRS" ? r.reviewer : "", x.type === "CRS" ? r.result : "",
        x.type === "RPL" ? (r.answersCrsIds || []).map(L.crsNo).join(" ") : ""]);
    });
    return table(out);
  }

  // Rows of GET /api/edms/activity as CSV (spec 12): when, user, role, action, doc, summary.
  function activityCsv(rows) {
    var out = [["When", "User", "Role", "Action", "Doc No", "Summary"]];
    (rows || []).forEach(function (r) {
      out.push([String(r.at || "").replace("T", " "), r.username, r.role, r.action, r.docNo, r.summary]);
    });
    return table(out);
  }

  EDMS.exporter = {
    registerCsv: registerCsv, registerFilename: registerFilename,
    transmittalsCsv: transmittalsCsv, sheetsCsv: sheetsCsv, activityCsv: activityCsv, safeCell: safe
  };
})(typeof window !== "undefined" ? window : globalThis);
