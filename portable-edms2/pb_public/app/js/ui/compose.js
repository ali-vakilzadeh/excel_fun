// Compose transmittal (spec 6 step 1): a vendor, or the review agent for its own documents,
// submits documents with files. One row per document: a new revision (the next one suggested),
// an issue purpose, files (the first is the main file) and an optional reply sheet with its own
// file; then a cover file and notes. Send uploads everything in one request
// (EDMS.app.send('submit')); the server numbers the transmittal and dates it today. The form
// stays open with its rows when the server refuses. DOM is touched only inside functions, so
// the file loads in Node.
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
    var sending = false, close = null;

    function showErr(msg) { errBox.textContent = msg || ""; errBox.hidden = !msg; }

    function addDoc(id) {
      var c = byId[id];
      if (!c || f.items.some(function (it) { return it.docId === id; })) return;
      var answers = defaultAnswers(db, id);
      f.items.push({ docId: id, docNo: c.docNo, title: c.title, state: c.state, code: c.code, rev: suggestRev(c.latestRev),
        purpose: purposes[0] || "", files: [], reply: { on: false, answersCrsIds: answers, file: null } });
    }

    function fileList(list, onRemove) {
      return h("ul", { class: "plain-list file-list" }, list.map(function (file, i) {
        return h("li", null, (i === 0 && onRemove ? h("span", { class: "sub" }, "Main: ") : null), file.name + " ",
          h("span", { class: "sub" }, sizeText(file.size)), " ",
          onRemove ? h("button", { type: "button", class: "linkish", "aria-label": "Remove " + file.name, onclick: function () { onRemove(i); } }, "remove") : null);
      }));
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
            if (it.reply.file) replyCell.appendChild(fileList([it.reply.file], function () { it.reply.file = null; paintReply(); }));
            else {
              replyCell.appendChild(h("input", { type: "file", accept: ACCEPT, "aria-label": "Reply sheet file for " + it.docNo, onchange: function (e) {
                if (e.target.files && e.target.files[0]) { it.reply.file = e.target.files[0]; paintReply(); }
              } }));
            }
          }
          paintReply();
          var filesCell = h("td", { class: "files-cell" });
          function paintFiles() {
            ui.clear(filesCell);
            if (it.files.length) filesCell.appendChild(fileList(it.files, function (i) { it.files.splice(i, 1); paintFiles(); }));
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

    var coverBox = h("div", { class: "cover-box" });
    function paintCover() {
      ui.clear(coverBox);
      if (f.cover) coverBox.appendChild(fileList([f.cover], function () { f.cover = null; paintCover(); }));
      else coverBox.appendChild(h("input", { type: "file", accept: ACCEPT, "aria-label": "Cover file", onchange: function (e) {
        if (e.target.files && e.target.files[0]) { f.cover = e.target.files[0]; paintCover(); }
      } }));
    }
    paintCover();

    function send(closeFn) {
      if (sending) return;
      var built;
      try { built = buildSubmitArgs(f); } catch (e) { showErr(e.message); return; }
      showErr("");
      var p;
      try { p = EDMS.app.send("submit", built.args, built.files); } catch (e) { showErr(friendly(e)); return; }
      sending = true;
      p.then(function (res) {
        sending = false;
        closeFn();
        if (st().stale) EDMS.app.refresh();
        var tr = res && res.tr;
        ui.toast("Sent " + (tr ? tr.number + " " : "") + "with " + f.items.length + (f.items.length === 1 ? " document." : " documents."), "info");
      }, function (e) {
        sending = false;
        showErr(friendly(e));
      });
    }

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

  ui.compose = { ACCEPT: ACCEPT, suggestRev: suggestRev, submittable: submittable, defaultAnswers: defaultAnswers,
    buildSubmitArgs: buildSubmitArgs, openSubmit: openSubmit };
})(typeof window !== "undefined" ? window : globalThis);
