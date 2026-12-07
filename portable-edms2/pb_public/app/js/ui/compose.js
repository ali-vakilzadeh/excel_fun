// Compose transmittal (spec 6 step 1): a vendor, or the review agent for its own documents,
// submits documents with files. One row per document: a new revision (the next one suggested),
// an issue purpose, files (the first is the main file) and an optional reply sheet with its own
// file; then a cover file and notes. Send uploads everything in one request
// (EDMS.app.send('submit')); the server numbers the transmittal and dates it today.
// Return comments (spec 6 step 3): a reviewer (agent or client) returns a result per document,
// with a comment sheet file unless the result approves, and a note (EDMS.app.send('returnComments')).
// Both forms stay open with their rows when the server refuses. DOM is touched only inside
// functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var ACCEPT = ".pdf,.dwg,.docx,.xlsx,.pptx";
  var DASH = " – ";

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  function err(code, msg) { var e = new Error(msg); e.code = code; return e; }
  function isBlank(v) { return v == null || String(v).trim() === ""; }
  function nat(a, b) { return EDMS.util.naturalCompare(a, b); }

  // The revision code to suggest after the latest revision: B -> C, 0 -> 1, none -> A.
  function suggestRev(latestRev) { return ui.transmittals.suggestNextRev(latestRev ? latestRev.rev : null); }

  // The user's party's documents it may submit now: with the originator (not issued, revise) or
  // closed (a re-issue). Not while with the controller or under review, as the server checks.
  function submittable(db, user, asOf) {
    var me = user && user.partyId;
    if (!me) return [];
    var all = EDMS.status.all(db, asOf || EDMS.util.today());
    return (db.documents || []).filter(function (d) {
      var s = all[d.id];
      if (d.originatorId !== me || !s) return false;
      if (s.ball === "Originator") return true;
      return s.closed && !s.reissuedRev;
    }).map(function (d) {
      var s = all[d.id];
      return { docId: d.id, docNo: d.docNo, title: d.title || "", latestRev: s.latestRev, state: s.stateLabel, code: s.state };
    }).sort(function (a, b) { return nat(a.docNo, b.docNo); });
  }

  // The comment sheets a reply answers by default: the latest forwarded sheet of each enabled
  // reviewer (the reviewer that originated the document does not review it).
  function defaultAnswers(db, docId) {
    var doc = EDMS.model.get(db, "documents", docId);
    if (!doc) return [];
    var rs = db.settings.reviewers || {};
    return ["A", "B"].filter(function (k) { return rs[k] && rs[k].enabled && rs[k].partyId !== doc.originatorId; }).map(function (k) {
      var list = (db.commentSheets || []).filter(function (c) { return c.docId === docId && c.reviewer === k && !!c.forwardedTrId; });
      list.sort(function (a, b) { return a.date !== b.date ? (a.date < b.date ? -1 : 1) : nat(a.number, b.number); });
      return list.length ? list[list.length - 1].id : null;
    }).filter(Boolean);
  }

  // The documents waiting for the user's reviewer slot, as the server checks (ops 'awaiting'):
  // the latest revision is pending with the slot and the slot has no sheet on it yet. Never the
  // user's own party's documents. Most days waiting first. statuses: optional status.all result.
  function reviewable(db, user, asOf, statuses) {
    var key = EDMS.roles.reviewerKey(db, user);
    if (!key) return [];
    var day = asOf || EDMS.util.today();
    var all = statuses || EDMS.status.all(db, day);
    return (db.documents || []).filter(function (d) { return d.originatorId !== user.partyId; }).map(function (d) {
      var s = all[d.id], r = s && s.reviewers && s.reviewers[key];
      if (!r || !r.pending || !s.latestRev) return null;
      var revId = s.latestRev.id;
      if ((db.commentSheets || []).some(function (c) { return c.revId === revId && c.reviewer === key; })) return null;
      return { docId: d.id, docNo: d.docNo, title: d.title || "", revId: revId, rev: s.latestRev.rev,
        originator: EDMS.model.partyName(db, d.originatorId) || "", sentDate: r.sentDate, trNumber: r.sentTrNumber,
        days: r.sentDate ? EDMS.util.daysBetween(r.sentDate, day) : null };
    }).filter(Boolean).sort(function (a, b) {
      var da = a.days == null ? -1 : a.days, db_ = b.days == null ? -1 : b.days;
      return da !== db_ ? db_ - da : nat(a.docNo, b.docNo);
    });
  }

  // Form state -> {args, files}. f = {items: [{docId, docNo, rev, purpose, files: [File..],
  // reply: {on, answersCrsIds, file}}], cover: File|null, notes}. Uploads are numbered f1, f2..
  // in order: each document's files, then its reply sheet file (optional); the cover last.
  function buildSubmitArgs(f) {
    var items = (f && f.items) || [];
    if (!items.length) throw err("REQUIRED", "Add at least one document");
    var files = {}, n = 0;
    function ref(file) { n += 1; var k = "f" + n; files[k] = file; return { upload: k }; }
    items.forEach(function (it) {
      if (isBlank(it.rev)) throw err("REQUIRED", "Enter the revision for " + it.docNo);
      if (!it.files || !it.files.length) throw err("REQUIRED", "Add at least one file for " + it.docNo);
    });
    var out = items.map(function (it) {
      var o = { docId: it.docId, rev: String(it.rev).trim(), purpose: String(it.purpose == null ? "" : it.purpose).trim(), files: it.files.map(ref) };
      if (it.reply && it.reply.on) o.reply = { answersCrsIds: (it.reply.answersCrsIds || []).slice(), file: it.reply.file ? ref(it.reply.file) : null };
      return o;
    });
    var args = { items: out, file: f.cover ? ref(f.cover) : null, notes: String(f.notes == null ? "" : f.notes) };
    return { args: args, files: files };
  }

  // Return form state -> {args, files}. f = {items: [{docId, docNo, revId, result, file, note}],
  // cover, notes}; resultList = settings.lists.reviewResult. Uploads f1.. in document order, the
  // cover last.
  function buildReturnArgs(f, resultList) {
    var items = (f && f.items) || [];
    if (!items.length) throw err("REQUIRED", "Add at least one document");
    var approves = Object.create(null);
    (resultList || []).forEach(function (r) { approves[r.code] = !!r.approves; });
    items.forEach(function (it) {
      if (isBlank(it.result)) throw err("REQUIRED", "Choose the result for " + it.docNo);
      if (!it.file && !approves[String(it.result).trim()]) throw err("REQUIRED", "Add the comment sheet file for " + it.docNo);
    });
    var files = {}, n = 0;
    function ref(file) { n += 1; var k = "f" + n; files[k] = file; return { upload: k }; }
    var out = items.map(function (it) {
      return { docId: it.docId, revId: it.revId, result: String(it.result).trim(), file: it.file ? ref(it.file) : null,
        note: String(it.note == null ? "" : it.note).trim() };
    });
    return { args: { items: out, file: f.cover ? ref(f.cover) : null, notes: String(f.notes == null ? "" : f.notes) }, files: files };
  }

  // ---- UI -----------------------------------------------------------------------------------
  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function friendly(e) {
    if (e && e.code === "AUTH") return "You had to log in again, so nothing was sent. Press Send to send it now.";
    return ui.docPanel ? ui.docPanel.friendlyError(e) : String((e && e.message) || e);
  }
  function sizeText(n) {
    if (n == null) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }
  function fileList(list, onRemove, mainFirst) {
    return h("ul", { class: "plain-list file-list" }, list.map(function (file, i) {
      return h("li", null, (i === 0 && mainFirst ? h("span", { class: "sub" }, "Main: ") : null), file.name + " ",
        h("span", { class: "sub" }, sizeText(file.size)), " ",
        onRemove ? h("button", { type: "button", class: "linkish", "aria-label": "Remove " + file.name, onclick: function () { onRemove(i); } }, "remove") : null);
    }));
  }
  // One file input that turns into the chosen file with a 'remove' link. get/set read and write
  // the form state.
  function onePicker(label, get, set) {
    var box = h("div", { class: "one-file" });
    function paint() {
      ui.clear(box);
      if (get()) box.appendChild(fileList([get()], function () { set(null); paint(); }));
      else box.appendChild(h("input", { type: "file", accept: ACCEPT, "aria-label": label, onchange: function (e) {
        if (e.target.files && e.target.files[0]) { set(e.target.files[0]); paint(); }
      } }));
    }
    paint();
    return box;
  }
  // Sends a built form. Closes it and toasts only when the server accepts; a refusal stays in
  // the form (showErr). busy guards a second press while the request runs.
  function sender(opName, build, showErr, done) {
    var busy = false;
    return function (closeFn) {
      if (busy) return;
      var built;
      try { built = build(); } catch (e) { showErr(e.message); return; }
      showErr("");
      var p;
      try { p = EDMS.app.send(opName, built.args, built.files); } catch (e) { showErr(friendly(e)); return; }
      busy = true;
      p.then(function (res) {
        busy = false;
        closeFn();
        if (st().stale) EDMS.app.refresh();
        done(res, built);
      }, function (e) {
        busy = false;
        showErr(friendly(e));
      });
    };
  }
  function docsText(n) { return n + (n === 1 ? " document." : " documents."); }
  function crsNumbers(db, ids) {
    return ids.map(function (id) { var c = EDMS.model.get(db, "commentSheets", id); return c ? c.number : ""; }).filter(Boolean);
  }

  // openSubmit(docIds) -> close(): the form, with the given documents already listed.
  function openSubmit(docIds) {
    var s = st(), db = s.db, user = s.user;
    if (!EDMS.roles.isOriginatorRole(user)) { ui.toast("Only vendors and the review agent submit documents.", "warn"); return null; }
    var today = s.today || EDMS.util.today();
    var choices = submittable(db, user, today);
    var byId = Object.create(null);
    choices.forEach(function (c) { byId[c.docId] = c; });
    var purposes = db.settings.lists.issuePurpose || [];
    var f = { items: [], cover: null, notes: "" };
    var errBox = h("div", { class: "form-error", role: "alert", hidden: true });
    var itemsBox = h("div", { class: "items-box" });
    var pickSel = h("select", { class: "select", "aria-label": "Document to add" });
    var close = null;

    function showErr(msg) { errBox.textContent = msg || ""; errBox.hidden = !msg; }

    function addDoc(id) {
      var c = byId[id];
      if (!c || f.items.some(function (it) { return it.docId === id; })) return;
      var answers = defaultAnswers(db, id);
      f.items.push({ docId: id, docNo: c.docNo, title: c.title, state: c.state, code: c.code, rev: suggestRev(c.latestRev),
        purpose: purposes[0] || "", files: [], reply: { on: false, answersCrsIds: answers, file: null } });
    }

    function paintPicker() {
      ui.clear(pickSel);
      var left = choices.filter(function (c) { return !f.items.some(function (it) { return it.docId === c.docId; }); });
      pickSel.appendChild(h("option", { value: "" }, left.length ? "Choose a document…" : "No more documents to submit"));
      left.forEach(function (c) { pickSel.appendChild(h("option", { value: c.docId }, c.docNo + DASH + c.title + " (" + c.state + ")")); });
      pickSel.disabled = !left.length;
    }

    function paintItems() {
      ui.clear(itemsBox);
      paintPicker();
      if (!f.items.length) { itemsBox.appendChild(h("div", { class: "sub empty-items" }, "No documents yet. Choose them above.")); return; }
      itemsBox.appendChild(h("table", { class: "reg items compose-items", "data-count": f.items.length },
        h("thead", null, h("tr", null, ["Document", "Rev", "Purpose", "Files", "Reply sheet", ""].map(function (c) { return h("th", { scope: "col" }, c); }))),
        h("tbody", null, f.items.map(function (it, idx) {
          var replyCell = h("td", { class: "reply-cell" });
          function paintReply() {
            ui.clear(replyCell);
            replyCell.appendChild(h("label", { class: "check" }, h("input", { type: "checkbox", checked: it.reply.on, "aria-label": "Reply sheet for " + it.docNo,
              onchange: function (e) { it.reply.on = e.target.checked; paintReply(); } }), " Add a reply sheet"));
            if (!it.reply.on) return;
            var nos = crsNumbers(db, it.reply.answersCrsIds);
            replyCell.appendChild(h("div", { class: "sub" }, nos.length ? "Answers " + nos.join(", ") : "No comment sheets received"));
            replyCell.appendChild(onePicker("Reply sheet file for " + it.docNo, function () { return it.reply.file; }, function (v) { it.reply.file = v; }));
          }
          paintReply();
          var filesCell = h("td", { class: "files-cell" });
          function paintFiles() {
            ui.clear(filesCell);
            if (it.files.length) filesCell.appendChild(fileList(it.files, function (i) { it.files.splice(i, 1); paintFiles(); }, true));
            filesCell.appendChild(h("input", { type: "file", multiple: true, accept: ACCEPT, "aria-label": "Files for " + it.docNo, onchange: function (e) {
              var picked = Array.prototype.slice.call(e.target.files || []);
              it.files = it.files.concat(picked);
              paintFiles();
            } }));
          }
          paintFiles();
          return h("tr", { "data-doc": it.docId },
            h("td", null, h("strong", null, it.docNo), h("div", { class: "sub" }, it.title), h("span", { class: "state state-" + it.code }, it.state)),
            h("td", null, h("input", { type: "text", class: "input", value: it.rev, "aria-label": "Revision of " + it.docNo, oninput: function (e) { it.rev = e.target.value; } })),
            h("td", null, h("select", { class: "select", "aria-label": "Purpose of " + it.docNo, onchange: function (e) { it.purpose = e.target.value; } },
              purposes.map(function (p) { return h("option", { value: p, selected: p === it.purpose }, p); }))),
            filesCell, replyCell,
            h("td", null, h("button", { type: "button", class: "btn btn-small", "aria-label": "Remove " + it.docNo, onclick: function () {
              f.items.splice(idx, 1); paintItems();
            } }, "Remove")));
        }))));
    }

    var coverBox = onePicker("Cover file", function () { return f.cover; }, function (v) { f.cover = v; });
    var send = sender("submit", function () { return buildSubmitArgs(f); }, showErr, function (res) {
      var tr = res && res.tr;
      ui.toast("Sent " + (tr ? tr.number + " " : "") + "with " + docsText(f.items.length), "info");
    });

    var body = h("form", { class: "compose-form", "data-kind": "submit", onsubmit: function (e) { e.preventDefault(); } },
      h("p", { class: "sub" }, "The transmittal is numbered by the server and dated today (" + today + ")."),
      h("h3", { class: "form-sub" }, "Documents"),
      h("div", { class: "picker" }, pickSel, h("button", { type: "button", class: "btn", "data-action": "add-doc", onclick: function () {
        if (pickSel.value) { addDoc(pickSel.value); paintItems(); }
      } }, "Add")),
      itemsBox,
      h("h3", { class: "form-sub" }, "Transmittal"),
      h("div", { class: "form-grid" },
        h("div", { class: "frow" }, h("span", { class: "field-label" }, "Cover file (optional)"), coverBox),
        h("label", { class: "frow" }, h("span", { class: "field-label" }, "Notes"),
          h("textarea", { class: "input", rows: 2, "aria-label": "Notes", oninput: function (e) { f.notes = e.target.value; } }))),
      errBox);

    (docIds || []).forEach(addDoc);
    paintItems();
    close = ui.modal({ title: "Compose transmittal", body: body, wide: true,
      actions: [{ label: "Cancel" }, { label: "Send", primary: true, onClick: send }] });
    return close;
  }

  // openReturn(docIds) -> close(): the reviewer's return form, with the given documents listed.
  function openReturn(docIds) {
    var s = st(), db = s.db, user = s.user;
    if (!EDMS.roles.reviewerKey(db, user)) { ui.toast("Your account is not linked to a reviewer.", "warn"); return null; }
    var today = s.today || EDMS.util.today();
    var choices = reviewable(db, user, today);
    var byId = Object.create(null);
    choices.forEach(function (c) { byId[c.docId] = c; });
    var results = db.settings.lists.reviewResult || [];
    var approves = Object.create(null);
    results.forEach(function (r) { approves[r.code] = !!r.approves; });
    var f = { items: [], cover: null, notes: "" };
    var errBox = h("div", { class: "form-error", role: "alert", hidden: true });
    var itemsBox = h("div", { class: "items-box" });
    var pickSel = h("select", { class: "select", "aria-label": "Document to add" });

    function showErr(msg) { errBox.textContent = msg || ""; errBox.hidden = !msg; }

    function addDoc(id) {
      var c = byId[id];
      if (!c || f.items.some(function (it) { return it.docId === id; })) return;
      f.items.push({ docId: id, docNo: c.docNo, title: c.title, rev: c.rev, revId: c.revId, originator: c.originator, result: "", file: null, note: "" });
    }

    function paintPicker() {
      ui.clear(pickSel);
      var left = choices.filter(function (c) { return !f.items.some(function (it) { return it.docId === c.docId; }); });
      pickSel.appendChild(h("option", { value: "" }, left.length ? "Choose a document…" : "No more documents waiting for you"));
      left.forEach(function (c) { pickSel.appendChild(h("option", { value: c.docId }, c.docNo + " Rev " + c.rev + DASH + c.title)); });
      pickSel.disabled = !left.length;
    }

    function paintItems() {
      ui.clear(itemsBox);
      paintPicker();
      if (!f.items.length) { itemsBox.appendChild(h("div", { class: "sub empty-items" }, "No documents yet. Choose them above.")); return; }
      itemsBox.appendChild(h("table", { class: "reg items compose-items", "data-count": f.items.length },
        h("thead", null, h("tr", null, ["Document", "Result", "Comment sheet", "Note", ""].map(function (c) { return h("th", { scope: "col" }, c); }))),
        h("tbody", null, f.items.map(function (it, idx) {
          var hint = h("div", { class: "sub" });
          function paintHint() { hint.textContent = it.result && approves[it.result] ? "Optional for an approval" : "Required unless the result approves"; }
          paintHint();
          return h("tr", { "data-doc": it.docId },
            h("td", null, h("strong", null, it.docNo + " Rev " + it.rev), h("div", { class: "sub" }, it.title), h("div", { class: "sub" }, it.originator)),
            h("td", null, h("select", { class: "select", "aria-label": "Result for " + it.docNo, onchange: function (e) { it.result = e.target.value; paintHint(); } },
              [h("option", { value: "" }, "Choose…")].concat(results.map(function (r) {
                return h("option", { value: r.code, selected: r.code === it.result }, r.code + DASH + r.label);
              })))),
            h("td", null, onePicker("Comment sheet file for " + it.docNo, function () { return it.file; }, function (v) { it.file = v; }), hint),
            h("td", null, h("input", { type: "text", class: "input", value: it.note, "aria-label": "Note for " + it.docNo, oninput: function (e) { it.note = e.target.value; } })),
            h("td", null, h("button", { type: "button", class: "btn btn-small", "aria-label": "Remove " + it.docNo, onclick: function () {
              f.items.splice(idx, 1); paintItems();
            } }, "Remove")));
        }))));
    }

    var coverBox = onePicker("Cover file", function () { return f.cover; }, function (v) { f.cover = v; });
    var send = sender("returnComments", function () { return buildReturnArgs(f, results); }, showErr, function (res) {
      var tr = res && res.tr;
      ui.toast("Returned " + (tr ? tr.number + " " : "") + "with " + docsText(f.items.length), "info");
    });

    var body = h("form", { class: "compose-form", "data-kind": "return", onsubmit: function (e) { e.preventDefault(); } },
      h("p", { class: "sub" }, "The transmittal is numbered by the server and dated today (" + today + ")."),
      h("h3", { class: "form-sub" }, "Documents"),
      h("div", { class: "picker" }, pickSel, h("button", { type: "button", class: "btn", "data-action": "add-doc", onclick: function () {
        if (pickSel.value) { addDoc(pickSel.value); paintItems(); }
      } }, "Add")),
      itemsBox,
      h("h3", { class: "form-sub" }, "Transmittal"),
      h("div", { class: "form-grid" },
        h("div", { class: "frow" }, h("span", { class: "field-label" }, "Cover file (optional)"), coverBox),
        h("label", { class: "frow" }, h("span", { class: "field-label" }, "Notes"),
          h("textarea", { class: "input", rows: 2, "aria-label": "Notes", oninput: function (e) { f.notes = e.target.value; } }))),
      errBox);

    (docIds || []).forEach(addDoc);
    paintItems();
    return ui.modal({ title: "Return comments", body: body, wide: true,
      actions: [{ label: "Cancel" }, { label: "Send", primary: true, onClick: send }] });
  }

  ui.compose = { ACCEPT: ACCEPT, suggestRev: suggestRev, submittable: submittable, defaultAnswers: defaultAnswers,
    buildSubmitArgs: buildSubmitArgs, openSubmit: openSubmit, reviewable: reviewable, buildReturnArgs: buildReturnArgs,
    openReturn: openReturn };
})(typeof window !== "undefined" ? window : globalThis);
