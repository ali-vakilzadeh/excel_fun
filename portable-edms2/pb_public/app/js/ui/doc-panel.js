// Document side panel: header (doc no, title, status, ball, days), fields (editable in edit
// mode, saved through EDMS.app.commit), history timeline grouped by revision with file links,
// Add revision, New document, Delete document. DOM is touched only inside functions.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var RANK = { REV: 0, TR_IN: 1, RPL: 2, CRS: 3, TR_OUT: 4 };
  var TYPE_LABEL = { REV: "Revision", TR_IN: "TR in", TR_OUT: "TR out", CRS: "Comments", RPL: "Reply" };
  var BACKSLASH = String.fromCharCode(92);

  // ---- pure helpers (tested in Node) -----------------------------------------------
  function partyName(db, id) { return id ? EDMS.model.partyName(db, id) : ""; }

  // [{revId, rev, date, purpose, events: [{date, type, number, party, result, file}]}], newest revision first.
  // Records whose revision is unknown are collected under rev null at the end.
  function timeline(db, docId) {
    var groups = Object.create(null), order = [];
    function group(revId) {
      var key = revId || "";
      if (!groups[key]) { groups[key] = { revId: revId || null, rev: null, date: null, purpose: "", events: [] }; order.push(key); }
      return groups[key];
    }
    var trById = Object.create(null);
    db.transmittals.forEach(function (t) { trById[t.id] = t; });
    var doc = EDMS.model.get(db, "documents", docId);
    var revIds = Object.create(null);
    db.revisions.forEach(function (r) {
      if (r.docId !== docId) return;
      revIds[r.id] = true;
      var gr = group(r.id);
      gr.rev = r.rev; gr.date = r.date; gr.purpose = r.purpose || "";
      var tin = r.trInId ? trById[r.trInId] : null;
      gr.events.push({ date: r.date, type: "REV", number: "Rev " + r.rev, party: tin ? partyName(db, tin.fromId) : "", result: r.purpose || "", file: (r.files && r.files[0] && r.files[0].path) || null });
    });
    function revGroup(revId) { return group(revIds[revId] ? revId : null); }
    db.transmittals.forEach(function (t) {
      (t.items || []).forEach(function (it) {
        if (it.docId !== docId) return;
        var out = t.direction === "out";
        revGroup(it.revId).events.push({ date: t.date, type: out ? "TR_OUT" : "TR_IN", number: t.number,
          party: partyName(db, out ? t.toId : t.fromId), result: t.purpose || "", file: t.file || null });
      });
    });
    var reviewers = db.settings.reviewers;
    db.commentSheets.forEach(function (c) {
      if (c.docId !== docId) return;
      var who = reviewers[c.reviewer] ? reviewers[c.reviewer].name : c.reviewer;
      revGroup(c.revId).events.push({ date: c.date, type: "CRS", number: c.number, party: who || "", result: c.result || "", file: c.file || null });
    });
    var crsNo = Object.create(null);
    db.commentSheets.forEach(function (c) { crsNo[c.id] = c.number; });
    db.replySheets.forEach(function (c) {
      if (c.docId !== docId) return;
      var answers = (c.answersCrsIds || []).map(function (id) { return crsNo[id] || id; });
      revGroup(c.revId).events.push({ date: c.date, type: "RPL", number: c.number,
        party: doc ? partyName(db, doc.originatorId) : "", result: answers.length ? "answers " + answers.join(", ") : "", file: c.file || null });
    });
    var list = order.map(function (k) { return groups[k]; });
    list.forEach(function (gr) {
      gr.events.sort(function (a, b) {
        return a.date < b.date ? -1 : a.date > b.date ? 1 : (RANK[a.type] - RANK[b.type]) || EDMS.util.naturalCompare(a.number, b.number);
      });
    });
    return list.sort(function (a, b) {
      if (a.revId === null || b.revId === null) return a.revId === null ? (b.revId === null ? 0 : 1) : -1;
      return a.date < b.date ? 1 : a.date > b.date ? -1 : EDMS.util.naturalCompare(b.rev, a.rev);
    });
  }

  function timelineCount(tl) {
    return tl.reduce(function (n, gr) { return n + gr.events.length; }, 0);
  }

  // A file path from the data becomes a link only if it is relative or http(s)/file.
  function fileHref(path) {
    if (path == null) return null;
    var s = String(path).trim().split(BACKSLASH).join("/");
    if (!s) return null;
    var scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s);
    if (scheme) {
      var sc = scheme[1].toLowerCase();
      if (sc.length === 1) return "file:///" + encodeURI(s);           // C:/files/x.pdf
      if (sc !== "http" && sc !== "https" && sc !== "file") return null;
      return s;
    }
    if (s.slice(0, 2) === "//") return "file:" + encodeURI(s);      // //server/share/x.pdf
    return encodeURI(s);
  }

  // ---- panel state -----------------------------------------------------------------------
  var currentId = null;     // doc id, or '' for a new document
  var keyHandler = null;

  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function el() { return g.document.getElementById("panel"); }
  function editing() { return st().mode === "edit"; }

  function close() {
    var p = el();
    if (!p) return;
    p.hidden = true;
    ui.clear(p);
    currentId = null;
    if (keyHandler) { g.document.removeEventListener("keydown", keyHandler); keyHandler = null; }
    EDMS.bus.emit("doc:closed");
  }

  function show(id) {
    currentId = id;
    var p = el();
    p.hidden = false;
    if (!keyHandler) {
      keyHandler = function (e) {
        if (e.key === "Escape" && !g.document.querySelector(".overlay")) close();
      };
      g.document.addEventListener("keydown", keyHandler);
    }
    render();
  }

  function open(docId) {
    if (!EDMS.model.get(st().db, "documents", docId)) return false;
    show(docId);
    return true;
  }
  function openByNo(docNo) {
    var d = EDMS.model.findDocByNo(st().db, docNo);
    if (!d) { ui.toast("No document " + docNo + " in this register.", "warn"); return false; }
    EDMS.bus.emit("doc:open", { docId: d.id });
    return true;
  }
  function openNew() {
    if (!editing()) return;
    show("");
  }

  // Model messages start with '<collection> <id>: '; people need the rest, in their words.
  function friendlyError(e) {
    if (e && e.code === "IN_USE" && /^Cannot delete documents/.test(e.message)) {
      return "This document has history (revisions or sheets), so it cannot be deleted.";
    }
    var msg = String((e && e.message) || e).replace(/^[A-Za-z]+ [A-Za-z]+_[A-Za-z0-9]+: /, "");
    return msg.replace(/^docNo /, "Doc No ");
  }

  function tryCommit(fn) {
    try { return { ok: true, value: EDMS.app.commit(fn) }; } catch (e) {
      ui.toast(friendlyError(e), "error");
      return { ok: false };
    }
  }

  // ---- fields --------------------------------------------------------------------------
  function optionList(values, current, blank) {
    var opts = [h("option", { value: "" }, blank || "")];
    var seen = false;
    values.forEach(function (v) {
      if (v.value === current) seen = true;
      opts.push(h("option", { value: v.value, selected: v.value === current }, v.label));
    });
    if (current && !seen) opts.push(h("option", { value: current, selected: true }, current));
    return opts;
  }

  // Field specs for a document: [{key, label, kind, value, display, options?, custom?}]
  function fieldSpecs(db, d) {
    var s = db.settings;
    var parties = s.parties.filter(function (p) { return p.kind === "originator" || p.kind === "other" || p.id === d.originatorId; })
      .map(function (p) { return { value: p.id, label: p.name }; });
    var specs = [
      { key: "docNo", label: "Doc No", kind: "text", value: d.docNo || "" },
      { key: "title", label: "Title", kind: "text", value: d.title || "" },
      { key: "originatorId", label: "Originator", kind: "list", value: d.originatorId || "", options: parties, display: partyName(db, d.originatorId) },
      { key: "docClass", label: "Class", kind: "list", value: d.docClass || "", options: [{ value: "VD", label: "VD (vendor)" }, { value: "DD", label: "DD (design)" }] },
      { key: "targetFinal", label: "Final status", kind: "list", value: d.targetFinal || "", options: s.lists.finalStatus.map(function (x) { return { value: x, label: x }; }) }
    ];
    s.customFields.forEach(function (f) {
      var v = d.custom && d.custom[f.id] != null ? String(d.custom[f.id]) : "";
      specs.push({ key: f.id, custom: true, label: f.label, kind: f.type || "text", value: v,
        options: (f.options || []).map(function (x) { return { value: x, label: x }; }) });
    });
    return specs;
  }

  function inputFor(spec, onChange) {
    var attrs = { class: spec.kind === "list" ? "select" : "input", "aria-label": spec.label, onchange: onChange };
    if (spec.kind === "list") return h("select", attrs, optionList(spec.options || [], spec.value));
    attrs.type = spec.kind === "number" ? "number" : spec.kind === "date" ? "date" : "text";
    attrs.value = spec.value;
    return h("input", attrs);
  }

  function fieldsSection(db, d) {
    var dl = h("dl", { class: "fields" });
    fieldSpecs(db, d).forEach(function (spec) {
      dl.appendChild(h("dt", null, spec.label));
      if (!editing()) { dl.appendChild(h("dd", null, spec.display != null ? spec.display : spec.value)); return; }
      dl.appendChild(h("dd", null, inputFor(spec, function (e) {
        var v = e.target.value;
        var patch = {};
        if (spec.custom) { patch.custom = {}; patch.custom[spec.key] = v; } else patch[spec.key] = v === "" && spec.key !== "title" ? null : v;
        var r = tryCommit(function (db2) { return EDMS.model.update(db2, "documents", d.id, patch); });
        if (!r.ok) render(); else renderHead();
      })));
    });
    return h("section", null, h("h3", null, "Fields"), dl);
  }

  // ---- timeline ----------------------------------------------------------------------------
  function fileLink(path) {
    if (!path) return null;
    var href = fileHref(path);
    if (!href) return h("span", { class: "file-missing" }, " " + path);
    return [" ", h("a", { href: href, target: "_blank", rel: "noopener" }, "file")];
  }

  function timelineSection(db, docId) {
    var tl = timeline(db, docId), asOf = st().asOf;
    var list = h("ol", { class: "timeline", "data-count": timelineCount(tl) });
    if (!tl.length) list.appendChild(h("li", { class: "tl-event" }, "No history yet."));
    tl.forEach(function (gr) {
      var head = gr.revId ? "Rev " + gr.rev + (gr.purpose ? " " + gr.purpose : "") + (gr.date ? ", " + gr.date : "") : "Records without a known revision";
      list.appendChild(h("li", { class: "tl-rev" },
        h("div", { class: "tl-rev-head" }, head),
        h("ul", { class: "timeline" }, gr.events.map(function (ev) {
          var parts = [ev.date, ev.number, ev.party, ev.result].filter(function (x) { return x; });
          return h("li", { class: "tl-event" + (ev.date > asOf ? " future" : ""), "data-type": ev.type },
            h("span", { class: "tl-type" }, TYPE_LABEL[ev.type] || ev.type), h("span", null, parts.join(" · "), fileLink(ev.file)));
        }))));
    });
    return h("section", null, h("h3", null, "History"), list);
  }

  // ---- actions -------------------------------------------------------------------------------
  function addRevisionDialog(d) {
    var db = st().db;
    var rev = h("input", { type: "text", class: "input", "aria-label": "Revision" });
    var purpose = h("select", { class: "select", "aria-label": "Issue purpose" }, optionList(db.settings.lists.issuePurpose.map(function (x) { return { value: x, label: x }; }), ""));
    var date = h("input", { type: "date", class: "input", value: EDMS.util.today(), "aria-label": "Date" });
    var file = h("input", { type: "text", class: "input", placeholder: "files/...", "aria-label": "File path" });
    function row(label, input) { return h("div", { class: "row" }, h("label", { class: "field-label" }, label), input); }
    ui.modal({
      title: "Add revision to " + d.docNo,
      body: h("div", null, h("p", { class: "tb-label" }, "For a revision that came without a transmittal. Revisions received on a transmittal are entered on the Transmittals tab."),
        row("Revision", rev), row("Issue purpose", purpose), row("Date", date), row("File (optional)", file)),
      actions: [{ label: "Cancel" }, { label: "Add revision", primary: true, onClick: function (closeModal) {
        var r = tryCommit(function (db2) {
          return EDMS.actions.addRevisionOnly(db2, { docId: d.id, rev: rev.value, purpose: purpose.value, date: date.value, file: file.value.trim() || null });
        });
        if (r.ok) { closeModal(); ui.toast("Added Rev " + r.value.rev + ".", "info"); }
      } }]
    });
  }

  function deleteDoc(d) {
    ui.confirm("Delete document " + d.docNo + "? This cannot be undone.", "Delete document").then(function (yes) {
      if (!yes) return;
      var r = tryCommit(function (db2) { EDMS.model.remove(db2, "documents", d.id); });
      if (r.ok) { ui.toast("Deleted " + d.docNo + ".", "info"); close(); }
    });
  }

  // ---- rendering -------------------------------------------------------------------------------
  function renderHead() {
    var p = el();
    var head = p && p.querySelector(".panel-head");
    if (!head || !currentId) return;
    var d = EDMS.model.get(st().db, "documents", currentId);
    if (!d) return;
    head.parentNode.replaceChild(headFor(d), head);
  }

  function headFor(d) {
    var s = EDMS.status.of(st().db, d.id, st().asOf);
    var days = s.daysWaiting;
    return h("div", { class: "panel-head" },
      h("button", { type: "button", class: "panel-close", "aria-label": "Close", onclick: close }, "×"),
      h("h2", null, d.docNo),
      h("div", { class: "doc-title" }, d.title || ""),
      h("div", { class: "panel-meta" },
        h("span", { class: "state state-" + s.state }, s.stateLabel),
        s.ball ? h("span", null, "Ball: " + s.ball) : null,
        days != null ? h("span", { class: days > 14 ? "late" : null }, days + (days === 1 ? " day" : " days") + " waiting") : null,
        h("span", { class: "tb-label" }, "as of " + st().asOf)));
  }

  function renderNew(p) {
    var db = st().db;
    var draft = { docNo: "", title: "", originatorId: null, docClass: null, targetFinal: null, custom: {} };
    var specs = fieldSpecs(db, draft).filter(function (x) { return !x.custom; });
    var inputs = {};
    var dl = h("dl", { class: "fields" });
    specs.forEach(function (spec) {
      dl.appendChild(h("dt", null, spec.label));
      inputs[spec.key] = inputFor(spec, null);
      dl.appendChild(h("dd", null, inputs[spec.key]));
    });
    p.appendChild(h("div", { class: "panel-head" },
      h("button", { type: "button", class: "panel-close", "aria-label": "Close", onclick: close }, "×"),
      h("h2", null, "New document")));
    p.appendChild(h("section", null, dl));
    p.appendChild(h("section", { class: "panel-actions" },
      h("button", { type: "button", class: "btn btn-primary", onclick: function () {
        var rec = {};
        Object.keys(inputs).forEach(function (k) { var v = inputs[k].value; rec[k] = v === "" && k !== "title" && k !== "docNo" ? null : v; });
        var r = tryCommit(function (db2) { return EDMS.model.add(db2, "documents", rec); });
        if (r.ok) EDMS.bus.emit("doc:open", { docId: r.value.id });
      } }, "Create document"),
      h("button", { type: "button", class: "btn", onclick: close }, "Cancel")));
    if (inputs.docNo) inputs.docNo.focus();
  }

  function render() {
    var p = el();
    if (!p || currentId === null) return;
    ui.clear(p);
    if (currentId === "") {
      if (!editing()) { close(); return; }
      renderNew(p);
      return;
    }
    var db = st().db;
    var d = EDMS.model.get(db, "documents", currentId);
    if (!d) { close(); return; }
    p.appendChild(headFor(d));
    p.appendChild(fieldsSection(db, d));
    if (editing()) {
      p.appendChild(h("section", { class: "panel-actions" },
        h("button", { type: "button", class: "btn", onclick: function () { addRevisionDialog(d); } }, "Add revision"),
        h("button", { type: "button", class: "btn btn-danger", onclick: function () { deleteDoc(d); } }, "Delete document")));
    }
    p.appendChild(timelineSection(db, d.id));
  }

  // Re-render on data changes, unless the user is typing in the panel (their change is
  // already on screen; renderHead keeps the header current).
  function refresh() {
    var p = el();
    if (!p || p.hidden || currentId === null) return;
    var a = g.document.activeElement;
    if (a && p.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) { renderHead(); return; }
    render();
  }

  if (EDMS.bus) {
    EDMS.bus.on("doc:open", function (x) { if (x && x.docId) open(x.docId); });
    EDMS.bus.on("db:changed", function () { if (g.document) setTimeout(function () { (ui.afterPointer || function (fn) { fn(); })(refresh); }, 0); });
    EDMS.bus.on("ui:refresh", function () { if (g.document) refresh(); });
    EDMS.bus.on("asof:changed", function () { if (g.document) refresh(); });
  }

  ui.docPanel = {
    open: open, openByNo: openByNo, openNew: openNew, close: close,
    timeline: timeline, timelineCount: timelineCount, fileHref: fileHref, friendlyError: friendlyError
  };
})(typeof window !== "undefined" ? window : globalThis);
