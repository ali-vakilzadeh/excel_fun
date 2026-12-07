// Sheets tab: comment sheet (CRS) and reply sheet (RPL) registers. A comment sheet is open when
// its result does not count as approval and no reply sheet answers it. For the DCC a row opens
// an edit dialog (date, result, file) with Delete, saved as server ops (record.update with the
// previous values as base, record.remove); deleting a CRS that a reply answers is refused by the
// model (IN_USE). DOM is touched only inside functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  function err(code, msg) { var e = new Error(msg); e.code = code; return e; }
  function isBlank(v) { return v == null || String(v).trim() === ""; }
  function newestFirst(a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : EDMS.util.naturalCompare(b.number, a.number); }

  function lookups(db) {
    var docs = Object.create(null), revs = Object.create(null), crs = Object.create(null);
    db.documents.forEach(function (d) { docs[d.id] = d; });
    db.revisions.forEach(function (r) { revs[r.id] = r; });
    db.commentSheets.forEach(function (c) { crs[c.id] = c; });
    return { docs: docs, revs: revs, crs: crs };
  }

  // f = {openOnly}
  function crsRows(db, f) {
    f = f || {};
    var L = lookups(db);
    var approves = Object.create(null);
    db.settings.lists.reviewResult.forEach(function (r) { approves[r.code] = r.approves === true; });
    var answeredBy = Object.create(null);
    db.replySheets.slice().sort(function (a, b) { return -newestFirst(a, b); }).forEach(function (r) {
      (r.answersCrsIds || []).forEach(function (id) { (answeredBy[id] = answeredBy[id] || []).push(r.number); });
    });
    var reviewers = db.settings.reviewers;
    return db.commentSheets.map(function (c) {
      var d = L.docs[c.docId], r = L.revs[c.revId], by = answeredBy[c.id] || [];
      return { id: c.id, number: c.number, date: c.date, docId: c.docId, docNo: d ? d.docNo : c.docId, rev: r ? r.rev : "?",
        reviewer: c.reviewer, reviewerName: reviewers[c.reviewer] ? reviewers[c.reviewer].name : c.reviewer,
        result: c.result, answeredBy: by.join(", "), open: !approves[c.result] && !by.length, file: c.file || "" };
    }).filter(function (r) { return !f.openOnly || r.open; }).sort(newestFirst);
  }

  function rplRows(db) {
    var L = lookups(db);
    return db.replySheets.map(function (c) {
      var d = L.docs[c.docId], r = L.revs[c.revId];
      return { id: c.id, number: c.number, date: c.date, docId: c.docId, docNo: d ? d.docNo : c.docId, rev: r ? r.rev : "?",
        answers: (c.answersCrsIds || []).map(function (id) { return L.crs[id] ? L.crs[id].number : id; }).join(", "), file: c.file || "" };
    }).sort(newestFirst);
  }

  function checkDate(date) {
    if (!EDMS.util.isIsoDate(date)) throw err("BAD_DATE", "Date '" + date + "' is not a valid date");
  }
  function crsPatch(db, f) {
    checkDate(f.date);
    if (!db.settings.lists.reviewResult.some(function (r) { return r.code === f.result; })) {
      throw err("BAD_RESULT", "Result '" + f.result + "' is not in the review result list");
    }
    return { date: f.date, result: f.result, file: isBlank(f.file) ? null : String(f.file).trim() };
  }
  function rplPatch(f) {
    checkDate(f.date);
    return { date: f.date, file: isBlank(f.file) ? null : String(f.file).trim() };
  }

  // ---- UI -----------------------------------------------------------------------------------
  var which = "crs";       // 'crs' | 'rpl'
  var openOnly = false;

  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function editing() { return st().mode === "edit"; }
  function friendly(e) { return ui.docPanel ? ui.docPanel.friendlyError(e) : String((e && e.message) || e); }
  function fileCell(path) { return path ? ui.fileLink(path) : ""; }

  // The two changes a sheet takes, as server ops (they throw the local run's refusal).
  function removeSheet(coll, rec) {
    return EDMS.app.op("record.remove", { coll: coll, id: rec.id });
  }
  function saveSheet(coll, rec, patch) {
    return EDMS.app.op("record.update", { coll: coll, id: rec.id, patch: patch, base: ui.baseFor(rec, patch) });
  }

  function render(container) {
    var db = st().db;
    ui.clear(container);
    var crs = crsRows(db, { openOnly: openOnly }), rpl = rplRows(db);
    function switcher(key, id, label, rows, total) {
      return h("button", { type: "button", class: "btn btn-small" + (which === key ? " btn-primary" : ""), id: id, "data-count": rows.length,
        "aria-pressed": which === key ? "true" : "false", onclick: function () { which = key; render(container); } },
        label + " (" + (rows.length === total ? total : rows.length + " of " + total) + ")");
    }
    var tools = [
      h("div", { class: "tb-group" },
        switcher("crs", "crs-count", "Comment sheets", crs, db.commentSheets.length),
        switcher("rpl", "rpl-count", "Reply sheets", rpl, db.replySheets.length)),
      which === "crs" ? h("div", { class: "tb-group" }, h("label", null, h("input", { type: "checkbox", checked: openOnly,
        onchange: function (e) { openOnly = e.target.checked; render(container); } }), " Open only (no approval, no reply yet)")) : null,
      h("div", { class: "tb-group" }, h("button", { type: "button", class: "btn btn-small", onclick: function () {
        var name = EDMS.exporter.registerFilename(db, st().asOf).replace(/_register_/, "_sheets_");
        ui.download(name, EDMS.exporter.sheetsCsv(db), "text/csv;charset=utf-8");
      } }, "Export sheets"))
    ];
    container.appendChild(h("div", { class: "toolbar", role: "toolbar", "aria-label": "Sheet tools" }, tools));
    var wrap = h("div", { class: "table-wrap" });
    container.appendChild(wrap);

    var rows = which === "crs" ? crs : rpl;
    if (!rows.length) {
      wrap.appendChild(h("div", { class: "empty" }, which === "crs"
        ? (openOnly && db.commentSheets.length ? "No open comment sheets." : "No comment sheets yet. They are entered with Receive comments on the Transmittals tab.")
        : "No reply sheets yet. They are entered with Receive from originator on the Transmittals tab."));
      return;
    }
    var heads = which === "crs" ? ["Number", "Date", "Doc No", "Rev", "Reviewer", "Result", "Answered by", "File"]
      : ["Number", "Date", "Doc No", "New rev", "Answers", "File"];
    var body = h("tbody", null, rows.map(function (r) {
      var cells = which === "crs"
        ? [r.number, r.date, r.docNo, r.rev, r.reviewer + " – " + r.reviewerName, r.result,
          r.answeredBy ? r.answeredBy : r.open ? h("span", { class: "late" }, "open") : "", fileCell(r.file)]
        : [r.number, r.date, r.docNo, r.rev, r.answers, fileCell(r.file)];
      return h("tr", { class: "doc-row sheet-row " + which + "-row", "data-id": r.id },
        cells.map(function (c) { return h("td", null, c); }));
    }));
    wrap.appendChild(h("table", { class: "reg list", onclick: function (e) {
      if (e.target.closest("a")) return;
      var tr = e.target.closest("tr[data-id]");
      if (!tr) return;
      if (editing()) editDialog(which, tr.getAttribute("data-id"));
      else {
        var rec = EDMS.model.get(db, which === "crs" ? "commentSheets" : "replySheets", tr.getAttribute("data-id"));
        if (rec) EDMS.bus.emit("doc:open", { docId: rec.docId });
      }
    } }, h("thead", null, h("tr", null, heads.map(function (c) { return h("th", { scope: "col" }, c); }))), body));
  }

  function editDialog(kind, id) {
    var db = st().db, coll = kind === "crs" ? "commentSheets" : "replySheets";
    var rec = EDMS.model.get(db, coll, id);
    if (!rec) return;
    var doc = EDMS.model.get(db, "documents", rec.docId);
    var errBox = h("div", { class: "form-error", role: "alert", hidden: true });
    function showError(msg) { errBox.hidden = !msg; ui.clear(errBox); if (msg) errBox.appendChild(g.document.createTextNode(msg)); }
    var date = h("input", { type: "date", class: "input", value: rec.date, "aria-label": "Date" });
    var file = h("input", { type: "text", class: "input", value: rec.file || "", placeholder: "files/...", "aria-label": "File" });
    var result = kind === "crs" ? h("select", { class: "select", "aria-label": "Result" }, db.settings.lists.reviewResult.map(function (r) {
      return h("option", { value: r.code, selected: r.code === rec.result }, r.code + " – " + r.label);
    })) : null;
    function row(label, control) { return h("label", { class: "frow row" }, h("span", { class: "field-label" }, label), control); }
    var body = h("div", null,
      h("p", { class: "sub" }, (doc ? doc.docNo + " " + (doc.title || "") : rec.docId)),
      row("Date", date), result ? row("Result", result) : null, row("File", file), errBox);
    ui.modal({
      title: (kind === "crs" ? "Comment sheet " : "Reply sheet ") + rec.number,
      body: body,
      actions: [
        { label: "Delete", onClick: function (close) {
          ui.confirm("Delete " + rec.number + "? This cannot be undone.", "Delete").then(function (yes) {
            if (!yes) return;
            try {
              removeSheet(coll, rec);
              close();
              ui.toast("Deleted " + rec.number + ".", "info");
            } catch (e) {
              showError(e && e.code === "IN_USE" ? rec.number + " cannot be deleted: a reply sheet answers it. Delete or change that reply sheet first." : friendly(e));
            }
          });
        } },
        { label: "Cancel" },
        { label: "Save", primary: true, onClick: function (close) {
          try {
            var patch = kind === "crs" ? crsPatch(db, { date: date.value, result: result.value, file: file.value }) : rplPatch({ date: date.value, file: file.value });
            saveSheet(coll, rec, patch);
          } catch (e) { showError(friendly(e)); return; }
          close();
          ui.toast("Saved " + rec.number + ".", "info");
        } }
      ]
    });
  }

  ui.sheets = { crsRows: crsRows, rplRows: rplRows, crsPatch: crsPatch, rplPatch: rplPatch, render: render,
    removeSheet: removeSheet, saveSheet: saveSheet };
  if (ui.registerTab) ui.registerTab({ id: "sheets", label: "Sheets", render: render, refresh: render, roles: ["dcc", "agent", "client", "viewer", "sysadmin"] });
})(typeof window !== "undefined" ? window : globalThis);
