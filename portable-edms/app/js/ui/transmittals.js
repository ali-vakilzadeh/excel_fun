// Transmittals tab: the transmittal register (filter by direction and party, click for the
// items) and the four entry forms backed by EDMS.actions:
//   fromOriginator  incoming TR with new revisions and optional reply sheets
//   toReviewers     one outgoing TR per reviewer (A and/or B)
//   fromReviewer    incoming TR from A or B with one comment sheet per document
//   toOriginator    outgoing TR returning comments to the originator
// Forms are modals (they survive the view refresh after each change); data changes only
// through EDMS.app.commit. DOM is touched only inside functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var ACTION = {
    fromOriginator: "receiveFromOriginator", toReviewers: "sendToReviewers",
    fromReviewer: "receiveFromReviewer", toOriginator: "forwardToOriginator"
  };
  var TITLE = {
    fromOriginator: "Receive from originator", toReviewers: "Send to reviewers",
    fromReviewer: "Receive comments", toOriginator: "Forward to originator"
  };
  var LAST_DAY = "9999-12-31";

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  function err(code, msg) { var e = new Error(msg); e.code = code; return e; }
  function isBlank(v) { return v == null || String(v).trim() === ""; }
  function trimOrNull(v) { return isBlank(v) ? null : String(v).trim(); }
  function cmpRev(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : EDMS.util.naturalCompare(a.rev, b.rev); }

  // Per-document lookup tables, built once per click or per open form so that the presets stay
  // fast on large projects (a full scan per document took ~25 s for 10,000 documents). The
  // index reflects db at build time: build a new one after the data changes.
  function buildIndex(db) {
    var revs = Object.create(null), sent = Object.create(null), crs = Object.create(null), answered = Object.create(null);
    function push(map, k, v) { (map[k] || (map[k] = [])).push(v); }
    db.revisions.forEach(function (r) { push(revs, r.docId, r); });
    Object.keys(revs).forEach(function (k) { revs[k].sort(cmpRev); });
    db.transmittals.forEach(function (t) {
      if (t.direction !== "out") return;
      (t.items || []).forEach(function (it) { push(sent, it.docId, { toId: t.toId, date: t.date, revId: it.revId }); });
    });
    db.commentSheets.forEach(function (c) { push(crs, c.docId, c); });
    db.replySheets.forEach(function (r) { (r.answersCrsIds || []).forEach(function (id) { answered[id] = true; }); });
    return { revs: revs, sent: sent, crs: crs, answered: answered };
  }

  // Revisions of a document received on or before asOf, oldest first (the status engine's order).
  function revisionsOf(db, docId, asOf, ix) {
    var last = asOf || LAST_DAY;
    if (ix) return (ix.revs[docId] || []).filter(function (r) { return r.date && r.date <= last; });
    return db.revisions.filter(function (r) { return r.docId === docId && r.date && r.date <= last; }).sort(cmpRev);
  }
  function latestRevId(db, docId, asOf, ix) {
    var revs = revisionsOf(db, docId, asOf, ix);
    return revs.length ? revs[revs.length - 1].id : null;
  }

  function reviewerOfParty(db, partyId) {
    var rs = db.settings.reviewers;
    return ["A", "B"].filter(function (k) { return rs[k] && rs[k].partyId === partyId; })[0] || null;
  }

  // The revision still waiting with reviewer X: the latest revision (in revision order) sent to
  // X that X has not answered for that or a later revision. Same rule as the status engine.
  function pendingRevId(db, docId, x, asOf, ix) {
    var last = asOf || LAST_DAY;
    var revs = revisionsOf(db, docId, last, ix), order = Object.create(null);
    revs.forEach(function (r, i) { order[r.id] = i; });
    var partyId = db.settings.reviewers[x] && db.settings.reviewers[x].partyId;
    var maxSent = -1, maxAnswered = -1;
    function seeSent(toId, date, revId) {
      if (toId !== partyId || !(date <= last)) return;
      if (order[revId] !== undefined && order[revId] > maxSent) maxSent = order[revId];
    }
    if (ix) (ix.sent[docId] || []).forEach(function (s) { seeSent(s.toId, s.date, s.revId); });
    else {
      db.transmittals.forEach(function (t) {
        if (t.direction !== "out") return;
        (t.items || []).forEach(function (it) { if (it.docId === docId) seeSent(t.toId, t.date, it.revId); });
      });
    }
    (ix ? ix.crs[docId] || [] : db.commentSheets).forEach(function (c) {
      if (c.docId === docId && c.reviewer === x && c.date <= last && order[c.revId] !== undefined && order[c.revId] > maxAnswered) maxAnswered = order[c.revId];
    });
    return maxSent > maxAnswered ? revs[maxSent].id : null;
  }

  function pendingWith(db, x, asOf) {
    var out = [], ix = buildIndex(db);
    db.documents.forEach(function (d) {
      var revId = pendingRevId(db, d.id, x, asOf, ix);
      if (revId) out.push({ docId: d.id, revId: revId });
    });
    return out;
  }

  function byState(db, asOf, state, pred) {
    var all = EDMS.status.all(db, asOf || LAST_DAY), out = [];
    db.documents.forEach(function (d) {
      var s = all[d.id];
      if (s && s.state === state && s.latestRev && (!pred || pred(d))) out.push({ docId: d.id, revId: s.latestRev.id });
    });
    return out;
  }
  function withController(db, asOf) { return byState(db, asOf, "WITH_CTRL"); }
  function revisePreset(db, originatorId, asOf) {
    return byState(db, asOf, "REVISE", function (d) { return d.originatorId === originatorId; });
  }

  // Comment sheets of a document that need a reply: a non-approving result no reply answers yet.
  function openCrs(db, docId, ix) {
    var approves = Object.create(null);
    db.settings.lists.reviewResult.forEach(function (r) { approves[r.code] = r.approves === true; });
    var answered = ix ? ix.answered : Object.create(null);
    if (!ix) db.replySheets.forEach(function (r) { (r.answersCrsIds || []).forEach(function (id) { answered[id] = true; }); });
    return (ix ? ix.crs[docId] || [] : db.commentSheets).filter(function (c) { return c.docId === docId && !approves[c.result] && !answered[c.id]; })
      .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  }

  // 'A' -> 'B', '09' -> '10', '01' -> '02'; '' when there is no obvious next one.
  function suggestNextRev(rev) {
    if (rev == null || rev === "") return "A";
    var s = String(rev).trim();
    if (/^[0-9]+$/.test(s)) {
      var n = String(parseInt(s, 10) + 1);
      while (n.length < s.length) n = "0" + n;
      return n;
    }
    if (/^[A-Ya-y]$/.test(s)) return String.fromCharCode(s.charCodeAt(0) + 1);
    return "";
  }

  // Transmittal register rows, newest first. f = {dir: 'all'|'in'|'out', partyId}.
  function listRows(db, f) {
    f = f || {};
    var name = function (id) { return id ? EDMS.model.partyName(db, id) : ""; };
    return db.transmittals.filter(function (t) {
      if ((f.dir === "in" || f.dir === "out") && t.direction !== f.dir) return false;
      if (f.partyId && t.fromId !== f.partyId && t.toId !== f.partyId) return false;
      return true;
    }).map(function (t) {
      return { id: t.id, number: t.number, direction: t.direction, date: t.date, from: name(t.fromId), to: name(t.toId),
        purpose: t.purpose || "", count: (t.items || []).length, file: t.file || "", notes: t.notes || "" };
    }).sort(function (a, b) {
      return a.date < b.date ? 1 : a.date > b.date ? -1 : EDMS.util.naturalCompare(b.number, a.number);
    });
  }

  function docLabel(db, docId) {
    var d = EDMS.model.get(db, "documents", docId);
    return d ? d.docNo : docId;
  }

  // Form state -> the action's arguments. Throws {code, message} for problems the form can
  // see before the action runs: no documents, a document twice, a document without a revision.
  function buildArgs(db, kind, f) {
    var items = f.items || [];
    if (!EDMS.util.isIsoDate(f.date)) throw err("BAD_DATE", "Enter a valid date");
    if ((kind === "fromOriginator" || kind === "toOriginator") && isBlank(f.partyId)) throw err("REQUIRED", "Choose the originator");
    if (!items.length) throw err("REQUIRED", "Add at least one document");
    var seen = Object.create(null);
    items.forEach(function (it) {
      if (seen[it.docId]) throw err("DUPLICATE", docLabel(db, it.docId) + " is listed twice");
      seen[it.docId] = true;
      if (kind !== "fromOriginator" && isBlank(it.revId)) throw err("NO_REVISION", docLabel(db, it.docId) + " has no revision yet");
    });
    var common = { date: f.date, file: trimOrNull(f.file), notes: f.notes || "" };
    if (kind === "fromOriginator") {
      return { number: trimOrNull(f.number), date: f.date, fromId: f.partyId || null, purpose: f.purpose || "",
        file: common.file, notes: common.notes,
        items: items.map(function (it) {
          var o = { docId: it.docId, rev: String(it.rev == null ? "" : it.rev).trim(), purpose: it.purpose || "", file: trimOrNull(it.file) };
          if (it.reply) o.reply = { number: trimOrNull(it.replyNumber), answersCrsIds: (it.answersCrsIds || []).slice() };
          return o;
        }) };
    }
    if (kind === "toReviewers") {
      var numbers = {};
      (f.reviewers || []).forEach(function (k) { numbers[k] = trimOrNull((f.numbers || {})[k]); });
      return { date: f.date, reviewers: (f.reviewers || []).slice(), numbers: numbers, purpose: f.purpose || "",
        file: common.file, notes: common.notes,
        items: items.map(function (it) { return { docId: it.docId, revId: it.revId }; }) };
    }
    if (kind === "fromReviewer") {
      return { number: trimOrNull(f.number), date: f.date, reviewer: f.reviewer, file: common.file, notes: common.notes,
        items: items.map(function (it) {
          return { docId: it.docId, revId: it.revId, result: it.result, crsNumber: trimOrNull(it.crsNumber), file: trimOrNull(it.file) };
        }) };
    }
    if (kind === "toOriginator") {
      return { number: trimOrNull(f.number), date: f.date, toId: f.partyId || null, purpose: f.purpose || "",
        file: common.file, notes: common.notes,
        items: items.map(function (it) { return { docId: it.docId, revId: it.revId }; }) };
    }
    throw err("BAD_KIND", "Unknown form '" + kind + "'");
  }

  // ---- UI -----------------------------------------------------------------------------------
  var filt = { dir: "all", partyId: "" };

  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function editing() { return st().mode === "edit"; }
  function friendly(e) { return ui.docPanel ? ui.docPanel.friendlyError(e) : String((e && e.message) || e); }
  function opts(list, current, blank) {
    var out = blank != null ? [h("option", { value: "" }, blank)] : [];
    list.forEach(function (o) { out.push(h("option", { value: o.value, selected: o.value === current }, o.label)); });
    return out;
  }
  function originatorParties(db) {
    return db.settings.parties.filter(function (p) { return p.kind === "originator" || p.kind === "other"; })
      .map(function (p) { return { value: p.id, label: p.name }; });
  }
  function enabledReviewers(db) {
    return ["A", "B"].filter(function (k) { return db.settings.reviewers[k].enabled; });
  }
  function fileCell(path) {
    if (!path) return "";
    var href = ui.docPanel ? ui.docPanel.fileHref(path) : null;
    return href ? h("a", { href: href, target: "_blank", rel: "noopener" }, path) : path;
  }

  function render(container) {
    var db = st().db;
    ui.clear(container);
    var rows = listRows(db, filt);
    var dirSel = h("select", { class: "select", "aria-label": "Direction", onchange: function (e) { filt.dir = e.target.value; render(container); } },
      opts([{ value: "all", label: "In and out" }, { value: "in", label: "Incoming" }, { value: "out", label: "Outgoing" }], filt.dir));
    var partySel = h("select", { class: "select", "aria-label": "Party", onchange: function (e) { filt.partyId = e.target.value; render(container); } },
      opts(db.settings.parties.map(function (p) { return { value: p.id, label: p.name }; }), filt.partyId, "All parties"));
    var tools = [h("div", { class: "tb-group" }, h("span", { class: "tb-label" }, "Show"), dirSel, partySel)];
    if (editing()) {
      tools.push(h("div", { class: "tb-group" }, Object.keys(TITLE).map(function (kind) {
        return h("button", { type: "button", class: "btn btn-small btn-primary", "data-form": kind, onclick: function () { openForm(kind); } }, TITLE[kind]);
      })));
    }
    tools.push(h("div", { class: "tb-group" }, h("button", { type: "button", class: "btn btn-small", onclick: function () {
      var name = EDMS.exporter.registerFilename(db, st().asOf).replace(/_register_/, "_transmittals_");
      ui.download(name, EDMS.exporter.transmittalsCsv(db), "text/csv;charset=utf-8");
    } }, "Export transmittals")));
    var filtered = filt.dir !== "all" || !!filt.partyId;
    tools.push(h("span", { class: "reg-count", id: "tr-count", role: "status", "data-count": rows.length },
      filtered ? rows.length + " of " + db.transmittals.length + " transmittals" : rows.length + " transmittals"));
    container.appendChild(h("div", { class: "toolbar", role: "toolbar", "aria-label": "Transmittal tools" }, tools));

    var wrap = h("div", { class: "table-wrap" });
    container.appendChild(wrap);
    if (!rows.length) {
      wrap.appendChild(h("div", { class: "empty" }, db.transmittals.length ? "No transmittals match." :
        "No transmittals yet." + (editing() ? " Start with Receive from originator." : "")));
      return;
    }
    var cols = ["Number", "Dir", "Date", "From", "To", "Purpose", "Docs", "File"];
    var tbody = h("tbody", null, rows.map(function (r) {
      return h("tr", { class: "doc-row tr-row", "data-tr": r.id },
        h("td", null, r.number), h("td", null, r.direction === "in" ? "In" : "Out"), h("td", null, r.date),
        h("td", null, r.from), h("td", null, r.to), h("td", null, r.purpose), h("td", { class: "num" }, String(r.count)),
        h("td", null, fileCell(r.file)));
    }));
    wrap.appendChild(h("table", { class: "reg list", onclick: function (e) {
      if (e.target.closest("a")) return;
      var tr = e.target.closest("tr[data-tr]");
      if (tr) openDetail(tr.getAttribute("data-tr"));
    } }, h("thead", null, h("tr", null, cols.map(function (c) { return h("th", { scope: "col" }, c); }))), tbody));
  }

  function inUseText(e, what) {
    if (e && e.code === "IN_USE") {
      var m = String(e.message), i = m.lastIndexOf("': ");
      return "This " + what + " cannot be deleted: " + (i >= 0 ? m.slice(i + 3) : m) + ".";
    }
    return friendly(e);
  }

  function openDetail(trId) {
    var db = st().db;
    var t = EDMS.model.get(db, "transmittals", trId);
    if (!t) return;
    var name = function (id) { return id ? EDMS.model.partyName(db, id) : "—"; };
    var revById = Object.create(null);
    db.revisions.forEach(function (r) { revById[r.id] = r; });
    var closeFn = null;
    var body = h("div", { class: "tr-detail" },
      h("dl", { class: "fields" },
        h("dt", null, "Direction"), h("dd", null, t.direction === "in" ? "Incoming" : "Outgoing"),
        h("dt", null, "Date"), h("dd", null, t.date),
        h("dt", null, "From"), h("dd", null, name(t.fromId)),
        h("dt", null, "To"), h("dd", null, name(t.toId)),
        t.purpose ? [h("dt", null, "Purpose"), h("dd", null, t.purpose)] : null,
        t.file ? [h("dt", null, "File"), h("dd", null, fileCell(t.file))] : null,
        t.notes ? [h("dt", null, "Notes"), h("dd", null, t.notes)] : null),
      h("table", { class: "reg items", "data-count": (t.items || []).length },
        h("thead", null, h("tr", null, h("th", null, "Doc No"), h("th", null, "Title"), h("th", null, "Rev"))),
        h("tbody", null, (t.items || []).map(function (it) {
          var d = EDMS.model.get(db, "documents", it.docId), r = revById[it.revId];
          return h("tr", null,
            h("td", null, d ? h("button", { type: "button", class: "linkish", onclick: function () {
              if (closeFn) closeFn();
              EDMS.bus.emit("doc:open", { docId: d.id });
            } }, d.docNo) : it.docId),
            h("td", null, d ? d.title || "" : ""), h("td", null, r ? r.rev : "?"));
        }))));
    var actions = [{ label: "Close", primary: true }];
    if (editing()) {
      actions.unshift({ label: "Delete transmittal", onClick: function (close) {
        ui.confirm("Delete transmittal " + t.number + "? This cannot be undone.", "Delete").then(function (yes) {
          if (!yes) return;
          try {
            EDMS.app.commit(function (db2) { EDMS.model.remove(db2, "transmittals", t.id); });
            close();
            ui.toast("Deleted " + t.number + ".", "info");
          } catch (e) { ui.toast(inUseText(e, "transmittal"), "error"); }
        });
      } });
    }
    closeFn = ui.modal({ title: "Transmittal " + t.number, body: body, actions: actions, wide: true });
  }

  // ---- entry forms ----------------------------------------------------------------------------
  function openForm(kind, preset) {
    if (!ACTION[kind]) throw err("BAD_KIND", "Unknown form '" + kind + "'");
    if (!editing()) { ui.toast("Switch to Edit mode to enter transmittals.", "warn"); return null; }
    var db = st().db, s = db.settings;
    var N = EDMS.numbering;
    var f = { date: EDMS.util.today(), number: "", partyId: "", purpose: "", file: "", notes: "", items: [],
      reviewers: enabledReviewers(db), numbers: {}, numbersEdited: {}, reviewer: enabledReviewers(db)[0] };
    var itemsTouched = false;
    // One index for the whole form: the db does not change while the form is open (Save closes it).
    var ix = null;
    function index() { return ix || (ix = buildIndex(db)); }
    var errBox = h("div", { class: "form-error", role: "alert", hidden: true });
    var itemsBox = h("div", { class: "items-box" });
    var numberInputs = {};

    function showError(msg) { errBox.hidden = !msg; ui.clear(errBox); if (msg) errBox.appendChild(g.document.createTextNode(msg)); }
    function num(key) { try { return N.nextNumber(db, key); } catch (e) { return ""; } }

    // -- toReviewers: one number per ticked reviewer, prefilled in sequence unless edited
    function refillNumbers() {
      var reserved = [];
      Object.keys(f.numbersEdited).forEach(function (k) { if (f.numbersEdited[k] && f.reviewers.indexOf(k) >= 0 && f.numbers[k]) reserved.push(f.numbers[k]); });
      ["A", "B"].forEach(function (k) {
        if (!numberInputs[k]) return;
        var on = f.reviewers.indexOf(k) >= 0;
        numberInputs[k].disabled = !on;
        if (!on || f.numbersEdited[k]) return;
        var n = "";
        try { n = N.nextNumber(db, "trOut", reserved); } catch (e) { n = ""; }
        reserved.push(n);
        f.numbers[k] = n;
        numberInputs[k].value = n;
      });
    }

    function revOptions(docId, current) {
      return revisionsOf(db, docId, f.date, index()).slice().reverse().map(function (r) {
        return h("option", { value: r.id, selected: r.id === current }, "Rev " + r.rev + (r.purpose ? " " + r.purpose : "") + " (" + r.date + ")");
      });
    }

    function defaultRevId(docId) {
      if (kind === "fromReviewer") return pendingRevId(db, docId, f.reviewer, f.date, index()) || latestRevId(db, docId, f.date, index());
      return latestRevId(db, docId, f.date, index());
    }

    function newItem(docId, revId) {
      var d = EDMS.model.get(db, "documents", docId);
      var it = { docId: docId, docNo: d.docNo, title: d.title || "" };
      if (kind === "fromOriginator") {
        var revs = revisionsOf(db, docId, null, index());
        var last = revs.length ? revs[revs.length - 1] : null;
        it.rev = suggestNextRev(last ? last.rev : null);
        it.purpose = f.purpose || (last ? last.purpose : "") || "";
        it.file = "";
        it.open = openCrs(db, docId, index());
        it.reply = it.open.length > 0;
        it.answersCrsIds = it.open.map(function (c) { return c.id; });
        it.replyNumber = "";
      } else {
        it.revId = revId || defaultRevId(docId);
        if (kind === "fromReviewer") { it.result = ""; it.crsNumber = ""; it.file = ""; }
      }
      return it;
    }

    function addDocs(list, touched) {
      var added = 0, skipped = [];
      list.forEach(function (x) {
        var docId = typeof x === "string" ? x : x.docId;
        if (!EDMS.model.get(db, "documents", docId)) return;
        if (f.items.some(function (it) { return it.docId === docId; })) { skipped.push(docLabel(db, docId)); return; }
        f.items.push(newItem(docId, typeof x === "string" ? null : x.revId));
        added++;
      });
      if (touched !== false) itemsTouched = true;
      paintItems();
      return { added: added, skipped: skipped };
    }

    function presetFill(list, what) {
      var r = addDocs(list);
      if (!r.added) ui.toast("No documents " + what + (r.skipped.length ? " that are not already listed." : "."), "warn");
    }

    // -- item grid
    function input(it, key, attrs) {
      return h("input", Object.assign({ type: "text", class: "input", value: it[key] || "", oninput: function (e) { it[key] = e.target.value; } }, attrs || {}));
    }
    function itemRow(it, i) {
      var cells = [h("td", null, h("strong", null, it.docNo), h("div", { class: "sub" }, it.title))];
      if (kind === "fromOriginator") {
        cells.push(h("td", null, input(it, "rev", { "aria-label": "Revision of " + it.docNo, style: { width: "5em" } })));
        cells.push(h("td", null, h("select", { class: "select", "aria-label": "Purpose of " + it.docNo, onchange: function (e) { it.purpose = e.target.value; } },
          opts(s.lists.issuePurpose.map(function (x) { return { value: x, label: x }; }), it.purpose, ""))));
        cells.push(h("td", null, input(it, "file", { placeholder: "files/...", "aria-label": "File of " + it.docNo })));
        var replyCell = h("td", null);
        var paintReply = function () {
          ui.clear(replyCell);
          replyCell.appendChild(h("label", null, h("input", { type: "checkbox", checked: it.reply, "aria-label": "Reply sheet for " + it.docNo,
            onchange: function (e) { it.reply = e.target.checked; paintReply(); } }), " Reply sheet"));
          if (!it.reply) return;
          replyCell.appendChild(input(it, "replyNumber", { placeholder: "number: auto", "aria-label": "Reply sheet number for " + it.docNo }));
          if (!it.open.length) { replyCell.appendChild(h("div", { class: "sub" }, "No open comment sheets")); return; }
          replyCell.appendChild(h("div", { class: "sub" }, "Answers:"));
          it.open.forEach(function (c) {
            replyCell.appendChild(h("label", { class: "check" }, h("input", { type: "checkbox", checked: it.answersCrsIds.indexOf(c.id) >= 0, onchange: function (e) {
              it.answersCrsIds = it.answersCrsIds.filter(function (id) { return id !== c.id; });
              if (e.target.checked) it.answersCrsIds.push(c.id);
            } }), " " + c.number + " (" + c.reviewer + " " + c.result + ")"));
          });
        };
        paintReply();
        cells.push(replyCell);
      } else {
        var revs = revisionsOf(db, it.docId, f.date, index());
        cells.push(h("td", null, revs.length ? h("select", { class: "select", "aria-label": "Revision of " + it.docNo,
          onchange: function (e) { it.revId = e.target.value; it.revTouched = true; } }, revOptions(it.docId, it.revId))
          : h("span", { class: "late" }, "no revision")));
        if (kind === "fromReviewer") {
          cells.push(h("td", null, h("select", { class: "select", "aria-label": "Result for " + it.docNo, onchange: function (e) { it.result = e.target.value; } },
            opts(s.lists.reviewResult.map(function (r) { return { value: r.code, label: r.code + " – " + r.label }; }), it.result, "Result…"))));
          cells.push(h("td", null, input(it, "crsNumber", { placeholder: "auto", "aria-label": "Comment sheet number for " + it.docNo, style: { width: "9em" } })));
          cells.push(h("td", null, input(it, "file", { placeholder: "files/...", "aria-label": "Comment sheet file for " + it.docNo })));
        }
      }
      cells.push(h("td", null, h("button", { type: "button", class: "btn btn-small", "aria-label": "Remove " + it.docNo, onclick: function () {
        f.items.splice(i, 1); itemsTouched = true; paintItems();
      } }, "×")));
      return h("tr", { "data-doc": it.docId }, cells);
    }
    function itemHeads() {
      if (kind === "fromOriginator") return ["Document", "Rev", "Purpose", "File", "Reply sheet", ""];
      if (kind === "fromReviewer") return ["Document", "Revision", "Result", "CRS number", "CRS file", ""];
      return ["Document", "Revision", ""];
    }
    function paintItems() {
      ui.clear(itemsBox);
      if (!f.items.length) { itemsBox.appendChild(h("div", { class: "sub empty-items" }, "No documents yet. Add them by Doc No, from the register selection, or with the button above.")); return; }
      itemsBox.appendChild(h("table", { class: "reg items", "data-count": f.items.length },
        h("thead", null, h("tr", null, itemHeads().map(function (c) { return h("th", null, c); }))),
        h("tbody", null, f.items.map(itemRow))));
    }

    // -- picker
    var listId = "tr-doc-list";
    var pick = h("input", { type: "text", class: "input", list: listId, placeholder: "Doc No", "aria-label": "Add document by Doc No",
      onkeydown: function (e) { if (e.key === "Enter") { e.preventDefault(); addTyped(); } } });
    function addTyped() {
      var v = pick.value.trim();
      if (!v) return;
      var d = EDMS.model.findDocByNo(db, v);
      if (!d) { showError("No document '" + v + "' in the register."); return; }
      showError("");
      var r = addDocs([d.id]);
      if (r.skipped.length) showError(d.docNo + " is already listed.");
      pick.value = "";
      pick.focus();
    }
    var datalist = h("datalist", { id: listId }, db.documents.map(function (d) { return h("option", { value: d.docNo }, d.title || ""); }));
    var selIds = ui.register && ui.register.selectedDocIds ? ui.register.selectedDocIds() : [];
    var pickerTools = [pick, datalist, h("button", { type: "button", class: "btn", onclick: addTyped }, "Add"),
      h("button", { type: "button", class: "btn", disabled: !selIds.length, title: "Documents ticked in the register",
        onclick: function () { presetFill(ui.register.selectedDocIds(), "are ticked in the register"); } }, "Add selected from register (" + selIds.length + ")")];
    if (kind === "toReviewers") pickerTools.push(h("button", { type: "button", class: "btn", onclick: function () { presetFill(withController(db, f.date), "are waiting with the controller"); } }, "Add all with controller"));
    if (kind === "fromReviewer") pickerTools.push(h("button", { type: "button", class: "btn", onclick: function () { presetFill(pendingWith(db, f.reviewer, f.date), "are pending with this reviewer"); } }, "Add all pending with this reviewer"));
    if (kind === "toOriginator") pickerTools.push(h("button", { type: "button", class: "btn", onclick: function () {
      if (!f.partyId) { showError("Choose the originator first."); return; }
      presetFill(revisePreset(db, f.partyId, f.date), "of this originator are waiting for a revision");
    } }, "Add all to revise"));

    // -- header fields
    function row(label, control) { return h("label", { class: "frow" }, h("span", { class: "field-label" }, label), control); }
    function textField(key, attrs) {
      return h("input", Object.assign({ type: "text", class: "input", value: f[key], oninput: function (e) { f[key] = e.target.value; } }, attrs || {}));
    }
    var head = [];
    if (kind === "toReviewers") {
      var revBox = h("div", { class: "rev-pick" });
      enabledReviewers(db).forEach(function (k) {
        numberInputs[k] = h("input", { type: "text", class: "input", "aria-label": "Number for reviewer " + k, oninput: function (e) {
          f.numbers[k] = e.target.value; f.numbersEdited[k] = true;
        } });
        revBox.appendChild(h("div", { class: "rev-line" },
          h("label", null, h("input", { type: "checkbox", checked: true, value: k, "aria-label": "Send to reviewer " + k, onchange: function (e) {
            f.reviewers = enabledReviewers(db).filter(function (x) { return x === k ? e.target.checked : f.reviewers.indexOf(x) >= 0; });
            refillNumbers();
          } }), " " + k + " – " + s.reviewers[k].name), numberInputs[k]));
      });
      head.push(row("Send to (one transmittal each)", revBox));
    } else {
      f.number = num(kind === "toOriginator" ? "trOut" : "trIn");
      head.push(row("Number", textField("number", { "aria-label": "Transmittal number" })));
    }
    head.push(row("Date", h("input", { type: "date", class: "input", value: f.date, "aria-label": "Date", onchange: function (e) {
      f.date = e.target.value;   // kept even when invalid, so Save refuses it instead of using the old date
      if (EDMS.util.isIsoDate(f.date)) { f.items.forEach(function (it) { if (it.revId !== undefined && !it.revTouched) it.revId = defaultRevId(it.docId); }); paintItems(); }
    } })));
    if (kind === "fromOriginator" || kind === "toOriginator") {
      head.push(row(kind === "fromOriginator" ? "From" : "To", h("select", { class: "select", "aria-label": "Originator", onchange: function (e) {
        f.partyId = e.target.value;
        if (kind === "toOriginator" && f.partyId && (!f.items.length || !itemsTouched)) {
          f.items = [];
          addDocs(revisePreset(db, f.partyId, f.date), false);
        }
      } }, opts(originatorParties(db), f.partyId, "Choose…"))));
    }
    if (kind === "fromReviewer") {
      head.push(row("From reviewer", h("select", { class: "select", "aria-label": "Reviewer", onchange: function (e) {
        f.reviewer = e.target.value;
        f.items.forEach(function (it) { if (!it.revTouched) it.revId = defaultRevId(it.docId); });
        paintItems();
      } }, opts(enabledReviewers(db).map(function (k) { return { value: k, label: k + " – " + s.reviewers[k].name }; }), f.reviewer))));
    }
    if (kind !== "fromReviewer") {
      head.push(row("Purpose", h("select", { class: "select", "aria-label": "Purpose", onchange: function (e) {
        f.purpose = e.target.value;
        if (kind === "fromOriginator") { f.items.forEach(function (it) { if (!it.purpose) it.purpose = f.purpose; }); paintItems(); }
      } }, opts(s.lists.issuePurpose.map(function (x) { return { value: x, label: x }; }), f.purpose, ""))));
    }
    head.push(row("Transmittal file", textField("file", { placeholder: "files/...", "aria-label": "Transmittal file" })));
    head.push(row("Notes", textField("notes", { "aria-label": "Notes" })));

    var body = h("form", { class: "tr-form", "data-kind": kind, onsubmit: function (e) { e.preventDefault(); } },
      h("div", { class: "form-grid" }, head),
      h("h3", { class: "form-sub" }, "Documents"),
      h("div", { class: "picker" }, pickerTools),
      itemsBox, errBox);

    function submit(close) {
      showError("");
      var args, result;
      try {
        if (kind === "fromReviewer" && f.items.some(function (it) { return !it.result; })) throw err("REQUIRED", "Choose a result for every document");
        if (kind === "fromOriginator" && f.items.some(function (it) { return isBlank(it.rev) || !it.purpose; })) throw err("REQUIRED", "Every document needs a revision and a purpose");
        args = buildArgs(db, kind, f);
        result = EDMS.app.commit(function (db2) { return EDMS.actions[ACTION[kind]](db2, args); });
      } catch (e) {
        ix = null;   // a refused action changes nothing, but never trust an index across a commit
        showError(friendly(e));
        return;
      }
      close();
      var trs = Array.isArray(result) ? result : [result.tr || result];
      ui.toast("Saved " + trs.map(function (t) { return t.number; }).join(", ") + " with " + f.items.length + (f.items.length === 1 ? " document." : " documents."), "info");
    }

    var close = ui.modal({ title: TITLE[kind], body: body, wide: true,
      actions: [{ label: "Cancel" }, { label: "Save transmittal", primary: true, onClick: submit }] });
    if (kind === "toReviewers") refillNumbers();
    if (preset && preset.docIds && preset.docIds.length) addDocs(preset.docIds);
    else paintItems();
    return close;
  }

  ui.transmittals = {
    ACTION: ACTION, TITLE: TITLE,
    listRows: listRows, buildArgs: buildArgs, buildIndex: buildIndex, revisionsOf: revisionsOf, latestRevId: latestRevId,
    pendingRevId: pendingRevId, pendingWith: pendingWith, withController: withController,
    revisePreset: revisePreset, openCrs: openCrs, suggestNextRev: suggestNextRev, reviewerOfParty: reviewerOfParty,
    render: render, openForm: openForm, openDetail: openDetail
  };
  if (ui.registerTab) ui.registerTab({ id: "transmittals", label: "Transmittals", render: render, refresh: render });
})(typeof window !== "undefined" ? window : globalThis);
