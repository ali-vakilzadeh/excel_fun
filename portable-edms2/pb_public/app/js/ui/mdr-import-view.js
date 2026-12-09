// Import tab, "MDR with history" mode: one row per submission becomes documents, revisions,
// transmittals and comment sheets. Steps: file -> columns -> values -> defaults -> dry run and Import.
// The planner (io/mdr-import.js) does the work; this file only edits its profile and shows its
// dry run. State lives in the module, so the view refresh after the import keeps the result panel.
// DOM is touched only inside functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var TAB = String.fromCharCode(9);
  var LABELS = {
    "skip": "Skip this column",
    "doc.docNo": "Doc No", "doc.title": "Title", "doc.originator": "Originator", "doc.docClass": "Class (VD/DD)",
    "doc.targetFinal": "Final status", "doc.manHours": "Man-hours", "doc.newField": "New custom field",
    "sub.trInNumber": "Incoming TR number", "sub.trInDate": "Incoming TR date (receipt)", "sub.rev": "Revision",
    "sub.revDate": "Revision date", "sub.purpose": "Issue purpose", "sub.note": "Add to revision note",
    "sub.fileStatus": "File status (Open/Closed)",
    "a.sentDate": "Sent to reviewer A (date)", "a.result": "Reviewer A result", "a.date": "Reviewer A return date",
    "a.note": "Reviewer A note",
    "b.letterNo": "Letter to reviewer B (number)", "b.letterDate": "Letter to reviewer B (date)", "b.result": "Reviewer B result",
    "b.date": "Reviewer B reply date", "b.note": "Reviewer B note",
    "fwd.date": "Returned to the originator (date)"
  };
  var GROUPS = [
    { group: "Document", prefix: "doc." }, { group: "Submission", prefix: "sub." }, { group: "Reviewer A", prefix: "a." },
    { group: "Reviewer B", prefix: "b." }, { group: "Forward", prefix: "fwd." }, { group: "Skip", prefix: "skip" }
  ];
  var REPORT_HEAD = ["Row", "Doc No", "What", "Column", "Original", "Imported as", "Reason"];
  var COUNT_LABELS = [
    ["documents", "documents"], ["updates", "documents updated"], ["revisions", "revisions"], ["trIn", "incoming TR"],
    ["returnsA", "returns from A"], ["returnsB", "replies from B"], ["trOut", "outgoing TR"], ["misfits", "** values"],
    ["guessedYears", "guessed years"], ["merged", "merged duplicates"], ["leftOut", "rows left out"],
    ["statusAgree", "file statuses agree"], ["statusDiffer", "file statuses differ"]
  ];
  var MAX_REPORT_SHOWN = 30;

  function fail(code, msg) { var e = new Error(msg); e.code = code; return e; }
  function MI() { return EDMS.mdrImport; }

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  function distinctValues(rows, col, target) { return MI().valuesOf(rows, col, target); }

  function reportCsv(report) {
    return EDMS.csv.stringify([REPORT_HEAD].concat((report || []).map(function (r) {
      return [String(r.row == null ? "" : r.row), r.docNo || "", r.what || "", r.column || "", r.original || "", r.importedAs || "", r.reason || ""];
    })));
  }

  function profileToJson(p) { return JSON.stringify(p, null, 2); }

  function profileFromJson(text) {
    var p;
    try { p = JSON.parse(String(text)); } catch (e) { throw fail("BAD_VALUE", "This is not a settings file (the JSON cannot be read)"); }
    if (!p || typeof p !== "object" || Array.isArray(p) || !Array.isArray(p.columns)) throw fail("BAD_VALUE", "This is not an MDR migration settings file");
    ["dateOrder", "values", "revPurpose"].forEach(function (k) { if (!p[k] || typeof p[k] !== "object") p[k] = {}; });
    if (!Array.isArray(p.addResults)) p.addResults = [];
    if (!Array.isArray(p.resultRank)) p.resultRank = [];
    if (!p.defaults || typeof p.defaults !== "object") p.defaults = {};
    if (!p.defaults.fallback || typeof p.defaults.fallback !== "object") p.defaults.fallback = {};
    return p;
  }

  function targetGroups(db) {
    var cf = db.settings.customFields.map(function (f) { return { value: "doc.cf:" + f.id, label: "Field: " + f.label }; });
    return GROUPS.map(function (G) {
      var opts = MI().TARGETS.filter(function (t) { return G.prefix === "skip" ? t === "skip" : t.indexOf(G.prefix) === 0; })
        .map(function (t) { return { value: t, label: LABELS[t] || t }; });
      if (G.prefix === "doc.") opts = opts.concat(cf);
      return { group: G.group, options: opts };
    });
  }

  // ---- UI -----------------------------------------------------------------------------------
  var S = { name: "", bytes: null, encoding: "auto", delimiter: "auto", table: null, readError: "", profile: null,
    dry: null, dryKey: "", running: false, result: null, importError: null, container: null };

  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function IV() { return ui.importView; }
  function rows() { return S.table ? S.table.rows : []; }
  function changed() { S.dry = null; S.importError = null; }

  function originators(db) {
    var a = db.settings.reviewers.A.partyId;
    return db.settings.parties.filter(function (p) { return p.kind === "originator" || p.id === a; });
  }

  function reread() {
    S.readError = ""; S.table = null; S.profile = null; changed();
    if (!S.bytes) return;
    try { S.table = IV().readTable(S.bytes, S.encoding, S.delimiter); } catch (e) { S.readError = (e && e.message) || String(e); return; }
    var db = st().db;
    S.profile = MI().suggest(db, S.table.rows);
    var o = originators(db);
    if (o.length === 1) S.profile.defaults.originatorId = o[0].id;
  }

  function loadBytes(bytes, name) {
    S.name = name || ""; S.bytes = bytes; S.result = null;
    reread();
  }

  function repaint() { if (S.container) render(S.container); }

  function sel(list, value, attrs) {
    return h("select", Object.assign({ class: "select" }, attrs), list.map(function (o) {
      return h("option", { value: o.value, selected: o.value === value }, o.label);
    }));
  }

  function step1() {
    var file = h("input", { type: "file", accept: ".csv,.txt", "aria-label": "CSV file", id: "mdr-file", onchange: function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      var reader = new g.FileReader();
      reader.onload = function () { loadBytes(new Uint8Array(reader.result), f.name); repaint(); };
      reader.onerror = function () { ui.toast("Could not read " + f.name + ".", "error"); };
      reader.readAsArrayBuffer(f);
    } });
    var found = S.table && S.delimiter === "auto" ? " (found " + (S.table.delimiter === TAB ? "Tab" : S.table.delimiter) + ")" : "";
    var box = h("section", { class: "sec" }, h("h2", null, "1. File"),
      h("p", { class: "sub" }, "Save the MDR from Excel as CSV (or Unicode Text): one row per submission. Every document, revision, transmittal and review in it is created; the project must have no history yet."),
      h("div", { class: "toolbar-row" }, file, S.name ? h("span", null, "Loaded: ", h("strong", null, S.name)) : null,
        h("label", { class: "tb-label" }, "Encoding"),
        sel(IV().ENCODINGS, S.encoding, { id: "mdr-encoding", "aria-label": "Encoding", onchange: function (e) { S.encoding = e.target.value; reread(); repaint(); } }),
        h("label", { class: "tb-label" }, "Delimiter"),
        sel(IV().DELIMITERS.map(function (d) { return d.value === "auto" ? { value: "auto", label: "Auto" + found } : d; }), S.delimiter,
          { id: "mdr-delimiter", "aria-label": "Delimiter", onchange: function (e) { S.delimiter = e.target.value; reread(); repaint(); } })));
    if (S.readError) box.appendChild(h("div", { class: "form-error", role: "alert" }, S.readError));
    if (S.table) {
      var width = rows().reduce(function (m, r) { return Math.max(m, r.length); }, 0);
      box.appendChild(h("p", { class: "sub", id: "mdr-rows", "data-count": Math.max(0, rows().length - 1) },
        Math.max(0, rows().length - 1) + " rows, " + width + " columns"));
    }
    return box;
  }

  function sample(c) {
    var R = rows();
    for (var i = 1; i < R.length; i++) { var v = String(R[i][c] == null ? "" : R[i][c]).trim(); if (v) return v; }
    return "";
  }

  function step2() {
    var db = st().db, H = rows()[0] || [], P = S.profile, groups = targetGroups(db);
    return h("section", { class: "sec" }, h("h2", null, "2. Columns"),
      h("table", { class: "reg mapping", id: "mdr-mapping" },
        h("thead", null, h("tr", null, h("th", null, "Column"), h("th", null, "Sample"), h("th", null, "Maps to"))),
        h("tbody", null, H.map(function (hd, c) {
          var cur = P.columns[c] || "skip";
          var select = h("select", { class: "select", "data-col": c, "aria-label": "Column " + (hd || c + 1) + " maps to", onchange: function (e) {
            P.columns[c] = e.target.value;
            MI().fill(db, rows(), P);
            changed(); repaint();
          } }, groups.map(function (G) {
            return h("optgroup", { label: G.group }, G.options.map(function (o) { return h("option", { value: o.value, selected: o.value === cur }, o.label); }));
          }));
          return h("tr", null, h("td", null, hd || h("em", null, "(no header)")), h("td", { class: "sub", title: sample(c) }, sample(c)), h("td", null, select));
        }))));
  }

  function valueChoices(db, t) {
    var P = S.profile, L = db.settings.lists, out;
    if (t === "a.result" || t === "b.result") {
      out = L.reviewResult.concat(P.addResults).map(function (r) { return { value: r.code, label: r.code + " - " + r.label }; });
      out.push({ value: "", label: "(no result yet)" });
    } else if (t === "sub.purpose") out = L.issuePurpose.map(function (x) { return { value: x, label: x }; }).concat([{ value: "", label: "(none)" }]);
    else if (t === "doc.targetFinal") out = L.finalStatus.map(function (x) { return { value: x, label: x }; }).concat([{ value: "", label: "(none)" }]);
    else out = [{ value: "open", label: "Open" }, { value: "closed", label: "Closed" }, { value: "", label: "(ignore)" }];
    return out.concat([{ value: "**", label: "** keep as misfit" }]);
  }

  function valueTable(db, t, c) {
    var m = S.profile.values[t] = S.profile.values[t] || {};
    var list = distinctValues(rows(), c, t), choices = valueChoices(db, t);
    return h("div", { class: "mdr-values", "data-target": t },
      h("h3", null, LABELS[t] + " (column " + (rows()[0][c] || c + 1) + ")"),
      h("table", { class: "reg" }, h("tbody", null, list.map(function (x) {
        return h("tr", null, h("td", null, x.value), h("td", { class: "sub" }, x.count + "x"),
          h("td", null, sel(choices, m[x.value] === undefined ? "**" : m[x.value], { "data-value": x.value, "aria-label": LABELS[t] + " " + x.value, onchange: function (e) {
            m[x.value] = e.target.value; changed(); repaint();
          } })));
      }))));
  }

  function addResultsBox(db) {
    var P = S.profile;
    var code = h("input", { type: "text", class: "input", id: "mdr-add-code", placeholder: "Code", size: 5 });
    var label = h("input", { type: "text", class: "input", id: "mdr-add-label", placeholder: "Label" });
    var approves = h("input", { type: "checkbox", id: "mdr-add-approves" });
    return h("div", { class: "mdr-add-results" },
      h("h3", null, "Add codes to the review-result list"),
      h("p", { class: "sub" }, "Keep the file's own codes (for example A to E) as new review results of this project. Tick the codes that count as approving."),
      P.addResults.length ? h("ul", null, P.addResults.map(function (r, i) {
        return h("li", null, h("strong", null, r.code), " " + r.label + (r.approves ? " (approves)" : ""), " ",
          h("button", { type: "button", class: "btn-link", onclick: function () {
            P.addResults.splice(i, 1);
            P.resultRank = P.resultRank.filter(function (x) { return x !== r.code; });
            changed(); repaint();
          } }, "Remove"));
      })) : null,
      h("div", { class: "toolbar-row" }, code, label, h("label", null, approves, " approves"),
        h("button", { type: "button", class: "btn btn-small", id: "mdr-add-go", onclick: function () {
          var c = code.value.trim();
          if (!c) { ui.toast("Type a code first.", "error"); return; }
          var r = { code: c, label: label.value.trim() || c, approves: !!approves.checked };
          P.addResults.push(r);
          if (r.approves) P.resultRank.push(c); else P.resultRank.unshift(c);
          changed(); repaint();
        } }, "Add")));
  }

  function rankBox() {
    var P = S.profile;
    function move(i, d) {
      var j = i + d; if (j < 0 || j >= P.resultRank.length) return;
      var x = P.resultRank[i]; P.resultRank[i] = P.resultRank[j]; P.resultRank[j] = x;
      changed(); repaint();
    }
    return h("div", { class: "mdr-rank" }, h("h3", null, "Review results, worst first"),
      h("p", { class: "sub" }, "When one cell holds several results, the worst one is kept."),
      h("ol", { id: "mdr-rank" }, P.resultRank.map(function (code, i) {
        return h("li", null, code, " ",
          h("button", { type: "button", class: "btn-link", "aria-label": "Move " + code + " up", disabled: i === 0, onclick: function () { move(i, -1); } }, "Up"), " ",
          h("button", { type: "button", class: "btn-link", "aria-label": "Move " + code + " down", disabled: i === P.resultRank.length - 1, onclick: function () { move(i, 1); } }, "Down"));
      })));
  }

  function step3() {
    var db = st().db, P = S.profile, box = h("section", { class: "sec" }, h("h2", null, "3. Values"));
    var any = false;
    P.columns.forEach(function (t, c) {
      if (MI().VALUE_TARGETS.indexOf(t) >= 0) { any = true; box.appendChild(valueTable(db, t, c)); }
    });
    var dates = P.columns.map(function (t, c) { return { t: t, c: c }; }).filter(function (x) { return MI().DATE_TARGETS.indexOf(x.t) >= 0; });
    if (dates.length) {
      box.appendChild(h("h3", null, "Dates"));
      box.appendChild(h("table", { class: "reg", id: "mdr-dates" }, h("tbody", null, dates.map(function (x) {
        return h("tr", null, h("td", null, rows()[0][x.c] || "Column " + (x.c + 1)), h("td", { class: "sub" }, "found " + sample(x.c)),
          h("td", null, sel([{ value: "dmy", label: "Day first" }, { value: "mdy", label: "Month first" }], P.dateOrder[x.c] === "mdy" ? "mdy" : "dmy",
            { "aria-label": "Date order of " + (rows()[0][x.c] || x.c + 1), onchange: function (e) { P.dateOrder[x.c] = e.target.value; changed(); repaint(); } })));
      }))));
    }
    var revs = Object.keys(P.revPurpose).sort();
    if (revs.length) {
      var purposes = db.settings.lists.issuePurpose.map(function (x) { return { value: x, label: x }; }).concat([{ value: "", label: "(none)" }]);
      box.appendChild(h("h3", null, "Revision code to issue purpose"));
      box.appendChild(h("table", { class: "reg", id: "mdr-rev-purpose" }, h("tbody", null, revs.map(function (r) {
        return h("tr", null, h("td", null, r), h("td", null, sel(purposes, P.revPurpose[r] || "", { "aria-label": "Purpose of revision " + r, onchange: function (e) {
          P.revPurpose[r] = e.target.value; changed(); repaint();
        } })));
      }))));
    }
    if (P.columns.indexOf("a.result") >= 0 || P.columns.indexOf("b.result") >= 0) {
      any = true;
      box.appendChild(addResultsBox(db));
      box.appendChild(rankBox());
    }
    if (!any && !dates.length && !revs.length) box.appendChild(h("p", { class: "sub" }, "No column needs its values translated."));
    return box;
  }

  function step4() {
    var db = st().db, P = S.profile, D = P.defaults, L = db.settings.lists;
    var origs = [{ value: "", label: "Choose…" }].concat(originators(db).map(function (p) { return { value: p.id, label: p.name }; }));
    var fbChoices = [{ value: "skip", label: "leave blank" }, { value: "receipt", label: "the receipt date" }]
      .concat(MI().DATE_TARGETS.filter(function (t) { return t !== "fwd.date"; }).map(function (t) { return { value: t, label: LABELS[t] }; }));
    function set(k) { return function (e) { D[k] = e.target.value || (k === "originatorId" ? null : ""); changed(); repaint(); }; }
    return h("section", { class: "sec" }, h("h2", null, "4. Defaults"),
      h("div", { class: "toolbar-row" },
        h("label", { class: "tb-label" }, "Originator"), sel(origs, D.originatorId || "", { id: "mdr-originator", "aria-label": "Default originator", onchange: set("originatorId") }),
        h("label", { class: "tb-label" }, "Class"), sel([{ value: "", label: "(none)" }, { value: "VD", label: "VD" }, { value: "DD", label: "DD" }], D.docClass || "",
          { id: "mdr-class", "aria-label": "Default class", onchange: set("docClass") }),
        h("label", { class: "tb-label" }, "Final"), sel([{ value: "", label: "(none)" }].concat(L.finalStatus.map(function (x) { return { value: x, label: x }; })), D.targetFinal || "",
          { id: "mdr-final", "aria-label": "Default final status", onchange: set("targetFinal") })),
      D.originatorId ? null : h("p", { class: "inline-error" }, "Choose the originator used where a row names none (required)."),
      h("h3", null, "When a date is blank or unreadable, use"),
      h("table", { class: "reg", id: "mdr-fallbacks" }, h("tbody", null, Object.keys(MI().FALLBACK).map(function (t) {
        var cur = D.fallback[t] || MI().FALLBACK[t];
        return h("tr", null, h("td", null, LABELS[t]), h("td", null, sel(fbChoices.filter(function (o) { return o.value !== t && !(t === "sub.trInDate" && o.value === "receipt"); }), cur,
          { "aria-label": "Fallback for " + LABELS[t], onchange: function (e) { D.fallback[t] = e.target.value; changed(); repaint(); } })));
      }))),
      h("label", null, h("input", { type: "checkbox", id: "mdr-sent-to-a", checked: D.sentToA !== false, onchange: function (e) { D.sentToA = !!e.target.checked; changed(); repaint(); } }),
        " Create \"sent to A\" transmittals"));
  }

  function countsText(c) {
    return COUNT_LABELS.filter(function (x) { return c[x[0]] !== undefined && (c[x[0]] || ["documents", "revisions"].indexOf(x[0]) >= 0); })
      .map(function (x) { return c[x[0]] + " " + x[1]; }).join(" · ");
  }

  function reportDownload(report, id) {
    return h("button", { type: "button", class: "btn btn-small", id: id, onclick: function () {
      ui.download((S.name || "mdr").replace(/[.][^.]*$/, "") + "_import_report.csv", reportCsv(report), "text/csv;charset=utf-8");
    } }, "Download report (CSV)");
  }

  function loadSettings(e) {
    var f = e.target.files && e.target.files[0];
    if (!f) return;
    var reader = new g.FileReader();
    reader.onload = function () {
      try { S.profile = MI().fill(st().db, rows(), profileFromJson(reader.result)); changed(); ui.toast("Settings loaded from " + f.name + ".", "info"); }
      catch (er) { ui.toast(er.message, "error"); }
      repaint();
    };
    reader.readAsText(f);
  }

  function dryRun() {
    var key = profileToJson(S.profile);
    S.dry = MI().plan(st().db, rows(), JSON.parse(key), { today: st().today });
    S.dryKey = key; S.importError = null;
    repaint();
  }

  function runImport() {
    if (S.running) return;
    S.running = true; S.importError = null; repaint();
    var p;
    try { p = EDMS.app.call("importMdr", { rows: rows(), profile: JSON.parse(S.dryKey) }); }
    catch (e) { S.running = false; S.importError = [friendly(e)]; repaint(); return; }
    p.then(function (res) {
      S.running = false; S.result = res; S.dry = null;
      ui.toast("MDR imported. Snapshot taken first: " + (res && res.snapshot) + ".", "info");
      repaint();
    }, function (e) {
      S.running = false;
      S.importError = e && Array.isArray(e.fatal) && e.fatal.length ? e.fatal : [friendly(e)];
      repaint();
    });
  }

  function friendly(e) { return ui.docPanel && ui.docPanel.friendlyError ? ui.docPanel.friendlyError(e) : String((e && e.message) || e); }

  function errorList(list, id) {
    return h("ul", { class: "import-errors", id: id, role: "alert" }, list.map(function (x) { return h("li", null, x); }));
  }

  function step5() {
    var box = h("section", { class: "sec", id: "mdr-step5" }, h("h2", null, "5. Dry run and import"));
    var stale = S.dry && S.dryKey !== profileToJson(S.profile);
    box.appendChild(h("div", { class: "toolbar-row" },
      h("button", { type: "button", class: "btn", id: "mdr-dry", disabled: S.running, onclick: dryRun }, "Dry run"),
      h("button", { type: "button", class: "btn btn-small", id: "mdr-save", onclick: function () {
        ui.download((S.name || "mdr").replace(/[.][^.]*$/, "") + "_settings.json", profileToJson(S.profile), "application/json");
      } }, "Save settings…"),
      h("label", { class: "btn btn-small" }, "Load settings…",
        h("input", { type: "file", accept: ".json", id: "mdr-load", style: { display: "none" }, onchange: loadSettings }))));
    if (S.dry) {
      var d = S.dry;
      if (d.fatal.length) box.appendChild(errorList(d.fatal, "mdr-fatal"));
      else {
        box.appendChild(h("p", { id: "mdr-counts", "data-documents": d.counts.documents, "data-revisions": d.counts.revisions,
          "data-misfits": d.counts.misfits, "data-report": d.report.length }, countsText(d.counts)));
        if (d.report.length) {
          box.appendChild(h("ul", { class: "import-errors" }, d.report.slice(0, MAX_REPORT_SHOWN).map(function (r) {
            return h("li", null, "Row " + r.row + (r.docNo ? " " + r.docNo : "") + ": " + r.what + (r.column ? " in " + r.column : "") + (r.original ? ' "' + r.original + '"' : "") + (r.reason ? " - " + r.reason : ""));
          }), d.report.length > MAX_REPORT_SHOWN ? h("li", null, "… and " + (d.report.length - MAX_REPORT_SHOWN) + " more in the report") : null));
          box.appendChild(reportDownload(d.report, "mdr-report"));
        }
      }
      if (stale) box.appendChild(h("p", { class: "inline-error" }, "The settings changed since this dry run. Run it again before importing."));
      box.appendChild(h("div", { class: "panel-actions" },
        h("button", { type: "button", class: "btn btn-primary", id: "mdr-go", disabled: S.running || stale || d.fatal.length > 0, onclick: runImport },
          S.running ? "Importing…" : "Import"),
        h("span", { class: "sub" }, "A snapshot of the project is taken first.")));
    }
    if (S.importError) box.appendChild(errorList(S.importError, "mdr-import-error"));
    return box;
  }

  function resultPanel() {
    var r = S.result;
    return h("section", { class: "sec import-result", id: "mdr-result", "data-snapshot": r.snapshot || "" },
      h("h2", null, "MDR imported"),
      h("p", null, countsText(r.counts || {})),
      h("p", null, "Snapshot taken before the import: ", h("strong", { id: "mdr-snapshot" }, r.snapshot || "")),
      (r.report || []).length ? reportDownload(r.report, "mdr-result-report") : null);
  }

  function render(container) {
    S.container = container;
    ui.clear(container);
    var scroll = h("div", { class: "view-scroll" });
    container.appendChild(h("div", { class: "toolbar", role: "toolbar", "aria-label": "Import tools" },
      IV().modeSwitch(container),
      S.bytes && !S.running ? h("button", { type: "button", class: "btn btn-small", onclick: function () {
        S.name = ""; S.bytes = null; S.table = null; S.profile = null; S.result = null; S.readError = ""; changed();
        render(container);
      } }, "Start over") : null));
    container.appendChild(scroll);
    if (S.result) { scroll.appendChild(resultPanel()); return; }
    scroll.appendChild(step1());
    if (!S.table || !S.profile || !rows().length) return;
    scroll.appendChild(step2());
    scroll.appendChild(step3());
    scroll.appendChild(step4());
    scroll.appendChild(step5());
  }

  ui.mdrImport = {
    LABELS: LABELS,
    distinctValues: distinctValues, reportCsv: reportCsv, profileToJson: profileToJson, profileFromJson: profileFromJson,
    targetGroups: targetGroups,
    loadBytes: loadBytes, render: render, state: function () { return S; }
  };
})(typeof window !== "undefined" ? window : globalThis);
