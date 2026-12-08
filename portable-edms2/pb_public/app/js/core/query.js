// Register query: field catalog, rows (document + custom + status values), filter, sort, group.
// No DOM access (loads in Node).
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var util = EDMS.util;

  var MAX_GROUP = 4;
  function err(code, msg) { var e = new Error(msg); e.code = code; return e; }
  function blank(v) { return v === null || v === undefined || v === ""; }
  function str(v) { return blank(v) ? "" : String(v); }

  function fieldCatalog(db) {
    var s = db.settings;
    var cat = [
      { key: "docNo", label: "Doc No", type: "text", group: "doc" },
      { key: "title", label: "Title", type: "text", group: "doc" },
      { key: "originator", label: "Originator", type: "text", group: "doc" },
      { key: "docClass", label: "Class", type: "text", group: "doc" },
      { key: "targetFinal", label: "Final Status", type: "text", group: "doc" },
      { key: "manHours", label: "Man-hours", type: "number", group: "doc" },
      { key: "progressStage", label: "Progress stage", type: "text", group: "progress" },
      { key: "progressPct", label: "Progress %", type: "number", group: "progress" }
    ];
    s.customFields.forEach(function (f) { cat.push({ key: f.id, label: f.label, type: f.type || "text", group: "custom" }); });
    cat.push(
      { key: "st.rev", label: "Rev", type: "text", group: "status" },
      { key: "st.purpose", label: "Purpose", type: "text", group: "status" },
      { key: "st.state", label: "State", type: "text", group: "status" },
      { key: "st.code", label: "State code", type: "text", group: "status" },
      { key: "st.ball", label: "Ball in court", type: "text", group: "status" },
      { key: "st.days", label: "Days waiting", type: "number", group: "status" }
    );
    ["A", "B"].forEach(function (x) {
      if (s.reviewers[x] && s.reviewers[x].enabled) cat.push({ key: "st." + x, label: s.reviewers[x].name || x, type: "text", group: "status" });
    });
    cat.push(
      { key: "st.lastEvent", label: "Last event", type: "text", group: "status" },
      { key: "st.lastDate", label: "Last event date", type: "date", group: "status" },
      { key: "st.finalDate", label: "Final date", type: "date", group: "status" }
    );
    return cat;
  }

  // Reviewer cell: result code; 'Pending' while a sent revision is unanswered
  // ('Pending (AN)' when an earlier result is still in force); null if never sent/answered.
  function reviewerCell(r) {
    if (!r) return null;
    if (r.pending) return r.result ? "Pending (" + r.result + ")" : "Pending";
    return r.result || null;
  }

  function nn(v) { return blank(v) ? null : v; }

  // Stage codes people read: the two that are not list codes get words.
  var STAGE_LABEL = { NOT_ISSUED: "Not issued", AB_FB: "AB-FB" };
  function stageLabel(code) { return STAGE_LABEL[code] || code; }

  function rows(db, asOf) {
    var all = EDMS.status.all(db, asOf);
    // progress.js loads after this file (browser and hooks): resolved here, once per call.
    var stages = EDMS.progress.stagesAll(db, asOf, all);
    var partyNames = Object.create(null);
    db.settings.parties.forEach(function (p) { partyNames[p.id] = p.name; });
    var cfs = db.settings.customFields;
    return db.documents.map(function (d) {
      var st = all[d.id];
      var v = {
        docNo: nn(d.docNo), title: nn(d.title),
        originator: d.originatorId ? (partyNames[d.originatorId] || d.originatorId) : null,
        docClass: nn(d.docClass), targetFinal: nn(d.targetFinal), manHours: typeof d.manHours === "number" ? d.manHours : null,
        progressStage: stageLabel(stages[d.id]),
        progressPct: EDMS.progress.percent(db, stages[d.id]),
        "st.rev": st.latestRev ? st.latestRev.rev : null,
        "st.purpose": nn(st.latestPurpose),
        "st.state": st.stateLabel,
        "st.code": st.state,
        "st.ball": nn(st.ball),
        "st.days": st.daysWaiting,
        "st.A": reviewerCell(st.reviewers.A),
        "st.B": reviewerCell(st.reviewers.B),
        "st.lastEvent": st.lastEvent ? (st.lastEvent.type === "REV" ? "Rev " + st.lastEvent.number : st.lastEvent.number) : null,
        "st.lastDate": st.lastEvent ? st.lastEvent.date : null,
        "st.finalDate": st.finalDate
      };
      cfs.forEach(function (f) { v[f.id] = nn(d.custom ? d.custom[f.id] : null); });
      return { docId: d.id, v: v, st: st };
    });
  }

  function isNum(v) { return typeof v === "number" ? isFinite(v) : (str(v).trim() !== "" && isFinite(Number(v))); }
  // Numbers compare numerically, everything else as text (ISO dates compare correctly as text).
  function cmpValue(a, b) {
    if (isNum(a) && isNum(b)) { var x = Number(a), y = Number(b); return x < y ? -1 : x > y ? 1 : 0; }
    var s = str(a), t = str(b);
    return s < t ? -1 : s > t ? 1 : 0;
  }
  function eqCi(a, b) { return str(a).toLowerCase() === str(b).toLowerCase(); }

  function test(v, f) {
    switch (f.op) {
      case "eq": return eqCi(v, f.value);
      case "neq": return !eqCi(v, f.value);
      case "contains": return !blank(v) && str(v).toLowerCase().indexOf(str(f.value).toLowerCase()) >= 0;
      case "in": return (f.value || []).some(function (x) { return eqCi(v, x); });
      case "empty": return blank(v);
      case "notEmpty": return !blank(v);
      case "gte": return !blank(v) && cmpValue(v, f.value) >= 0;
      case "lte": return !blank(v) && cmpValue(v, f.value) <= 0;
      default: throw err("BAD_OP", "Unknown filter operator '" + f.op + "'");
    }
  }

  function filter(rowList, filters, search) {
    var fs = filters || [];
    var q = str(search).trim().toLowerCase();
    return rowList.filter(function (r) {
      for (var i = 0; i < fs.length; i++) if (!test(r.v[fs[i].key], fs[i])) return false;
      if (!q) return true;
      for (var k in r.v) if (!blank(r.v[k]) && String(r.v[k]).toLowerCase().indexOf(q) >= 0) return true;
      return false;
    });
  }

  function compareNatural(a, b) {
    if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
    return util.naturalCompare(a, b);
  }

  // Stable sort; blanks always last regardless of direction.
  function sort(rowList, key, dir) {
    var sign = dir === "desc" ? -1 : 1;
    return rowList.map(function (r, i) { return { r: r, i: i }; }).sort(function (a, b) {
      var x = a.r.v[key], y = b.r.v[key];
      var bx = blank(x), by = blank(y);
      if (bx || by) return bx && by ? a.i - b.i : bx ? 1 : -1;
      return sign * compareNatural(x, y) || a.i - b.i;
    }).map(function (o) { return o.r; });
  }

  // Nested groups, at most 4 levels. Inner nodes have children; leaf nodes have rows.
  function group(rowList, keys) {
    keys = keys || [];
    if (keys.length > MAX_GROUP) throw err("GROUP_LIMIT", "At most " + MAX_GROUP + " grouping levels");
    if (!keys.length) return [];
    function level(list, depth) {
      var k = keys[depth], buckets = new Map();
      list.forEach(function (r) {
        var v = r.v[k], id = blank(v) ? "\u0000blank" : String(v);
        if (!buckets.has(id)) buckets.set(id, { value: blank(v) ? null : v, rows: [] });
        buckets.get(id).rows.push(r);
      });
      var nodes = Array.from(buckets.values()).sort(function (a, b) {
        if (a.value === null || b.value === null) return a.value === null ? (b.value === null ? 0 : 1) : -1;
        return compareNatural(a.value, b.value);
      });
      return nodes.map(function (b) {
        var node = { key: k, value: b.value, label: b.value === null ? "(blank)" : String(b.value), count: b.rows.length };
        if (depth + 1 < keys.length) node.children = level(b.rows, depth + 1);
        else node.rows = b.rows;
        return node;
      });
    }
    return level(rowList, 0);
  }

  function distinctValues(rowList, key) {
    var seen = Object.create(null), out = [];
    rowList.forEach(function (r) {
      var v = r.v[key];
      if (blank(v)) return;
      var s = String(v);
      if (!seen[s]) { seen[s] = true; out.push(s); }
    });
    return out.sort(util.naturalCompare);
  }

  EDMS.query = {
    MAX_GROUP: MAX_GROUP, stageLabel: stageLabel,
    fieldCatalog: fieldCatalog, rows: rows, filter: filter, sort: sort, group: group, distinctValues: distinctValues
  };
})(typeof window !== "undefined" ? window : globalThis);
