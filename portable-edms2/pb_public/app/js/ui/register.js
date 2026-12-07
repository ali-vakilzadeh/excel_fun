// Register tab: group-by (4 levels), filter chips, search, as-of date, column chooser,
// saved views, exports, and the grouped table. Everything is built from EDMS.query.
// View state is kept per browser in localStorage ('edms.view|' + page path), never in the data;
// saved views are each person's own, kept in this browser (EDMS.app.views).
// URL params group=, filter= (repeatable), search=, asof= override the stored view at boot.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var DEFAULT_COLUMNS = ["docNo", "title", "st.rev", "st.purpose", "st.A", "st.B", "st.state", "st.ball", "st.days"];
  var OPS = [
    { op: "eq", label: "is" }, { op: "neq", label: "is not" }, { op: "contains", label: "contains" },
    { op: "in", label: "is one of" }, { op: "empty", label: "is empty" }, { op: "notEmpty", label: "is not empty" },
    { op: "gte", label: "≥" }, { op: "lte", label: "≤" }
  ];
  var OP_OK = {};
  OPS.forEach(function (o) { OP_OK[o.op] = o.label; });
  var NO_VALUE = { empty: 1, notEmpty: 1 };
  var COLLAPSE_OVER = 500;   // groups start collapsed when the view has more rows than this
  var CHUNK = 300;           // leaf rows rendered per step
  var LATE_DAYS = 14;

  // ---- pure helpers (tested in Node) -------------------------------------------------
  // 'key:op:value' -> {key, op, value}; 'in' values are separated by '|'. null if malformed.
  function parseFilter(s) {
    s = String(s == null ? "" : s);
    var i = s.indexOf(":");
    if (i <= 0) return null;
    var key = s.slice(0, i), rest = s.slice(i + 1);
    var j = rest.indexOf(":");
    var op = j < 0 ? rest : rest.slice(0, j);
    if (!OP_OK[op]) return null;
    if (NO_VALUE[op]) return { key: key, op: op };
    if (j < 0) return null;
    var value = rest.slice(j + 1);
    return { key: key, op: op, value: op === "in" ? value.split("|") : value };
  }

  function normalizeView(raw, catalog) {
    raw = raw && typeof raw === "object" ? raw : {};
    var known = {};
    catalog.forEach(function (f) { known[f.key] = true; });
    var groupKeys = [];
    (Array.isArray(raw.groupKeys) ? raw.groupKeys : []).forEach(function (k) {
      if (known[k] && groupKeys.indexOf(k) < 0 && groupKeys.length < EDMS.query.MAX_GROUP) groupKeys.push(k);
    });
    var filters = (Array.isArray(raw.filters) ? raw.filters : []).filter(function (f) {
      return f && known[f.key] && OP_OK[f.op];
    }).map(function (f) {
      var out = { key: f.key, op: f.op };
      if (!NO_VALUE[f.op]) out.value = f.op === "in" ? (Array.isArray(f.value) ? f.value.map(String) : [String(f.value)]) : String(f.value == null ? "" : f.value);
      return out;
    });
    var columns = (Array.isArray(raw.columns) ? raw.columns : []).filter(function (k, i, a) { return known[k] && a.indexOf(k) === i; });
    if (!columns.length) columns = DEFAULT_COLUMNS.filter(function (k) { return known[k]; });
    return {
      groupKeys: groupKeys,
      filters: filters,
      search: raw.search == null ? "" : String(raw.search),
      columns: columns,
      sortKey: known[raw.sortKey] ? raw.sortKey : "docNo",
      sortDir: raw.sortDir === "desc" ? "desc" : "asc"
    };
  }

  // ---- state --------------------------------------------------------------------------
  var view = null;            // normalised view
  var urlApplied = false;
  var open = {};              // group path -> open?
  var openKeysSig = "";
  var activeViewName = "";
  var selectedDocId = null;
  var ticked = new Set();     // doc ids ticked by the DCC (row checkboxes); survives re-renders
  var lastRows = [];          // rows of the current render (for 'tick all shown')
  var renderToken = 0;
  var searchTimer = null;
  var els = {};               // toolbar/table elements of the current render

  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function storeKey() { return "edms.view|" + (g.location ? g.location.pathname : ""); }
  function readStored() {
    try { var s = g.localStorage.getItem(storeKey()); return s ? JSON.parse(s) : null; } catch (e) { return null; }
  }
  function persist() {
    try { g.localStorage.setItem(storeKey(), JSON.stringify(view)); } catch (e) { /* private mode etc. */ }
  }
  function catalog() { return EDMS.query.fieldCatalog(st().db); }
  function labelOf(key, cat) {
    for (var i = 0; i < cat.length; i++) if (cat[i].key === key) return cat[i].label;
    return key;
  }

  function ensureView(cat) {
    if (!view) {
      var raw = readStored() || {};
      var params = st().params;
      if (params && !urlApplied) {
        urlApplied = true;
        if (params.get("group") !== null) raw.groupKeys = params.get("group").split(",").filter(Boolean);
        var fs = params.getAll("filter");
        if (fs.length) raw.filters = fs.map(parseFilter).filter(Boolean);
        if (params.get("search") !== null) raw.search = params.get("search");
        var asof = params.get("asof");
        if (asof && EDMS.util.isIsoDate(asof)) st().asOf = asof;
      }
      view = normalizeView(raw, cat);
    } else {
      view = normalizeView(view, cat);   // fields may have been removed in Settings
    }
  }

  function setView(patch) {
    Object.keys(patch).forEach(function (k) { view[k] = patch[k]; });
    view = normalizeView(view, catalog());
    persist();
  }

  // ---- computing the table --------------------------------------------------------------
  function compute() {
    var db = st().db, Q = EDMS.query;
    var all = Q.rows(db, st().asOf);           // once per render (recomputes status.all)
    var rows = Q.filter(all, view.filters, view.search);
    if (view.sortKey) rows = Q.sort(rows, view.sortKey, view.sortDir);
    var tree = view.groupKeys.length ? Q.group(rows, view.groupKeys) : null;
    return { all: all, rows: rows, tree: tree };
  }

  function cellFor(key, r) {
    var v = r.v[key];
    if (key === "st.state") {
      return h("td", null, v == null ? "" : h("span", { class: "state state-" + r.v["st.code"] }, v));
    }
    if (key === "st.days") {
      if (v == null) return h("td", { class: "num" });
      return h("td", { class: "num" }, v > LATE_DAYS ? h("span", { class: "late" }, String(v)) : String(v));
    }
    var text = v == null ? "" : String(v);
    return h("td", text.length > 40 ? { title: text } : null, text);
  }

  function ticking() { return st().mode === "edit"; }

  function docRow(r) {
    return h("tr", { class: "doc-row", "data-doc": r.docId, "aria-selected": r.docId === selectedDocId ? "true" : null },
      ticking() ? h("td", { class: "sel" }, h("input", { type: "checkbox", class: "tick", checked: ticked.has(r.docId), "aria-label": "Tick " + (r.v.docNo || "") })) : null,
      view.columns.map(function (k) { return cellFor(k, r); }));
  }

  // Ticked ids that still exist, in register (db) order.
  function selectedDocIds(db) {
    db = db || st().db;
    if (!db) return [];
    return db.documents.filter(function (d) { return ticked.has(d.id); }).map(function (d) { return d.id; });
  }
  function setSelected(ids) { ticked = new Set(ids || []); paintTickCount(); }
  function paintTickCount() {
    if (!els.ticks) return;
    var n = selectedDocIds().length;
    els.ticks.hidden = !n;
    ui.clear(els.ticks.querySelector(".n")).appendChild(g.document.createTextNode(n + " ticked"));
  }
  function syncTickAll() {
    var all = els.wrap && els.wrap.querySelector("input.tick-all");
    if (!all) return;
    var n = lastRows.filter(function (r) { return ticked.has(r.docId); }).length;
    all.checked = n > 0 && n === lastRows.length;
    all.indeterminate = n > 0 && n < lastRows.length;
  }

  // Flattens the visible part of the tree into render items: {group: node, depth, path} or {row}.
  function visibleItems(tree, rows, collapseAll) {
    var items = [];
    if (!tree) { rows.forEach(function (r) { items.push({ row: r }); }); return items; }
    function walk(nodes, depth, parentPath) {
      nodes.forEach(function (n) {
        var path = parentPath + "|" + n.key + "=" + (n.value === null ? "" : String(n.value));
        if (!(path in open)) open[path] = !collapseAll;
        items.push({ group: n, depth: depth, path: path });
        if (!open[path]) return;
        if (n.children) walk(n.children, depth + 1, path);
        else n.rows.forEach(function (r) { items.push({ row: r }); });
      });
    }
    walk(tree, 0, "");
    return items;
  }

  function groupRow(it, cat, ncols) {
    var n = it.group;
    return h("tr", { class: "grp-row", "data-depth": it.depth, "data-path": it.path, "aria-expanded": open[it.path] ? "true" : "false" },
      h("td", { colspan: ncols + (ticking() ? 1 : 0), style: { paddingLeft: (8 + it.depth * 18) + "px" } },
        h("span", { class: "twisty", "aria-hidden": "true" }, open[it.path] ? "▾" : "▸"),
        h("span", { class: "grp-key" }, labelOf(n.key, cat)),
        n.label,
        h("span", { class: "grp-n" }, "(" + n.count + ")")));
  }

  function renderHead(cat) {
    return h("thead", null, h("tr", null, ticking() ? h("th", { class: "sel", scope: "col" },
      h("input", { type: "checkbox", class: "tick-all", "aria-label": "Tick all shown documents" })) : null, view.columns.map(function (k) {
      var sorted = view.sortKey === k;
      return h("th", { scope: "col", "data-key": k, "aria-sort": sorted ? (view.sortDir === "desc" ? "descending" : "ascending") : null,
        title: "Sort by " + labelOf(k, cat) }, labelOf(k, cat));
    })));
  }

  // Renders the table; leaf rows go in chunks so big registers stay responsive.
  // Resolves when every chunk is in the page.
  function renderTable() {
    var token = ++renderToken;
    var cat = catalog();
    var res = compute();
    var sig = view.groupKeys.join(",");
    if (sig !== openKeysSig) { open = {}; openKeysSig = sig; }
    var items = visibleItems(res.tree, res.rows, res.rows.length > COLLAPSE_OVER);
    lastRows = res.rows;

    var filtered = view.filters.length > 0 || view.search.trim() !== "";
    var count = els.count;
    count.setAttribute("data-count", String(res.rows.length));
    ui.clear(count).appendChild(g.document.createTextNode(
      filtered ? res.rows.length + " of " + res.all.length + " documents" : res.rows.length + " documents"));

    var wrap = els.wrap, keepScroll = wrap.scrollTop;
    ui.clear(wrap);
    if (!res.all.length) {
      wrap.appendChild(h("div", { class: "empty" }, "No documents yet." +
        (st().mode === "edit" ? " Add one with New document, or import the MDL." : "")));
      return Promise.resolve();
    }
    if (!res.rows.length) {
      wrap.appendChild(h("div", { class: "empty" }, "No documents match these filters."));
      return Promise.resolve();
    }
    var tbody = h("tbody");
    wrap.appendChild(h("table", { class: "reg" }, renderHead(cat), tbody));
    var ncols = view.columns.length;
    var i = 0;
    return new Promise(function (resolve) {
      function step() {
        if (token !== renderToken) { resolve(); return; }
        var frag = g.document.createDocumentFragment(), leaves = 0;
        while (i < items.length && leaves < CHUNK) {
          var it = items[i++];
          if (it.group) frag.appendChild(groupRow(it, cat, ncols));
          else { frag.appendChild(docRow(it.row)); leaves++; }
        }
        tbody.appendChild(frag);
        if (i === 1 || leaves) wrap.scrollTop = keepScroll;
        if (i < items.length) setTimeout(step, 0);
        else { syncTickAll(); resolve(); }
      }
      step();
    });
  }

  function onTableClick(e) {
    if (e.target.classList && e.target.classList.contains("tick-all")) {
      lastRows.forEach(function (r) { if (e.target.checked) ticked.add(r.docId); else ticked.delete(r.docId); });
      var boxes = els.wrap.querySelectorAll("input.tick");
      for (var b = 0; b < boxes.length; b++) boxes[b].checked = e.target.checked;
      paintTickCount();
      return;
    }
    if (e.target.classList && e.target.classList.contains("tick")) {
      var row = e.target.closest("tr.doc-row");
      if (row) { if (e.target.checked) ticked.add(row.getAttribute("data-doc")); else ticked.delete(row.getAttribute("data-doc")); }
      paintTickCount();
      syncTickAll();
      return;
    }
    if (e.target.closest("td.sel, th.sel")) return;
    var th = e.target.closest("th[data-key]");
    if (th) {
      var k = th.getAttribute("data-key");
      setView(view.sortKey === k ? { sortDir: view.sortDir === "asc" ? "desc" : "asc" } : { sortKey: k, sortDir: "asc" });
      renderTable();
      return;
    }
    var gr = e.target.closest("tr.grp-row");
    if (gr) {
      var p = gr.getAttribute("data-path");
      open[p] = !open[p];
      renderTable();
      return;
    }
    var tr = e.target.closest("tr.doc-row");
    if (tr) EDMS.bus.emit("doc:open", { docId: tr.getAttribute("data-doc") });
  }

  // ---- toolbar pieces --------------------------------------------------------------------
  function fieldSelect(cat, value, opts) {
    opts = opts || {};
    var groups = { doc: "Document", custom: "Custom fields", status: "Status" };
    var sel = h("select", { class: "select", "aria-label": opts.label || "Field", onchange: opts.onchange });
    if (opts.blank) sel.appendChild(h("option", { value: "" }, opts.blank));
    Object.keys(groups).forEach(function (gk) {
      var fs = cat.filter(function (f) { return f.group === gk; });
      if (!fs.length) return;
      sel.appendChild(h("optgroup", { label: groups[gk] }, fs.map(function (f) {
        return h("option", { value: f.key, selected: f.key === value }, f.label);
      })));
    });
    sel.value = value || "";
    return sel;
  }

  function groupBar(cat) {
    var box = h("div", { class: "tb-group" }, h("span", { class: "tb-label" }, "Group by"));
    for (var level = 0; level < EDMS.query.MAX_GROUP; level++) {
      if (level > view.groupKeys.length) break;     // one empty select after the last level
      (function (lv) {
        box.appendChild(fieldSelect(cat, view.groupKeys[lv] || "", {
          blank: "—", label: "Group level " + (lv + 1),
          onchange: function (e) {
            var keys = view.groupKeys.slice(0, lv);  // '—' clears this level and the ones below
            if (e.target.value) keys.push(e.target.value);
            activeViewName = "";
            setView({ groupKeys: keys.concat(e.target.value ? view.groupKeys.slice(lv + 1).filter(function (k) { return k !== e.target.value; }) : []) });
            render(els.container);
          }
        }));
      })(level);
    }
    return box;
  }

  function filterText(f, cat) {
    var label = labelOf(f.key, cat), op = OP_OK[f.op];
    if (NO_VALUE[f.op]) return label + " " + op;
    if (f.op === "in") return label + " " + op + " " + f.value.join(", ");
    return label + " " + (f.op === "eq" ? "=" : f.op === "neq" ? "≠" : op) + " " + f.value;
  }

  function filterBar(cat) {
    var box = h("div", { class: "tb-group" }, h("span", { class: "tb-label" }, "Filter"));
    view.filters.forEach(function (f, i) {
      box.appendChild(h("span", { class: "chip" }, filterText(f, cat),
        h("button", { type: "button", "aria-label": "Remove filter " + filterText(f, cat), onclick: function () {
          var fs = view.filters.slice(); fs.splice(i, 1);
          activeViewName = "";
          setView({ filters: fs });
          render(els.container);
        } }, "×")));
    });
    box.appendChild(h("button", { type: "button", class: "btn btn-small", onclick: function () { addFilterDialog(cat); } }, "+ Add filter"));
    return box;
  }

  function addFilterDialog(cat) {
    var all = EDMS.query.rows(st().db, st().asOf);
    var keySel = fieldSelect(cat, view.groupKeys[0] || "docNo", { label: "Field" });
    var opSel = h("select", { class: "select", "aria-label": "Condition" }, OPS.map(function (o) { return h("option", { value: o.op }, o.label); }));
    var valueBox = h("div", { class: "row" });
    var listId = "flt-values";
    var input = null, checks = [];
    function paintValue() {
      ui.clear(valueBox);
      input = null; checks = [];
      var op = opSel.value, values = EDMS.query.distinctValues(all, keySel.value);
      if (NO_VALUE[op]) return;
      if (op === "in") {
        var listBox = h("div", { style: { maxHeight: "220px", overflow: "auto", border: "1px solid var(--rule)", padding: "4px 8px" } });
        values.forEach(function (v) {
          var c = h("input", { type: "checkbox", value: v });
          checks.push(c);
          listBox.appendChild(h("label", { style: { display: "block" } }, c, " " + v));
        });
        if (!values.length) listBox.appendChild(h("span", { class: "tb-label" }, "No values in this field."));
        valueBox.appendChild(listBox);
        return;
      }
      input = h("input", { type: "text", class: "input", list: listId, "aria-label": "Value" });
      valueBox.appendChild(input);
      valueBox.appendChild(h("datalist", { id: listId }, values.slice(0, 500).map(function (v) { return h("option", { value: v }); })));
    }
    keySel.addEventListener("change", paintValue);
    opSel.addEventListener("change", paintValue);
    paintValue();
    ui.modal({
      title: "Add filter",
      body: h("div", null, h("div", { class: "row" }, keySel), h("div", { class: "row" }, opSel), valueBox),
      actions: [{ label: "Cancel" }, { label: "Add filter", primary: true, onClick: function (close) {
        var f = { key: keySel.value, op: opSel.value };
        if (f.op === "in") f.value = checks.filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
        else if (!NO_VALUE[f.op]) f.value = input ? input.value : "";
        if (f.op === "in" && !f.value.length) { ui.toast("Tick at least one value.", "warn"); return; }
        close();
        activeViewName = "";
        setView({ filters: view.filters.concat([f]) });
        render(els.container);
      } }]
    });
  }

  function columnsDialog(cat) {
    var groups = { doc: "Document", custom: "Custom fields", status: "Status" };
    var boxes = [];
    var list = h("div", { class: "col-list" });
    Object.keys(groups).forEach(function (gk) {
      var fs = cat.filter(function (f) { return f.group === gk; });
      if (!fs.length) return;
      list.appendChild(h("h4", null, groups[gk]));
      fs.forEach(function (f) {
        var c = h("input", { type: "checkbox", value: f.key, checked: view.columns.indexOf(f.key) >= 0 });
        boxes.push(c);
        list.appendChild(h("label", null, c, " " + f.label));
      });
    });
    ui.modal({
      title: "Columns",
      body: list,
      actions: [
        { label: "Default columns", onClick: function (close) { close(); setView({ columns: DEFAULT_COLUMNS.slice() }); render(els.container); } },
        { label: "Cancel" },
        { label: "Apply", primary: true, onClick: function (close) {
          var keys = boxes.filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
          if (!keys.length) { ui.toast("Choose at least one column.", "warn"); return; }
          close();
          activeViewName = "";
          setView({ columns: keys });
          render(els.container);
        } }
      ]
    });
  }

  function viewsBar() {
    var views = EDMS.app.views.get();
    var box = h("div", { class: "tb-group" });
    if (views.length) {
      var sel = h("select", { class: "select", "aria-label": "Saved views", onchange: function (e) {
        var v = views.filter(function (x) { return x.name === e.target.value; })[0];
        if (!v) return;
        activeViewName = v.name;
        setView({ groupKeys: v.groupKeys || [], filters: v.filters || [], columns: v.columns || [] });
        render(els.container);
      } }, h("option", { value: "" }, "Saved views…"), views.map(function (v) {
        return h("option", { value: v.name, selected: v.name === activeViewName }, v.name);
      }));
      box.appendChild(sel);
    }
    if (st().user) {
      box.appendChild(h("button", { type: "button", class: "btn btn-small", onclick: saveViewDialog }, "Save view"));
      if (activeViewName) {
        box.appendChild(h("button", { type: "button", class: "btn btn-small btn-danger", onclick: function () {
          var name = activeViewName;
          ui.confirm("Delete your saved view '" + name + "'?", "Delete view").then(function (yes) {
            if (!yes) return;
            activeViewName = "";
            EDMS.app.views.set(EDMS.app.views.get().filter(function (x) { return x.name !== name; }));
          });
        } }, "Delete view"));
      }
    }
    return box;
  }

  function saveViewDialog() {
    ui.prompt({ title: "Save view", label: "Your views are kept in this browser. A view with the same name is replaced.",
      value: activeViewName, okLabel: "Save view" }).then(function (name) {
      name = name == null ? "" : String(name).trim();
      if (!name) return;
      var v = { name: name, groupKeys: view.groupKeys.slice(), filters: JSON.parse(JSON.stringify(view.filters)), columns: view.columns.slice() };
      var list = EDMS.app.views.get().filter(function (x) { return x.name !== name; });
      list.push(v);
      activeViewName = name;
      EDMS.app.views.set(list);
      ui.toast("Saved view '" + name + "'.", "info");
    });
  }

  function exportName(kind) {
    return EDMS.exporter.registerFilename(st().db, st().asOf).replace(/_register_/, "_" + kind + "_");
  }
  function exportBar() {
    var X = EDMS.exporter, csv = "text/csv;charset=utf-8";
    return h("div", { class: "tb-group" },
      h("button", { type: "button", class: "btn btn-small", onclick: function () {
        ui.download(X.registerFilename(st().db, st().asOf), X.registerCsv(st().db, {
          asOf: st().asOf, columns: view.columns, groupKeys: view.groupKeys, filters: view.filters,
          search: view.search, sortKey: view.sortKey, sortDir: view.sortDir }), csv);
      } }, "Export register"),
      h("button", { type: "button", class: "btn btn-small", onclick: function () { ui.download(exportName("transmittals"), X.transmittalsCsv(st().db), csv); } }, "Export transmittals"),
      h("button", { type: "button", class: "btn btn-small", onclick: function () { ui.download(exportName("sheets"), X.sheetsCsv(st().db), csv); } }, "Export sheets"));
  }

  // ---- the tab -----------------------------------------------------------------------------
  function render(container) {
    els.container = container;
    var cat = catalog();
    ensureView(cat);
    ui.clear(container);

    var search = h("input", { type: "search", class: "input", placeholder: "Search", "aria-label": "Search the register", value: view.search,
      oninput: function (e) {
        var v = e.target.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(function () { setView({ search: v }); renderTable(); }, 200);
      } });
    var asOf = h("input", { type: "date", class: "input", value: st().asOf, "aria-label": "Status as of",
      onchange: function (e) {
        if (!EDMS.util.isIsoDate(e.target.value)) return;
        st().asOf = e.target.value;
        renderTable();
        EDMS.bus.emit("asof:changed", st().asOf);
      } });
    var count = h("span", { class: "reg-count", id: "reg-count", role: "status" });
    var wrap = h("div", { class: "table-wrap", onclick: onTableClick });
    els.count = count;
    els.wrap = wrap;

    var tools = [groupBar(cat), filterBar(cat),
      h("div", { class: "tb-group" }, search),
      h("div", { class: "tb-group" }, h("label", { class: "tb-label" }, "As of"), asOf),
      h("div", { class: "tb-group" }, h("button", { type: "button", class: "btn btn-small", onclick: function () { columnsDialog(cat); } }, "Columns")),
      viewsBar()];
    if (ticking()) {
      els.ticks = h("div", { class: "tb-group ticks", hidden: true }, h("span", { class: "n" }),
        h("button", { type: "button", class: "btn btn-small", onclick: function () {
          setSelected([]);
          var boxes = els.wrap.querySelectorAll("input.tick, input.tick-all");
          for (var b = 0; b < boxes.length; b++) { boxes[b].checked = false; boxes[b].indeterminate = false; }
        } }, "Clear"),
        ui.transmittals ? h("button", { type: "button", class: "btn btn-small", onclick: function () {
          ui.transmittals.openForm("toReviewers", { docIds: selectedDocIds() });
        } }, "Send to reviewers…") : null);
      tools.push(els.ticks);
    } else els.ticks = null;
    if (st().mode === "edit" && ui.docPanel && ui.docPanel.openNew) {
      tools.push(h("div", { class: "tb-group" }, h("button", { type: "button", class: "btn btn-small btn-primary", onclick: function () { ui.docPanel.openNew(); } }, "New document")));
    }
    tools.push(exportBar(), count);
    container.appendChild(h("div", { class: "toolbar", role: "toolbar", "aria-label": "Register tools" }, tools));
    container.appendChild(wrap);
    paintTickCount();
    return renderTable();
  }

  EDMS.bus.on("doc:open", function (p) {
    selectedDocId = p && p.docId;
    if (!els.wrap) return;
    var rows = els.wrap.querySelectorAll("tr.doc-row");
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].getAttribute("data-doc") === selectedDocId) rows[i].setAttribute("aria-selected", "true");
      else rows[i].removeAttribute("aria-selected");
    }
  });
  EDMS.bus.on("doc:closed", function () { selectedDocId = null; });
  // A saved view added or deleted: repaint the views menu.
  EDMS.bus.on("views:changed", function () {
    if (els.container && g.document && ui.shell && ui.shell.currentTab() === "register") render(els.container);
  });

  ui.register = {
    DEFAULT_COLUMNS: DEFAULT_COLUMNS, OPS: OPS,
    parseFilter: parseFilter, normalizeView: normalizeView,
    render: render, view: function () { return view; },
    selectedDocIds: selectedDocIds, setSelected: setSelected
  };
  if (ui.registerTab) ui.registerTab({ id: "register", label: "Register", render: render, refresh: render });
})(typeof window !== "undefined" ? window : globalThis);
