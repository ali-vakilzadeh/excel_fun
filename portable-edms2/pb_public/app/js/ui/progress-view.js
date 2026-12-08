// Summary, MDL progress, the monthly progress line and the last status changes (spec 12): the
// panels every dashboard shows below its own sections, over the documents the user reads (the
// server sends each user only what it may read). The data builders are pure; DOM is touched
// only inside the panel functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var NONE = "(none)";
  var HIDDEN_NOTE = "Monthly line hidden: too many documents";
  var BUDGET_MS = 2000;
  var MAX_MONTHS = 60;
  var STATES = [["AWAIT_ORIG", "Awaiting originator"], ["WITH_CTRL", "With controller"], ["UNDER_REVIEW", "Under review"],
    ["REVISE", "Revise"], ["CLOSED", "Closed"]];
  var BALL_RANK = ["Originator", "Controller", "A", "B", "A+B", ""];

  function nat(a, b) { return EDMS.util.naturalCompare(a, b); }
  function round1(x) { return Math.round(x * 10) / 10; }
  function blank(v) { return v == null || String(v).trim() === ""; }
  function reviewerName(db, k) { var r = db.settings.reviewers[k]; return (r && r.name) || k; }
  // Groups in natural order of their labels, '(none)' last.
  function byLabel(a, b) { return a.label === NONE ? 1 : b.label === NONE ? -1 : nat(a.label, b.label); }

  // ---- summary ----------------------------------------------------------------------------
  // summaryData(db, asOf, statuses?) -> {total, byState, byBall, byFinal}: each a list of {label, n}.
  function summaryData(db, asOf, statuses) {
    statuses = statuses || EDMS.status.all(db, asOf);
    var state = {}, ball = {}, fin = {}, total = 0;
    db.documents.forEach(function (d) {
      var s = statuses[d.id];
      if (!s) return;
      total++;
      state[s.state] = (state[s.state] || 0) + 1;
      ball[s.ball] = (ball[s.ball] || 0) + 1;
      var f = blank(d.targetFinal) ? NONE : d.targetFinal;
      fin[f] = (fin[f] || 0) + 1;
    });
    var byState = STATES.filter(function (x) { return state[x[0]]; }).map(function (x) { return { code: x[0], label: x[1], n: state[x[0]] }; });
    var ballKeys = Object.keys(ball).sort(function (a, b) {
      var ra = BALL_RANK.indexOf(a), rb = BALL_RANK.indexOf(b);
      return (ra < 0 ? 4.5 : ra) - (rb < 0 ? 4.5 : rb) || nat(a, b);
    });
    var byBall = ballKeys.map(function (k) {
      var label = k === "" ? "None (closed)" : k === "Originator" || k === "Controller" ? k
        : k.split("+").map(function (x) { return reviewerName(db, x); }).join(" + ");
      return { key: k, label: label, n: ball[k] };
    });
    var order = db.settings.lists.finalStatus || [];
    var byFinal = Object.keys(fin).map(function (k) { return { label: k, n: fin[k] }; }).sort(function (a, b) {
      var ia = order.indexOf(a.label), ib = order.indexOf(b.label);
      if (a.label === NONE || b.label === NONE) return byLabel(a, b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0 || ib >= 0) return ia >= 0 ? -1 : 1;
      return nat(a.label, b.label);
    });
    return { total: total, byState: byState, byBall: byBall, byFinal: byFinal };
  }

  // ---- progress ---------------------------------------------------------------------------
  // The fields a dashboard may group progress by: originator, class, final status, custom fields.
  function groupFields(db) {
    return [{ key: "originator", label: "Originator" }, { key: "docClass", label: "Class" }, { key: "targetFinal", label: "Final status" }]
      .concat((db.settings.customFields || []).map(function (cf) { return { key: "custom:" + cf.id, label: cf.label }; }));
  }
  function groupValue(db, d, key) {
    var v;
    if (key === "originator") v = d.originatorId ? EDMS.model.partyName(db, d.originatorId) : null;
    else if (key.indexOf("custom:") === 0) v = (d.custom || {})[key.slice(7)];
    else v = d[key];
    return blank(v) ? NONE : String(v);
  }

  // progressData(db, asOf, groupField?, statuses?) -> {overall, byVendor, byField}: overall as
  // progress.summarize gives it, plus docs; each group {label, docs, manHours, earned, pct,
  // missingManHours}. byField is null unless a field is chosen. One status pass for all groups.
  function progressData(db, asOf, groupField, statuses) {
    statuses = statuses || EDMS.status.all(db, asOf);
    var stages = EDMS.progress.stagesAll(db, asOf, statuses);
    var pctOf = {};
    function pct(code) { if (!(code in pctOf)) pctOf[code] = EDMS.progress.percent(db, code); return pctOf[code]; }
    var field = null;
    if (groupField) field = groupFields(db).filter(function (f) { return f.key === groupField; })[0] || null;
    var overall = { docs: 0, manHours: 0, earned: 0, pct: 0, missingManHours: 0 }, vend = {}, by = {};
    function tally(r, mh, earned) {
      r.docs++;
      if (mh == null) r.missingManHours++; else { r.manHours += mh; r.earned += earned; }
    }
    function add(map, label, mh, earned) {
      tally(map[label] = map[label] || { label: label, docs: 0, manHours: 0, earned: 0, pct: 0, missingManHours: 0 }, mh, earned);
    }
    db.documents.forEach(function (d) {
      if (!statuses[d.id]) return;
      var mh = typeof d.manHours === "number" && d.manHours > 0 ? d.manHours : null;
      var earned = mh == null ? 0 : mh * pct(stages[d.id]) / 100;
      tally(overall, mh, earned);
      add(vend, groupValue(db, d, "originator"), mh, earned);
      if (field) add(by, groupValue(db, d, field.key), mh, earned);
    });
    function done(r) { r.pct = r.manHours > 0 ? round1(r.earned / r.manHours * 100) : 0; return r; }
    function list(map) { return Object.keys(map).map(function (k) { return done(map[k]); }).sort(byLabel); }
    done(overall);
    return { overall: overall, byVendor: list(vend), byField: field ? { key: field.key, label: field.label, rows: list(by) } : null };
  }

  // ---- monthly line -------------------------------------------------------------------------
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function addMonths(ym, k) {
    var y = parseInt(ym.slice(0, 4), 10), m = parseInt(ym.slice(5, 7), 10) - 1 + k;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return y + "-" + pad2(m + 1);
  }
  // monthRange(db, asOf) -> [from, to]: the first month with a revision or a transmittal through
  // the as-of month, at most the last 60 months; null when nothing was ever issued.
  function monthRange(db, asOf) {
    var first = null;
    (db.revisions || []).concat(db.transmittals || []).forEach(function (r) {
      if (r.date && r.date <= asOf && (!first || r.date < first)) first = r.date;
    });
    if (!first) return null;
    var to = asOf.slice(0, 7), from = first.slice(0, 7), min = addMonths(to, -(MAX_MONTHS - 1));
    return [from < min ? min : from, to];
  }

  // monthlyData(db, from, to, opts?) -> {hidden: false, points: [{month, asOf, pct}]} or, once the
  // replay has taken more than opts.budgetMs (2 s), {hidden: true, note, ms}. opts.now: the clock.
  function monthlyData(db, from, to, opts) {
    opts = opts || {};
    var now = opts.now || function () { return Date.now(); };
    var budget = opts.budgetMs == null ? BUDGET_MS : opts.budgetMs;
    var start = now(), points = [], month = from;
    while (month <= to && points.length < 1200) {
      var y = parseInt(month.slice(0, 4), 10), m = parseInt(month.slice(5, 7), 10);
      var asOf = month + "-" + pad2(new Date(Date.UTC(y, m, 0)).getUTCDate());
      points.push({ month: month, asOf: asOf, pct: EDMS.progress.summarize(db, asOf).pct });
      var ms = now() - start;
      if (ms > budget) return { hidden: true, note: HIDDEN_NOTE, ms: ms };
      month = addMonths(month, 1);
    }
    return { hidden: false, points: points };
  }

  // monthlyCache() -> {get(db, version, asOf, opts?)}: one replay per db version and date; once a
  // replay was hidden for size, every later get answers hidden without replaying (for the session).
  function monthlyCache() {
    var key = null, value = null, hidden = null;
    return {
      get: function (db, version, asOf, opts) {
        if (hidden) return hidden;
        var k = String(version) + "|" + asOf;
        if (k === key && value) return value;
        var range = monthRange(db, asOf);
        value = range ? monthlyData(db, range[0], range[1], opts) : { hidden: false, points: [] };
        key = k;
        if (value.hidden) hidden = value;
        return value;
      }
    };
  }

  // ---- status changes -----------------------------------------------------------------------
  // statusRows(rows from GET /api/edms/status-changes) -> the last 50 as {date, docNo, from, to, by}.
  function statusRows(rows) {
    return (rows || []).slice(0, 50).map(function (r) {
      var det = r.details || {};
      return { date: String(r.at || "").slice(0, 10), docNo: r.docNo || "", from: det.from || "", to: det.to || "", by: r.username || "" };
    });
  }

  // ---- panels (DOM) -------------------------------------------------------------------------
  function h() { return ui.h.apply(null, arguments); }
  function countTable(caption, rows, chipFor) {
    return h("table", { class: "reg list dash-table count-table" },
      h("caption", null, caption),
      h("tbody", null, rows.map(function (r) {
        return h("tr", null, h("td", null, chipFor ? chipFor(r) : r.label), h("td", { class: "num" }, String(r.n)));
      })));
  }

  function summaryPanel(db, asOf, statuses) {
    var s = summaryData(db, asOf, statuses);
    var box = h("section", { class: "sec dash-sec", "data-section": "summary" },
      h("h2", null, "Summary ", h("span", { class: "dash-n" }, "(" + s.total + " document" + (s.total === 1 ? "" : "s") + ")")));
    if (!s.total) { box.appendChild(h("div", { class: "sub dash-empty" }, "No documents yet.")); return box; }
    box.appendChild(h("div", { class: "pv-grid" },
      countTable("By state", s.byState, function (r) { return h("span", { class: "state state-" + r.code }, r.label); }),
      countTable("Ball in court", s.byBall),
      countTable("By final status", s.byFinal)));
    return box;
  }

  function meter(pct) {
    return h("span", { class: "pv-meter", role: "img", "aria-label": pct + "%" },
      h("span", { class: "pv-meter-fill", style: { width: Math.max(0, Math.min(100, pct)) + "%" } }));
  }
  function groupTable(firstCol, rows) {
    return h("table", { class: "reg list dash-table pv-groups" },
      h("thead", null, h("tr", null, [firstCol, "Docs", "Man-hours", "Progress", ""].map(function (c, i) {
        return h("th", { scope: "col", class: i && i < 3 ? "num" : null }, c);
      }))),
      h("tbody", null, rows.map(function (r) {
        return h("tr", null, h("td", null, r.label), h("td", { class: "num" }, String(r.docs)),
          h("td", { class: "num" }, String(round1(r.manHours))), h("td", { class: "pv-bar" }, meter(r.pct)),
          h("td", { class: "num" }, r.pct + "%"));
      })));
  }
  // 12345.5 -> '12,345.5' (thousands separated, one decimal at most).
  function fmt(n) {
    var parts = String(round1(n)).split("."), int = parts[0], out = "";
    while (int.length > 3) { out = "," + int.slice(-3) + out; int = int.slice(0, -3); }
    return int + out + (parts[1] ? "." + parts[1] : "");
  }

  // groupField: the chosen field key (or null); onField(key) re-draws with another field.
  function progressPanel(db, asOf, groupField, onField, statuses) {
    var p = progressData(db, asOf, groupField, statuses), o = p.overall;
    var box = h("section", { class: "sec dash-sec", "data-section": "progress" }, h("h2", null, "MDL progress"));
    box.appendChild(h("div", { class: "pv-tile" },
      h("div", { class: "pv-hero", "data-pct": o.pct }, o.pct + "%"),
      h("div", { class: "sub" }, fmt(o.earned) + " of " + fmt(o.manHours) + " man-hours earned, " + o.docs + " document" + (o.docs === 1 ? "" : "s")),
      o.missingManHours ? h("div", { class: "sub pv-missing" }, o.missingManHours + " document" + (o.missingManHours === 1 ? " has" : "s have") + " no man-hours") : null));
    box.appendChild(h("h3", null, "By originator"));
    box.appendChild(groupTable("Originator", p.byVendor));
    var fields = groupFields(db).filter(function (f) { return f.key !== "originator"; });
    box.appendChild(h("h3", null, "By ",
      h("select", { class: "select", "aria-label": "Group progress by", onchange: function (e) { if (onField) onField(e.target.value || null); } },
        h("option", { value: "" }, "choose a field"),
        fields.map(function (f) { return h("option", { value: f.key, selected: f.key === groupField }, f.label); }))));
    if (p.byField) box.appendChild(groupTable(p.byField.label, p.byField.rows));
    return box;
  }

  // The line: months on x, 0-100 % on y; one series (no legend: the heading names it), a 2px line,
  // 8px markers, hairline grid, the last value labelled, a hover crosshair and tooltip, a table view.
  var SVGNS = "http://www.w3.org/2000/svg";
  var C = { line: "#2370cd", grid: "#e7e7e7", axis: "#c2c2c2", ink: "#666666", surface: "#ffffff" };
  function s(tag, attrs, kids) {
    var el = g.document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, String(attrs[k])); });
    (kids || []).forEach(function (k) { if (k) el.appendChild(typeof k === "string" ? g.document.createTextNode(k) : k); });
    return el;
  }
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function monthLabel(ym) { return MONTHS[parseInt(ym.slice(5, 7), 10) - 1] + " " + ym.slice(2, 4); }

  function lineChart(points) {
    var W = 640, H = 220, L = 40, R = 48, T = 14, B = 28, pw = W - L - R, ph = H - T - B, n = points.length;
    var x = function (i) { return L + (n === 1 ? pw / 2 : i * pw / (n - 1)); };
    var y = function (v) { return T + ph - v / 100 * ph; };
    var kids = [];
    [0, 25, 50, 75, 100].forEach(function (v) {
      kids.push(s("line", { x1: L, x2: L + pw, y1: y(v), y2: y(v), stroke: v === 0 ? C.axis : C.grid, "stroke-width": 1 }));
      kids.push(s("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end", fill: C.ink, "font-size": 11 }, [v + "%"]));
    });
    var every = Math.max(1, Math.ceil(n / 8));
    points.forEach(function (p, i) {
      if (i % every === 0 || i === n - 1) {
        kids.push(s("text", { x: x(i), y: H - 8, "text-anchor": "middle", fill: C.ink, "font-size": 11 }, [monthLabel(p.month)]));
      }
    });
    var d = points.map(function (p, i) { return (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p.pct).toFixed(1); }).join(" ");
    kids.push(s("path", { d: d, fill: "none", stroke: C.line, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    points.forEach(function (p, i) {
      kids.push(s("circle", { cx: x(i), cy: y(p.pct), r: 4, fill: C.line, stroke: C.surface, "stroke-width": 2 }));
    });
    var last = points[n - 1];
    kids.push(s("text", { x: x(n - 1) + 8, y: y(last.pct) + 4, fill: "#1e2830", "font-size": 12, "font-weight": 600 }, [last.pct + "%"]));
    var cross = s("line", { x1: 0, x2: 0, y1: T, y2: T + ph, stroke: C.axis, "stroke-width": 1, visibility: "hidden" });
    kids.push(cross);
    var svg = s("svg", { viewBox: "0 0 " + W + " " + H, class: "pv-line", role: "img",
      "aria-label": "MDL progress by month, " + monthLabel(points[0].month) + " to " + monthLabel(last.month) + ": " + last.pct + "% at the end" }, kids);
    var tip = h("div", { class: "pv-tip", hidden: true });
    var wrap = h("div", { class: "pv-chart" }, svg, tip);
    // Hit targets: one column per month, wider than the marker.
    points.forEach(function (p, i) {
      var half = n === 1 ? pw / 2 : pw / (n - 1) / 2;
      var hit = s("rect", { x: x(i) - half, y: T, width: half * 2, height: ph, fill: "transparent", "data-month": p.month });
      hit.addEventListener("mouseenter", function () {
        cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
        tip.textContent = monthLabel(p.month) + ": " + p.pct + "%";
        tip.hidden = false;
        tip.style.left = (x(i) / W * 100) + "%";
        tip.style.top = (y(p.pct) / H * 100) + "%";
      });
      hit.addEventListener("mouseleave", function () { cross.setAttribute("visibility", "hidden"); tip.hidden = true; });
      svg.appendChild(hit);
    });
    return wrap;
  }

  // monthlyLine(db, from, to, data?) -> the section; data: a monthlyData result already computed.
  function monthlyLine(db, from, to, data) {
    var box = h("section", { class: "sec dash-sec", "data-section": "monthly" }, h("h2", null, "MDL progress by month"));
    data = data || (from && to ? monthlyData(db, from, to) : null);
    if (!data || (!data.hidden && !data.points.length)) { box.appendChild(h("div", { class: "sub dash-empty" }, "Nothing issued yet.")); return box; }
    if (data.hidden) { box.appendChild(h("div", { class: "sub pv-hidden" }, data.note)); return box; }
    box.appendChild(lineChart(data.points));
    box.appendChild(h("details", { class: "pv-table" }, h("summary", null, "Show as table"),
      h("table", { class: "reg list dash-table" },
        h("thead", null, h("tr", null, h("th", { scope: "col" }, "Month"), h("th", { scope: "col", class: "num" }, "Progress"))),
        h("tbody", null, data.points.map(function (p) { return h("tr", null, h("td", null, p.month), h("td", { class: "num" }, p.pct + "%")); })))));
    return box;
  }

  // rows: statusRows(...) or null while loading; error: a message when the list could not be read.
  function statusChangesPanel(rows, error) {
    var box = h("section", { class: "sec dash-sec", "data-section": "statusChanges" },
      h("h2", null, "Last status changes ", h("span", { class: "dash-n" }, rows ? "(" + rows.length + ")" : "")));
    if (error) { box.appendChild(h("div", { class: "sub dash-empty" }, error)); return box; }
    if (!rows) { box.appendChild(h("div", { class: "sub dash-empty" }, "Loading...")); return box; }
    if (!rows.length) { box.appendChild(h("div", { class: "sub dash-empty" }, "No status changes yet.")); return box; }
    box.appendChild(h("div", { class: "dash-wrap" }, h("table", { class: "reg list dash-table" },
      h("thead", null, h("tr", null, ["Date", "Doc No", "From", "To", "By"].map(function (c) { return h("th", { scope: "col" }, c); }))),
      h("tbody", null, rows.map(function (r) {
        return h("tr", null, h("td", null, r.date), h("td", null, r.docNo), h("td", null, r.from), h("td", null, r.to), h("td", null, r.by));
      })))));
    return box;
  }

  ui.progressView = {
    HIDDEN_NOTE: HIDDEN_NOTE, summaryData: summaryData, progressData: progressData, groupFields: groupFields,
    monthRange: monthRange, monthlyData: monthlyData, monthlyCache: monthlyCache, statusRows: statusRows,
    summaryPanel: summaryPanel, progressPanel: progressPanel, monthlyLine: monthlyLine, statusChangesPanel: statusChangesPanel
  };
})(typeof window !== "undefined" ? window : globalThis);
