// Document side panel: header (doc no, title, status, ball, days), fields (editable by the DCC,
// saved as server ops through EDMS.app.op), history timeline grouped by revision with file
// links, Add revision, New document, Delete document. DOM is touched only inside functions.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var RANK = { REV: 0, TR_IN: 1, RPL: 2, CRS: 3, TR_OUT: 4 };
  var TYPE_LABEL = { REV: "Revision", TR_IN: "TR in", TR_OUT: "TR out", CRS: "Comments", RPL: "Reply" };

  // ---- pure helpers (tested in Node) -----------------------------------------------
  function partyName(db, id) { return id ? EDMS.model.partyName(db, id) : ""; }

  // [{revId, rev, date, purpose, note, noteRef, events: [{date, type, number, party, result, file, note?, noteRef?}]}],
  // newest revision first. Records whose revision is unknown are collected under rev null at the end.
  // noteRef {coll, id, field} names the note a DCC edit changes (transmittals keep theirs in 'notes').
  function timeline(db, docId) {
    var groups = Object.create(null), order = [];
    function group(revId) {
      var key = revId || "";
      if (!groups[key]) { groups[key] = { revId: revId || null, rev: null, date: null, purpose: "", note: "", noteRef: null, events: [] }; order.push(key); }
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
      gr.note = r.note || ""; gr.noteRef = { coll: "revisions", id: r.id, field: "note" };
      var tin = r.trInId ? trById[r.trInId] : null;
      var files = Array.isArray(r.files) ? r.files.filter(function (f) { return f && f.path; }) : [];
      gr.events.push({ date: r.date, type: "REV", number: "Rev " + r.rev, party: tin ? partyName(db, tin.fromId) : "", result: r.purpose || "",
        file: files.length ? files[0].path : null, files: files.map(function (f) { return { path: f.path, name: f.name || "" }; }) });
    });
    function revGroup(revId) { return group(revIds[revId] ? revId : null); }
    db.transmittals.forEach(function (t) {
      (t.items || []).forEach(function (it) {
        if (it.docId !== docId) return;
        var out = t.direction === "out";
        revGroup(it.revId).events.push({ date: t.date, type: out ? "TR_OUT" : "TR_IN", number: t.number,
          party: partyName(db, out ? t.toId : t.fromId), result: t.purpose || "", file: t.file || null,
          note: t.notes || "", noteRef: { coll: "transmittals", id: t.id, field: "notes" } });
      });
    });
    var reviewers = db.settings.reviewers;
    db.commentSheets.forEach(function (c) {
      if (c.docId !== docId) return;
      var who = reviewers[c.reviewer] ? reviewers[c.reviewer].name : c.reviewer;
      revGroup(c.revId).events.push({ date: c.date, type: "CRS", number: c.number, party: who || "", result: c.result || "", file: c.file || null,
        note: c.note || "", noteRef: { coll: "commentSheets", id: c.id, field: "note" } });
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

  // A note's lines as shown: blank lines dropped; a line starting with '**' is a misfit the
  // migration kept (spec 6.1), styled so the DCC can find it.
  function noteLines(text) {
    return String(text == null ? "" : text).split(/\r\n|\r|\n/).filter(function (l) { return l.trim() !== ""; })
      .map(function (l) { return { text: l, misfit: /^\s*[*][*]/.test(l) }; });
  }

  function timelineCount(tl) {
    return tl.reduce(function (n, gr) { return n + gr.events.length; }, 0);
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

  // Runs a server op: applied here at once, then saved (EDMS.app.op). A refusal by the local
  // run is shown as a toast; one by the server is shown by the controller.
  function tryOp(name, args) {
    try { var r = EDMS.app.op(name, args); return { ok: true, value: r.result, saved: r.saved }; } catch (e) {
      ui.toast(friendlyError(e), "error");
      return { ok: false };
    }
  }

  // A built-in field's value as stored: blank is null (the title stays text), man-hours a number.
  function fieldValue(key, value) {
    if (value === "" && key !== "title" && key !== "docNo") return null;
    if (key === "manHours") return Number(value);
    return value;
  }

  // Saves one field. seen holds the record as this panel last showed it: its values of the
  // patched keys go as base (the server refuses the edit if someone changed them since), and
  // it takes the new values once the change is applied, so a second edit is not refused.
  function saveField(docId, seen, spec, value) {
    var patch = {};
    if (spec.custom) { patch.custom = {}; patch.custom[spec.key] = value; }
    else patch[spec.key] = fieldValue(spec.key, value);
    var r = tryOp("record.update", { coll: "documents", id: docId, patch: patch, base: ui.baseFor(seen, patch) });
    if (r.ok) {
      var now = EDMS.model.get(st().db, "documents", docId);
      Object.keys(patch).forEach(function (k) { seen[k] = now && now[k] !== undefined ? JSON.parse(JSON.stringify(now[k])) : null; });
    }
    return r;
  }

  // Saves a note (ref from the timeline), based on the text the panel showed.
  function saveNote(ref, oldText, text) {
    var patch = {}, base = {};
    patch[ref.field] = text; base[ref.field] = oldText;
    return tryOp("record.update", { coll: ref.coll, id: ref.id, patch: patch, base: base });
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
      { key: "targetFinal", label: "Final status", kind: "list", value: d.targetFinal || "", options: s.lists.finalStatus.map(function (x) { return { value: x, label: x }; }) },
      { key: "manHours", label: "Man-hours", kind: "number", value: typeof d.manHours === "number" ? String(d.manHours) : "" }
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
    var seen = JSON.parse(JSON.stringify(d));
    fieldSpecs(db, d).forEach(function (spec) {
      dl.appendChild(h("dt", null, spec.label));
      if (!editing()) { dl.appendChild(h("dd", null, spec.display != null ? spec.display : spec.value)); return; }
      dl.appendChild(h("dd", null, inputFor(spec, function (e) {
        var r = saveField(d.id, seen, spec, e.target.value);
        if (!r.ok) render(); else renderHead();
      })));
    });
    return h("section", null, h("h3", null, "Fields"), dl);
  }

  // ---- timeline ----------------------------------------------------------------------------
  // Revisions list their files by name; other records link their one file as 'file'.
  function eventFiles(ev) {
    if (ev.files && ev.files.length) {
      return h("span", { class: "tl-files" }, ev.files.map(function (f) { return [" ", ui.fileLink(f.path, f.name || null)]; }));
    }
    if (!ev.file) return null;
    return [" ", ui.fileLink(ev.file, ui.fileTarget(ev.file) ? "file" : null)];
  }

  // The note under a revision or an event; the DCC gets an Edit button (a dialog, so a refresh
  // cannot replace the text being typed).
  function noteBlock(note, ref, what) {
    var lines = noteLines(note);
    var canEdit = editing() && ref;
    if (!lines.length && !canEdit) return null;
    return h("div", { class: "tl-note" },
      lines.map(function (l) { return h("div", { class: "note-line" + (l.misfit ? " misfit" : "") }, l.text); }),
      canEdit ? h("button", { type: "button", class: "btn btn-small btn-link", "data-action": "edit-note",
        onclick: function () { noteDialog(ref, note || "", what); } }, lines.length ? "Edit note" : "Add note") : null);
  }

  function noteDialog(ref, oldText, what) {
    var box = h("textarea", { class: "input note-edit", rows: 8, "aria-label": "Note" });
    box.value = oldText;
    ui.modal({
      title: "Note of " + what,
      body: h("div", null, h("p", { class: "tb-label" }, "Lines starting with ** are values the MDR migration could not place. Remove the ** once the value is fixed."), box),
      actions: [{ label: "Cancel" }, { label: "Save note", primary: true, onClick: function (closeModal) {
        if (box.value === oldText) { closeModal(); return; }
        if (saveNote(ref, oldText, box.value).ok) closeModal();
      } }]
    });
  }

  function timelineSection(db, docId) {
    var tl = timeline(db, docId), asOf = st().asOf;
    var list = h("ol", { class: "timeline", "data-count": timelineCount(tl) });
    if (!tl.length) list.appendChild(h("li", { class: "tl-event" }, "No history yet."));
    tl.forEach(function (gr) {
      var head = gr.revId ? "Rev " + gr.rev + (gr.purpose ? " " + gr.purpose : "") + (gr.date ? ", " + gr.date : "") : "Records without a known revision";
      list.appendChild(h("li", { class: "tl-rev" },
        h("div", { class: "tl-rev-head" }, head),
        gr.revId ? noteBlock(gr.note, gr.noteRef, "Rev " + gr.rev) : null,
        h("ul", { class: "timeline" }, gr.events.map(function (ev) {
          var parts = [ev.date, ev.number, ev.party, ev.result].filter(function (x) { return x; });
          return h("li", { class: "tl-event" + (ev.date > asOf ? " future" : ""), "data-type": ev.type },
            h("span", { class: "tl-type" }, TYPE_LABEL[ev.type] || ev.type), h("span", null, parts.join(" · "), eventFiles(ev),
              ev.noteRef ? noteBlock(ev.note, ev.noteRef, ev.number || TYPE_LABEL[ev.type]) : null));
        }))));
    });
    return h("section", null, h("h3", null, "History"), list);
  }

  // ---- actions -------------------------------------------------------------------------------
  function addRevisionDialog(d) {
    var db = st().db;
    var rev = h("input", { type: "text", class: "input", "aria-label": "Revision" });
    var purpose = h("select", { class: "select", "aria-label": "Issue purpose" }, optionList(db.settings.lists.issuePurpose.map(function (x) { return { value: x, label: x }; }), ""));
    var date = h("input", { type: "date", class: "input", value: st().today || EDMS.util.today(), "aria-label": "Date" });
    var file = h("input", { type: "text", class: "input", placeholder: "files/...", "aria-label": "File path" });
    function row(label, input) { return h("div", { class: "row" }, h("label", { class: "field-label" }, label), input); }
    ui.modal({
      title: "Add revision to " + d.docNo,
      body: h("div", null, h("p", { class: "tb-label" }, "For a revision that came without a transmittal. Revisions received on a transmittal are entered on the Transmittals tab."),
        row("Revision", rev), row("Issue purpose", purpose), row("Date", date), row("File (optional)", file)),
      actions: [{ label: "Cancel" }, { label: "Add revision", primary: true, onClick: function (closeModal) {
        var r = tryOp("v1.addRevisionOnly", { docId: d.id, rev: rev.value, purpose: purpose.value, date: date.value, file: file.value.trim() || null });
        if (r.ok) { closeModal(); ui.toast("Added Rev " + r.value.rev + ".", "info"); }
      } }]
    });
  }

  function deleteDoc(d) {
    ui.confirm("Delete document " + d.docNo + "? This cannot be undone.", "Delete document").then(function (yes) {
      if (!yes) return;
      var r = tryOp("record.remove", { coll: "documents", id: d.id });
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
        Object.keys(inputs).forEach(function (k) { rec[k] = fieldValue(k, inputs[k].value); });
        var r = tryOp("addDocument", rec);
        // The server gives the document its own id: open it by number once it is saved.
        if (r.ok) r.saved.then(function (ok) { if (ok) openByNo(r.value.docNo); });
      } }, "Create document"),
      h("button", { type: "button", class: "btn", onclick: close }, "Cancel")));
    if (inputs.docNo) inputs.docNo.focus();
  }

  // As-Built - Final Book (spec): which action the DCC sees for this document. 'clear' once it
  // is marked; 'mark' for a closed AFC, AFD or AFP document (as markAsBuilt checks); else null.
  var AS_BUILT = ["AFC", "AFD", "AFP"];
  function asBuiltAction(db, d, asOf) {
    if (d.asBuiltDate) return "clear";
    if (AS_BUILT.indexOf(d.targetFinal) < 0) return null;
    var s = EDMS.status.of(db, d.id, asOf);
    return s && s.closed ? "mark" : null;
  }

  function asBuiltSection(db, d) {
    var what = asBuiltAction(db, d, st().today || EDMS.util.today());
    if (!what) return null;
    if (what === "clear") {
      return h("section", { class: "panel-actions as-built" },
        h("span", { class: "sub" }, "As-Built - Final Book on " + d.asBuiltDate + " "),
        h("button", { type: "button", class: "btn", "data-action": "clear-as-built", onclick: function () {
          ui.confirm("Clear the As-Built mark of " + d.docNo + "?", "Clear").then(function (ok) {
            if (ok) tryOp("markAsBuilt", { docId: d.id, date: null });
          });
        } }, "Clear As-Built"));
    }
    var date = h("input", { type: "date", class: "input", "aria-label": "As-Built date", value: st().today || EDMS.util.today() });
    return h("section", { class: "panel-actions as-built" },
      date,
      h("button", { type: "button", class: "btn btn-primary", "data-action": "mark-as-built", onclick: function () {
        tryOp("markAsBuilt", { docId: d.id, date: date.value });
      } }, "Mark As-Built - Final Book"));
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
      var ab = asBuiltSection(db, d);
      if (ab) p.appendChild(ab);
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
    timeline: timeline, timelineCount: timelineCount, noteLines: noteLines, saveNote: saveNote, friendlyError: friendlyError, saveField: saveField, asBuiltAction: asBuiltAction
  };
})(typeof window !== "undefined" ? window : globalThis);
