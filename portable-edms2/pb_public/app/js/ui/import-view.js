// Import tab (the DCC's): two modes. Plain MDL (one row per document, until the MDL is imported once):
// CSV -> encoding and delimiter -> column mapping -> preview -> apply. MDR with history (one row per
// submission, while the project has no revisions or transmittals): ui/mdr-import-view.js.
// Step 1 reads the file as bytes, so a different encoding can be chosen and the preview redone
// without reading the file again. The wizard's state lives in this module, so the view refresh
// after an import shows the same file, mapping and the import's result.
// DOM is touched only inside functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var TAB = String.fromCharCode(9);
  var ENCODINGS = [
    { value: "auto", label: "Auto (UTF-8, else Windows-1252)" },
    { value: "utf-8", label: "UTF-8" },
    { value: "windows-1252", label: "Windows-1252 (Western)" },
    { value: "windows-1256", label: "Windows-1256 (Arabic, Persian)" },
    { value: "windows-1251", label: "Windows-1251 (Cyrillic)" },
    { value: "utf-16le", label: "UTF-16LE (Excel 'Unicode Text')" }
  ];
  var DELIMITERS = [
    { value: "auto", label: "Auto" }, { value: ",", label: "Comma ," }, { value: ";", label: "Semicolon ;" }, { value: TAB, label: "Tab" }
  ];
  var BUILTIN_LABELS = { docNo: "Doc No", title: "Title", originator: "Originator", docClass: "Class (VD/DD)", targetFinal: "Final status" };
  var PREVIEW_ROWS = 10;
  var MAX_ERRORS_SHOWN = 50;

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  function readTable(bytes, encoding, delimiter) {
    var text = EDMS.csv.decode(bytes, encoding || "auto");
    var d = !delimiter || delimiter === "auto" ? EDMS.csv.sniffDelimiter(text) : delimiter;
    return { text: text, delimiter: d, rows: EDMS.csv.parse(text, d) };
  }

  // Header texts that occur more than once (exactly; blank headers are ignored).
  function duplicateHeaders(headers) {
    var seen = Object.create(null), out = [];
    (headers || []).forEach(function (hd) {
      var k = String(hd == null ? "" : hd);
      if (!k.trim()) return;
      seen[k] = (seen[k] || 0) + 1;
      if (seen[k] === 2) out.push(k);
    });
    return out;
  }

  function targetOptions(db) {
    var out = Object.keys(BUILTIN_LABELS).map(function (k) { return { value: k, label: BUILTIN_LABELS[k], group: "Document" }; });
    db.settings.customFields.forEach(function (f) { out.push({ value: f.id, label: f.label, group: "Custom fields" }); });
    out.push({ value: "new", label: "New custom field" });
    out.push({ value: "skip", label: "Skip this column" });
    return out;
  }

  // The rows the import refused, as CSV: Row, the original columns, Import error.
  function errorRowsCsv(rows, errors) {
    var head = ["Row"].concat(rows[0] || []).concat(["Import error"]);
    var width = (rows[0] || []).length;
    var out = [head];
    (errors || []).forEach(function (er) {
      var cells = (rows[er.row - 1] || []).slice(0, width);
      while (cells.length < width) cells.push("");
      out.push([String(er.row)].concat(cells).concat([er.msg]));
    });
    return EDMS.csv.stringify(out);
  }

  // The import modes the project still offers: 'mdl' until the MDL is imported, 'mdr' while the
  // project has no history (no revisions, no transmittals) and no MDR migration has run.
  function modes(db) {
    var s = (db && db.settings) || {}, out = [];
    if (!s.mdlImportedAt) out.push("mdl");
    if (!s.mdrImportedAt && !(db.revisions || []).length && !(db.transmittals || []).length) out.push("mdr");
    return out;
  }

  // ---- UI -----------------------------------------------------------------------------------
  var MODE_LABELS = { mdl: "Plain MDL (one row per document)", mdr: "MDR with history (one row per submission)" };
  var mode = null;
  var S = { name: "", bytes: null, encoding: "auto", delimiter: "auto", table: null, mapping: {}, readError: "", result: null };

  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }

  function reread() {
    S.readError = "";
    S.table = null;
    if (!S.bytes) return;
    try { S.table = readTable(S.bytes, S.encoding, S.delimiter); } catch (e) { S.readError = (e && e.message) || String(e); return; }
    var headers = S.table.rows[0] || [];
    var suggested = EDMS.importer.suggestMapping(st().db, headers);
    var next = {};
    headers.forEach(function (hd) { next[hd] = S.mapping[hd] !== undefined ? S.mapping[hd] : suggested[hd]; });
    S.mapping = next;
  }

  // Used by the file input, and by browser checks that pass bytes directly.
  function loadBytes(bytes, name) {
    S.name = name || "";
    S.bytes = bytes;
    S.mapping = {};
    S.result = null;
    reread();
  }

  function preview() {
    if (!S.table || !S.table.rows.length) return null;
    // The server's rules: an originator must already be a party (the sys admin adds them).
    return EDMS.importer.preview(st().db, S.table.rows, S.mapping, { createParties: false });
  }

  function sel(list, value, attrs) {
    return h("select", Object.assign({ class: "select" }, attrs), list.map(function (o) {
      return h("option", { value: o.value, selected: o.value === value }, o.label);
    }));
  }

  function errorList(errors) {
    var shown = errors.slice(0, MAX_ERRORS_SHOWN);
    return h("ul", { class: "import-errors" }, shown.map(function (er) { return h("li", null, "Row " + er.row + ": " + er.msg); }),
      errors.length > shown.length ? h("li", null, "… and " + (errors.length - shown.length) + " more") : null);
  }

  function errorDownload(errors) {
    var rowErrors = errors.filter(function (er) { return er.row > 1; });
    if (!rowErrors.length) return null;
    return h("button", { type: "button", class: "btn btn-small", id: "imp-errors-csv", onclick: function () {
      var base = (S.name || "import").replace(/[.][^.]*$/, "");
      ui.download(base + "_errors.csv", errorRowsCsv(S.table.rows, rowErrors), "text/csv;charset=utf-8");
    } }, "Download rows with errors (CSV)");
  }

  function summaryText(sum) {
    var parts = [sum.creates + " new " + (sum.creates === 1 ? "document" : "documents"), sum.updates + " to update"];
    if (sum.newFields.length) parts.push(sum.newFields.length + " new custom " + (sum.newFields.length === 1 ? "field" : "fields") + " (" + sum.newFields.join(", ") + ")");
    if (sum.newParties.length) parts.push(sum.newParties.length + " new " + (sum.newParties.length === 1 ? "originator" : "originators") + " (" + sum.newParties.join(", ") + ")");
    parts.push(sum.errors.length + (sum.errors.length === 1 ? " row with an error" : " rows with errors"));
    return parts.join(", ");
  }

  function step1(container) {
    var file = h("input", { type: "file", accept: ".csv,.txt", "aria-label": "CSV file", onchange: function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      var reader = new g.FileReader();
      reader.onload = function () { loadBytes(new Uint8Array(reader.result), f.name); render(container); };
      reader.onerror = function () { ui.toast("Could not read " + f.name + ".", "error"); };
      reader.readAsArrayBuffer(f);
    } });
    var found = S.table && S.delimiter === "auto" ? " (found " + (S.table.delimiter === TAB ? "Tab" : S.table.delimiter) + ")" : "";
    var box = h("section", { class: "sec" }, h("h2", null, "1. File"),
      h("p", { class: "sub" }, "Save the MDL from Excel as CSV (or Unicode Text). Rows are matched to documents by Doc No; blank cells never overwrite existing values."),
      h("div", { class: "toolbar-row" }, file, S.name ? h("span", { id: "imp-file" }, "Loaded: ", h("strong", null, S.name)) : null,
        h("label", { class: "tb-label" }, "Encoding"),
        sel(ENCODINGS, S.encoding, { id: "imp-encoding", "aria-label": "Encoding", onchange: function (e) { S.encoding = e.target.value; reread(); render(container); } }),
        h("label", { class: "tb-label" }, "Delimiter"),
        sel(DELIMITERS.map(function (d) { return d.value === "auto" ? { value: "auto", label: "Auto" + found } : d; }), S.delimiter,
          { id: "imp-delimiter", "aria-label": "Delimiter", onchange: function (e) { S.delimiter = e.target.value; reread(); render(container); } })));
    if (S.readError) box.appendChild(h("div", { class: "form-error", role: "alert" }, S.readError));
    if (S.table) {
      var rows = S.table.rows;
      var width = rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
      var body = rows.slice(1, 1 + PREVIEW_ROWS);
      box.appendChild(h("p", { class: "sub", id: "imp-rows", "data-count": Math.max(0, rows.length - 1) },
        Math.max(0, rows.length - 1) + " data rows, " + width + " columns. First " + body.length + ":"));
      var head = rows[0] || [];
      var cols = []; for (var i = 0; i < width; i++) cols.push(i);
      box.appendChild(h("div", { class: "table-scroll" }, h("table", { class: "reg preview", id: "imp-preview" },
        h("thead", null, h("tr", null, cols.map(function (c) { return h("th", null, head[c] || ""); }))),
        h("tbody", null, body.map(function (r) { return h("tr", null, cols.map(function (c) { return h("td", { title: r[c] || "" }, r[c] || ""); })); })))));
    }
    return box;
  }

  function step2(summaryBox) {
    var db = st().db, headers = S.table.rows[0] || [];
    var targets = targetOptions(db);
    var dups = duplicateHeaders(headers);
    var first = S.table.rows[1] || [];
    var box = h("section", { class: "sec" }, h("h2", null, "2. Columns"));
    if (dups.length) {
      box.appendChild(h("div", { class: "form-error", role: "alert", id: "imp-dups" },
        "These column headers appear more than once: " + dups.join(", ") + ". Columns with the same header are imported the same way, and a repeated Doc No or Title column is refused. Rename them in the file to import them separately."));
    }
    box.appendChild(h("table", { class: "reg mapping", id: "imp-mapping" },
      h("thead", null, h("tr", null, h("th", null, "Column"), h("th", null, "First value"), h("th", null, "Import as"))),
      h("tbody", null, headers.map(function (hd, i) {
        return h("tr", null, h("td", null, hd || h("em", null, "(no header)")), h("td", { class: "sub" }, first[i] || ""),
          h("td", null, sel(targets, S.mapping[hd] || "skip", { "aria-label": "Import column " + (hd || i + 1) + " as", onchange: function (e) {
            S.mapping[hd] = e.target.value;
            paintSummary(summaryBox);
          } })));
      }))));
    return box;
  }

  function paintSummary(box) {
    ui.clear(box);
    box.appendChild(h("h2", null, "3. Preview and import"));
    if (S.result) {
      var r = S.result;
      box.appendChild(h("div", { class: "import-result", id: "imp-result", "data-creates": r.creates, "data-updates": r.updates, "data-errors": r.errors.length },
        h("strong", null, "Imported: "), r.creates + " created, " + r.updates + " updated" + (r.errors.length ? ", " + r.errors.length + " rows skipped (errors)." : "."),
        errorDownload(r.errors)));
    }
    var sum = preview();
    if (!sum) return;
    var fatal = sum.errors.some(function (er) { return er.row === 1; });
    box.appendChild(h("p", { id: "imp-summary", "data-creates": sum.creates, "data-updates": sum.updates, "data-errors": sum.errors.length },
      (S.result ? "Importing this file again would give: " : "") + summaryText(sum) + "."));
    if (sum.errors.length) {
      box.appendChild(errorList(sum.errors));
      if (!S.result) box.appendChild(errorDownload(sum.errors));
    }
    box.appendChild(h("div", { class: "panel-actions" },
      h("button", { type: "button", class: "btn btn-primary", id: "imp-go", disabled: fatal || (!sum.creates && !sum.updates),
        onclick: function () { runImport(box); } }, "Import"),
      fatal ? h("span", { class: "inline-error" }, "Fix the column choices above first.") : null));
  }

  function runImport(box) {
    var res;
    try {
      res = EDMS.app.op("importMdl", { rows: S.table.rows, mapping: S.mapping }).result;
    } catch (e) {
      ui.toast((ui.docPanel ? ui.docPanel.friendlyError(e) : String(e && e.message)), "error");
      return;
    }
    S.result = res;
    // New custom fields now exist: point their columns at them, so a second run updates them.
    var fields = st().db.settings.customFields;
    Object.keys(S.mapping).forEach(function (hd) {
      if (S.mapping[hd] !== "new") return;
      var f = fields.filter(function (x) { return x.label.trim().toLowerCase() === String(hd).trim().toLowerCase(); })[0];
      if (f) S.mapping[hd] = f.id;
    });
    ui.toast("Imported " + res.creates + " new and " + res.updates + " updated documents" + (res.errors.length ? "; " + res.errors.length + " rows skipped." : "."), res.errors.length ? "warn" : "info");
    paintSummary(box);
  }

  function mdrResult() { return !!(ui.mdrImport && ui.mdrImport.state().result); }

  // The mode shown: the one chosen while the project still offers it (or while it holds this
  // session's result), else the first one offered.
  function currentMode(db) {
    var m = modes(db);
    if (mode === "mdl" && (m.indexOf("mdl") >= 0 || S.result)) return "mdl";
    if (mode === "mdr" && (m.indexOf("mdr") >= 0 || mdrResult())) return "mdr";
    return m[0] || (mdrResult() ? "mdr" : S.result ? "mdl" : null);
  }

  function modeSwitch(container) {
    var db = st().db, cur = currentMode(db), list = modes(db);
    if (list.indexOf(cur) < 0) list = [cur].concat(list);
    if (list.length < 2) return h("strong", { id: "imp-mode" }, MODE_LABELS[cur] || "Import");
    return h("div", { class: "seg", role: "group", "aria-label": "Import mode", id: "imp-mode" }, list.map(function (m) {
      return h("button", { type: "button", class: "btn btn-small" + (m === cur ? " active" : ""), id: "imp-mode-" + m, "aria-pressed": m === cur ? "true" : "false",
        onclick: function () { if (m !== cur) { mode = m; render(container); } } }, MODE_LABELS[m]);
    }));
  }

  function render(container) {
    ui.clear(container);
    var cm = currentMode(st().db);
    mode = cm;
    if (cm === "mdr" && ui.mdrImport) { ui.mdrImport.render(container); return; }
    var scroll = h("div", { class: "view-scroll" });
    container.appendChild(h("div", { class: "toolbar", role: "toolbar", "aria-label": "Import tools" },
      modeSwitch(container),
      S.bytes ? h("button", { type: "button", class: "btn btn-small", onclick: function () {
        S.name = ""; S.bytes = null; S.table = null; S.mapping = {}; S.result = null; S.readError = "";
        render(container);
      } }, "Start over") : null));
    container.appendChild(scroll);
    scroll.appendChild(step1(container));
    if (!S.table || !S.table.rows.length) return;
    var summaryBox = h("section", { class: "sec", id: "imp-step3" });
    scroll.appendChild(step2(summaryBox));
    scroll.appendChild(summaryBox);
    paintSummary(summaryBox);
  }

  ui.importView = {
    ENCODINGS: ENCODINGS, DELIMITERS: DELIMITERS,
    readTable: readTable, duplicateHeaders: duplicateHeaders, targetOptions: targetOptions, errorRowsCsv: errorRowsCsv,
    modes: modes, modeSwitch: modeSwitch, currentMode: currentMode,
    loadBytes: loadBytes, render: render, state: function () { return S; }
  };
  // The tab stays while a mode is offered, and while this session's MDR result is on screen.
  if (ui.registerTab) ui.registerTab({ id: "import", label: "Import", render: render, refresh: render, roles: ["dcc"],
    show: function (s) { return !!s.db && (modes(s.db).length > 0 || mdrResult()); } });
})(typeof window !== "undefined" ? window : globalThis);
