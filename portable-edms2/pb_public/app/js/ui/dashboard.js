// My dashboard: the work lists of the logged-in user's role (spec 9). sections(db, user, asOf)
// is pure (tested in Node); render draws one table per section. A row click opens the document
// panel. Vendors (and the review agent for its own documents) compose a transmittal from the
// ticked 'Ball in my court' rows and request additions; reviewers (agent and client) return
// comments on the ticked documents waiting for them. DOM is touched only inside functions, so
// the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var DASH = " – ";

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  function nat(a, b) { return EDMS.util.naturalCompare(a, b); }
  function byNewest(dateKey, noKey) {
    return function (a, b) {
      if (a[dateKey] !== b[dateKey]) return a[dateKey] < b[dateKey] ? 1 : -1;
      return nat(b[noKey], a[noKey]);
    };
  }
  // The date part of a timestamp ('2026-02-06 07:15:00.000Z' -> '2026-02-06'); null when blank.
  function dayOf(ts) { return ts ? String(ts).slice(0, 10) : null; }

  function index(db) {
    var docs = Object.create(null), revs = Object.create(null), trs = Object.create(null);
    (db.documents || []).forEach(function (d) { docs[d.id] = d; });
    (db.revisions || []).forEach(function (r) { revs[r.id] = r; });
    (db.transmittals || []).forEach(function (t) { trs[t.id] = t; });
    return { docs: docs, revs: revs, trs: trs };
  }

  // The documents the user's party originated, with their status as of asOf.
  function ownDocs(db, user, statuses) {
    var me = user && user.partyId;
    if (!me) return [];
    return (db.documents || []).filter(function (d) { return d.originatorId === me; })
      .map(function (d) { return { doc: d, st: statuses[d.id] }; })
      .filter(function (x) { return !!x.st; });
  }

  function ballRows(own) {
    return own.filter(function (x) { return x.st.ball === "Originator"; }).map(function (x) {
      return { docId: x.doc.id, docNo: x.doc.docNo, title: x.doc.title || "", state: x.st.stateLabel, code: x.st.state,
        since: x.st.sinceDate, days: x.st.daysWaiting };
    }).sort(function (a, b) {
      var da = a.days == null ? -1 : a.days, db_ = b.days == null ? -1 : b.days;
      return da !== db_ ? db_ - da : nat(a.docNo, b.docNo);
    });
  }

  // Forwarded comment sheets on the user's own documents, newest forwarded first. 'New' when the
  // forwarding transmittal is dated on or after the day of the previous login (all are new on a
  // first login).
  function crsRows(db, user, ix) {
    var me = user && user.partyId, since = dayOf(user && user.previousLoginAt);
    return (db.commentSheets || []).filter(function (c) {
      var d = ix.docs[c.docId];
      return d && me && d.originatorId === me && !!c.forwardedTrId;
    }).map(function (c) {
      var d = ix.docs[c.docId], r = ix.revs[c.revId], fwd = ix.trs[c.forwardedTrId];
      var on = fwd ? fwd.date : null;
      return { id: c.id, number: c.number, docId: c.docId, docNo: d.docNo, rev: r ? r.rev : "", reviewer: c.reviewer,
        result: c.result, date: c.date, forwardedOn: on, file: c.file || null, isNew: !since || (!!on && on >= since) };
    }).sort(function (a, b) {
      if (a.forwardedOn !== b.forwardedOn) return (a.forwardedOn || "") < (b.forwardedOn || "") ? 1 : -1;
      return nat(a.number, b.number);
    });
  }

  // The user's party's submissions: incoming transmittals that brought revisions (not the review
  // agent's comment returns, which also come in from its party). State is the current state of
  // each document, or 'Superseded by Rev X' when a later revision followed.
  function submissionRows(db, user, ix, statuses) {
    var me = user && user.partyId, brought = Object.create(null);
    (db.revisions || []).forEach(function (r) { if (r.trInId) brought[r.trInId] = true; });
    return (db.transmittals || []).filter(function (t) { return me && t.direction === "in" && t.fromId === me && brought[t.id]; }).map(function (t) {
      var labels = [];
      (t.items || []).forEach(function (it) {
        var st = statuses[it.docId], l;
        if (!st) return;
        if (st.latestRev && it.revId && st.latestRev.id !== it.revId) l = "Superseded by Rev " + st.latestRev.rev;
        else l = st.stateLabel;
        if (labels.indexOf(l) < 0) labels.push(l);
      });
      var docNos = (t.items || []).map(function (it) { return ix.docs[it.docId] ? ix.docs[it.docId].docNo : ""; }).filter(Boolean);
      return { id: t.id, number: t.number, date: t.date, docs: (t.items || []).length, docNos: docNos, state: labels.join(", ") };
    }).sort(byNewest("date", "number"));
  }

  function additionRows(db, user) {
    var me = user && user.partyId;
    return (db.additionRequests || []).filter(function (a) { return me && a.partyId === me; }).map(function (a) {
      var f = a.fields || {}, dec = a.decision || {};
      return { id: a.id, number: a.number, date: a.date, docNo: f.docNo || "", title: f.title || "", state: a.state || "pending",
        reason: a.state === "rejected" ? dec.reason || "" : "" };
    }).sort(byNewest("date", "number"));
  }

  function section(id, title, rows, extra) {
    var s = { id: id, title: title, count: rows.length, rows: rows };
    Object.keys(extra || {}).forEach(function (k) { s[k] = extra[k]; });
    return s;
  }

  // The four originator sections, for the user's own party's documents.
  function originatorSections(db, user, asOf, statuses) {
    var ix = index(db);
    var own = ownDocs(db, user, statuses);
    var crs = crsRows(db, user, ix);
    return [
      section("ball", "Ball in my court", ballRows(own)),
      section("crs", "Comment sheets for me", crs, { newCount: crs.filter(function (r) { return r.isNew; }).length }),
      section("submissions", "My submissions", submissionRows(db, user, ix, statuses)),
      section("additions", "My addition requests", additionRows(db, user))
    ];
  }

  var RETURNED_MAX = 20;

  // The sheets the user's reviewer slot returned, newest first, the last RETURNED_MAX.
  function returnedRows(db, key, ix) {
    return (db.commentSheets || []).filter(function (c) { return c.reviewer === key; }).map(function (c) {
      var d = ix.docs[c.docId], r = ix.revs[c.revId], fwd = c.forwardedTrId ? ix.trs[c.forwardedTrId] : null;
      return { id: c.id, number: c.number, docId: c.docId, docNo: d ? d.docNo : "", rev: r ? r.rev : "", result: c.result,
        date: c.date, forwardedOn: fwd ? fwd.date : null, file: c.file || null };
    }).sort(byNewest("date", "number")).slice(0, RETURNED_MAX);
  }

  // The two reviewer sections; none for a user not linked to a reviewer slot.
  function reviewerSections(db, user, asOf, statuses) {
    var key = EDMS.roles.reviewerKey(db, user);
    if (!key) return [];
    return [
      section("review", "Ball in my court", ui.compose.reviewable(db, user, asOf, statuses)),
      section("returned", "Recently returned", returnedRows(db, key, index(db)))
    ];
  }
  // ---- DCC (spec 9) -------------------------------------------------------------------------
  function daysSince(date, asOf) { return date ? Math.max(0, EDMS.util.daysBetween(date, asOf)) : null; }
  function partyLabel(db, id) { return id ? EDMS.model.partyName(db, id) : ""; }

  // The reviewers a revision may still go to: enabled, not the document's own originator, not
  // already sent this revision (as forwardToReviewers checks).
  function forwardKeys(db, doc, revId) {
    return ["A", "B"].filter(function (k) {
      var r = db.settings.reviewers[k];
      if (!r || !r.enabled) return false;
      if (doc.originatorId && r.partyId === doc.originatorId) return false;
      return !(db.transmittals || []).some(function (t) {
        return t.direction === "out" && t.toId === r.partyId && (t.items || []).some(function (x) { return x.revId === revId; });
      });
    });
  }

  // Is this revision the document's latest and waiting for the controller to forward it? A
  // re-issue of a closed document waits too until a reviewer has it.
  function waitsForCtrl(db, st, revId) {
    if (!st || !st.latestRev || st.latestRev.id !== revId) return false;
    if (st.state === "WITH_CTRL") return true;
    if (!(st.closed && st.reissuedRev)) return false;
    var pending = Object.keys(st.reviewers).some(function (k) { return st.reviewers[k].pending; });
    return !pending && !(db.commentSheets || []).some(function (c) { return c.revId === revId; });
  }

  // 'From vendors': incoming transmittals that brought revisions from an originator (a vendor or
  // the review agent), with their documents still waiting to be forwarded; newest first.
  function vendorRows(db, asOf, statuses, ix) {
    var brought = Object.create(null);
    (db.revisions || []).forEach(function (r) { if (r.trInId) brought[r.trInId] = true; });
    return (db.transmittals || []).filter(function (t) { return t.direction === "in" && brought[t.id]; }).map(function (t) {
      var items = (t.items || []).filter(function (it) { return ix.docs[it.docId] && waitsForCtrl(db, statuses[it.docId], it.revId); }).map(function (it) {
        var d = ix.docs[it.docId], r = ix.revs[it.revId];
        return { docId: d.id, docNo: d.docNo, title: d.title || "", revId: it.revId, rev: r ? r.rev : "", purpose: r ? r.purpose || "" : "",
          reviewers: forwardKeys(db, d, it.revId) };
      });
      return { id: t.id, number: t.number, date: t.date, fromId: t.fromId, from: partyLabel(db, t.fromId), days: daysSince(t.date, asOf), items: items };
    }).filter(function (r) { return r.items.length; }).sort(byNewest("date", "number"));
  }

  // forwardPlan(items, chosen) -> [{reviewers, items: [{docId, revId}]}]: one forwardToReviewers
  // op per reviewer set, in the order the sets first appear. Each item goes to the chosen
  // reviewers it may still go to (item.reviewers); items left with none are dropped.
  function forwardPlan(items, chosen) {
    var groups = [], byKey = Object.create(null);
    (items || []).forEach(function (it) {
      var keys = (it.reviewers || []).filter(function (k) { return chosen.indexOf(k) >= 0; }).sort();
      if (!keys.length) return;
      var k = keys.join("+");
      if (!byKey[k]) { byKey[k] = { reviewers: keys, items: [] }; groups.push(byKey[k]); }
      byKey[k].items.push({ docId: it.docId, revId: it.revId });
    });
    return groups;
  }

  // 'From review agent' / 'From client': sheets that reviewer returned, not yet forwarded.
  function unforwardedRows(db, key, asOf, ix) {
    return (db.commentSheets || []).filter(function (c) { return c.reviewer === key && !c.forwardedTrId && ix.docs[c.docId]; }).map(function (c) {
      var d = ix.docs[c.docId], r = ix.revs[c.revId];
      return { id: c.id, number: c.number, docId: d.id, docNo: d.docNo, rev: r ? r.rev : "", result: c.result, date: c.date,
        days: daysSince(c.date, asOf), originator: partyLabel(db, d.originatorId), file: c.file || null };
    }).sort(byNewest("date", "number"));
  }

  function requestRows(db, asOf) {
    return (db.additionRequests || []).filter(function (a) { return (a.state || "pending") === "pending"; }).map(function (a) {
      var f = a.fields || {};
      return { id: a.id, number: a.number, date: a.date, days: daysSince(a.date, asOf), from: partyLabel(db, a.partyId),
        requestedBy: a.requestedBy || "", docNo: f.docNo || "", title: f.title || "", reason: a.reason || "" };
    }).sort(byNewest("date", "number"));
  }

  function dccSections(db, user, asOf, statuses) {
    var ix = index(db);
    return [
      section("vendors", "From vendors", vendorRows(db, asOf, statuses, ix)),
      section("agentCrs", "From review agent", unforwardedRows(db, "A", asOf, ix)),
      section("clientCrs", "From client", unforwardedRows(db, "B", asOf, ix)),
      section("requests", "Addition requests", requestRows(db, asOf))
    ];
  }

  function grouped(list, group) { list.forEach(function (s) { s.group = group; }); return list; }

  // Each builder takes the statuses already computed for asOf (EDMS.status.all), once per render.
  var BUILDERS = {
    dcc: function (db, user, asOf, all) { return dccSections(db, user, asOf, all); },
    vendor: function (db, user, asOf, all) { return originatorSections(db, user, asOf, all); },
    client: function (db, user, asOf, all) { return reviewerSections(db, user, asOf, all); },
    // The review agent reviews, and originates documents of its own.
    agent: function (db, user, asOf, all) {
      return grouped(reviewerSections(db, user, asOf, all), "My reviews").concat(grouped(originatorSections(db, user, asOf, all), "My own documents"));
    },
    // The viewer has no work lists: its dashboard is the progress panels alone.
    viewer: function () { return []; }
  };

  // sections(db, user, asOf, statuses?) -> [{id, title, count, rows, ...}]; [] for a role without a dashboard.
  function sections(db, user, asOf, statuses) {
    var b = user && BUILDERS[user.role];
    if (!b) return [];
    asOf = asOf || EDMS.util.today();
    return b(db, user, asOf, statuses || EDMS.status.all(db, asOf));
  }
  function hasDashboard(user) { return !!(user && BUILDERS[user.role]); }
  // panels(user) -> the progress panels below the work lists, in order; the viewer's dashboard is
  // only these, with the last status changes first and the monthly line last.
  function panels(user) {
    if (!hasDashboard(user)) return [];
    return user.role === "viewer" ? ["statusChanges", "summary", "progress", "monthly"] : ["summary", "progress"];
  }

  // ---- UI -----------------------------------------------------------------------------------
  // Ticked rows per section ('ball' for compose, 'review' for return).
  var ticked = { ball: Object.create(null), review: Object.create(null), agentCrs: Object.create(null), clientCrs: Object.create(null) };

  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function openDoc(docId) { EDMS.bus.emit("doc:open", { docId: docId }); }

  function chip(code, label) { return h("span", { class: "state state-" + code }, label); }

  function table(cols, rows, rowFn, attrs) {
    return h("table", Object.assign({ class: "reg list dash-table" }, attrs || {}),
      h("thead", null, h("tr", null, cols.map(function (c) { return h("th", { scope: "col", class: c.cls || null }, typeof c === "string" ? c : c.label); }))),
      h("tbody", null, rows.map(rowFn)));
  }

  function heading(s) {
    var n = s.id === "crs" && s.count ? s.count + ", " + s.newCount + " new" : String(s.count);
    return h(s.group ? "h3" : "h2", null, s.title + " ", h("span", { class: "dash-n", "data-count": s.count }, "(" + n + ")"));
  }

  // The tick box column of the 'ball' and 'review' tables; drops ticks of rows no longer listed.
  function tickCell(set, r) {
    return h("td", { class: "sel" }, h("input", { type: "checkbox", "aria-label": "Tick " + r.docNo, checked: !!set[r.docId], onchange: function (e) {
      if (e.target.checked) set[r.docId] = true; else delete set[r.docId];
    } }));
  }
  function pruneTicks(set, rows) {
    Object.keys(set).forEach(function (id) { if (!rows.some(function (r) { return r.docId === id; })) delete set[id]; });
  }
  function docRow(r, cells) {
    return h("tr", { class: "doc-row", "data-doc": r.docId, onclick: function (e) { if (!e.target.closest("td.sel") && !e.target.closest("a")) openDoc(r.docId); } }, cells);
  }

  // ---- the DCC's actions ------------------------------------------------------------------------
  function reviewerName(db, k) { var r = db.settings.reviewers[k]; return (r && r.name) || (k === "A" ? "Review agent" : "Client"); }

  // Runs the ops one after another, each once the previous one is saved; resolves true when all are.
  function runSequential(name, list) {
    var i = 0;
    function next() {
      if (i >= list.length) return Promise.resolve(true);
      var r;
      try { r = EDMS.app.op(name, list[i++]); } catch (e) { ui.toast(friendly(e), "error"); return Promise.resolve(false); }
      return r.saved.then(function (ok) { return ok ? next() : false; });
    }
    return next();
  }
  function friendly(e) { return ui.docPanel && ui.docPanel.friendlyError ? ui.docPanel.friendlyError(e) : String((e && e.message) || e); }

  // The Forward dialog of one 'From vendors' row: every reviewer a document may still go to is
  // ticked; each document goes to the ticked ones it may go to, one op per reviewer set.
  function openForward(row) {
    var db = st().db, keys = [];
    row.items.forEach(function (it) { it.reviewers.forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); }); });
    keys.sort();
    var chosen = keys.slice(), purpose = "", notes = "";
    var errBox = h("div", { class: "form-error", role: "alert", hidden: true });
    var body = h("div", { class: "fwd-form" },
      h("p", { class: "sub" }, row.number + " from " + row.from + " (" + row.date + "): " + row.items.length + " document" + (row.items.length === 1 ? "" : "s") + "."),
      h("fieldset", { class: "frow" }, h("legend", { class: "field-label" }, "Send to"),
        keys.map(function (k) {
          return h("label", { class: "check" }, h("input", { type: "checkbox", checked: true, "data-reviewer": k, onchange: function (e) {
            if (e.target.checked) { if (chosen.indexOf(k) < 0) chosen.push(k); } else chosen = chosen.filter(function (x) { return x !== k; });
          } }), " " + reviewerName(db, k));
        })),
      table(["Doc No", "Rev", "Title", "Goes to"], row.items, function (it) {
        return h("tr", null, h("td", null, it.docNo), h("td", null, it.rev), h("td", null, it.title),
          h("td", null, it.reviewers.map(function (k) { return reviewerName(db, k); }).join(", ")));
      }),
      h("label", { class: "frow" }, h("span", { class: "field-label" }, "Purpose"),
        h("input", { type: "text", class: "input", "aria-label": "Purpose", oninput: function (e) { purpose = e.target.value; } })),
      h("label", { class: "frow" }, h("span", { class: "field-label" }, "Notes"),
        h("textarea", { class: "input", rows: 2, "aria-label": "Notes", oninput: function (e) { notes = e.target.value; } })),
      errBox);
    return ui.modal({ title: "Forward " + row.number + " to reviewers", body: body, wide: true,
      actions: [{ label: "Cancel" }, { label: "Forward", primary: true, onClick: function (close) {
        var plan = forwardPlan(row.items, chosen);
        if (!plan.length) { errBox.textContent = "Tick at least one reviewer."; errBox.hidden = false; return; }
        var args = plan.map(function (p) {
          var a = { reviewers: p.reviewers, items: p.items };
          if (purpose.trim()) a.purpose = purpose.trim();
          if (notes.trim()) a.notes = notes.trim();
          return a;
        });
        close();
        runSequential("forwardToReviewers", args).then(function (ok) { if (ok) ui.toast("Forwarded " + row.number + ".", "info"); });
      } }] });
  }

  function forwardSheets(id) {
    var ids = Object.keys(ticked[id]);
    if (!ids.length) { ui.toast("Tick the comment sheets to forward.", "warn"); return; }
    var r;
    try { r = EDMS.app.op("forwardComments", { crsIds: ids }); } catch (e) { ui.toast(friendly(e), "error"); return; }
    ticked[id] = Object.create(null);
    r.saved.then(function (ok) { if (ok) ui.toast("Forwarded " + ids.length + " comment sheet" + (ids.length === 1 ? "" : "s") + " to the originator.", "info"); });
  }

  function crsTick(set, r) {
    return h("td", { class: "sel" }, h("input", { type: "checkbox", "aria-label": "Tick " + r.number, checked: !!set[r.id], onchange: function (e) {
      if (e.target.checked) set[r.id] = true; else delete set[r.id];
    } }));
  }
  function pruneById(set, rows) {
    Object.keys(set).forEach(function (id) { if (!rows.some(function (r) { return r.id === id; })) delete set[id]; });
  }
  function daysCell(d) { return h("td", { class: "num" }, d == null ? "" : String(d)); }

  function drawSection(s, user) {
    var box = h("section", { class: "sec dash-sec", "data-section": s.id }, heading(s));
    if (!s.rows.length) { box.appendChild(h("div", { class: "sub dash-empty" }, "Nothing here.")); return box; }
    var wrap = h("div", { class: "dash-wrap" });
    box.appendChild(wrap);
    if (s.id === "ball") {
      pruneTicks(ticked.ball, s.rows);
      wrap.appendChild(table([{ label: "", cls: "sel" }, "Doc No", "Title", "State", "Since", "Days"], s.rows, function (r) {
        return docRow(r, [tickCell(ticked.ball, r),
          h("td", null, r.docNo), h("td", null, r.title), h("td", null, chip(r.code, r.state)),
          h("td", null, r.since || ""), h("td", { class: "num" }, r.days == null ? "" : String(r.days))]);
      }));
    } else if (s.id === "review") {
      pruneTicks(ticked.review, s.rows);
      wrap.appendChild(table([{ label: "", cls: "sel" }, "Doc No", "Rev", "Title", "Originator", "Sent", "Days"], s.rows, function (r) {
        return docRow(r, [tickCell(ticked.review, r),
          h("td", null, r.docNo), h("td", null, r.rev), h("td", null, r.title), h("td", null, r.originator),
          h("td", null, (r.sentDate || "") + (r.trNumber ? " (" + r.trNumber + ")" : "")),
          h("td", { class: "num" }, r.days == null ? "" : String(r.days))]);
      }));
    } else if (s.id === "returned") {
      wrap.appendChild(table(["CRS No", "Doc No", "Rev", "Result", "Returned", "Forwarded", "File"], s.rows, function (r) {
        return h("tr", { class: "doc-row", "data-crs": r.id, onclick: function (e) { if (!e.target.closest("a")) openDoc(r.docId); } },
          h("td", null, r.number), h("td", null, r.docNo), h("td", null, r.rev), h("td", null, r.result), h("td", null, r.date),
          h("td", null, r.forwardedOn || "Not yet"), h("td", null, r.file ? ui.fileLink(r.file, "Open file") : ""));
      }));
    } else if (s.id === "crs") {
      wrap.appendChild(table(["", "CRS No", "Doc No", "Rev", "Reviewer", "Result", "Forwarded", "File"], s.rows, function (r) {
        return h("tr", { class: "doc-row" + (r.isNew ? " is-new" : ""), "data-crs": r.id, onclick: function (e) { if (!e.target.closest("a")) openDoc(r.docId); } },
          h("td", null, r.isNew ? h("span", { class: "new-flag" }, "New") : ""),
          h("td", null, r.number), h("td", null, r.docNo), h("td", null, r.rev), h("td", null, r.reviewer),
          h("td", null, r.result), h("td", null, r.forwardedOn || ""), h("td", null, r.file ? ui.fileLink(r.file, "Open file") : ""));
      }));
    } else if (s.id === "submissions") {
      wrap.appendChild(table(["TR No", "Date", "Docs", "Documents", "State"], s.rows, function (r) {
        return h("tr", { class: "doc-row", "data-tr": r.id, onclick: function () { if (ui.transmittals) ui.transmittals.openDetail(r.id); } },
          h("td", null, r.number), h("td", null, r.date), h("td", { class: "num" }, String(r.docs)),
          h("td", null, r.docNos.join(", ")), h("td", null, r.state));
      }));
    } else if (s.id === "additions") {
      wrap.appendChild(table(["Request", "Date", "Proposed Doc No", "Title", "State", "Reason"], s.rows, function (r) {
        return h("tr", { "data-ar": r.id },
          h("td", null, r.number), h("td", null, r.date), h("td", null, r.docNo), h("td", null, r.title),
          h("td", null, h("span", { class: "ar-state ar-" + r.state }, r.state)), h("td", null, r.reason));
      }));
    } else if (s.id === "vendors") {
      wrap.appendChild(table(["TR No", "Date", "Days", "From", "Documents", ""], s.rows, function (r) {
        return h("tr", { "data-tr": r.id },
          h("td", null, r.number), h("td", null, r.date), daysCell(r.days), h("td", null, r.from),
          h("td", null, r.items.map(function (it, i) {
            return [i ? ", " : "", h("a", { href: "#", class: "doc-link", "data-doc": it.docId, onclick: function (e) { e.preventDefault(); openDoc(it.docId); } }, it.docNo + " " + it.rev)];
          })),
          h("td", null, h("button", { type: "button", class: "btn btn-small btn-primary", "data-action": "forward", onclick: function () { openForward(r); } }, "Forward")));
      }));
    } else if (s.id === "agentCrs" || s.id === "clientCrs") {
      pruneById(ticked[s.id], s.rows);
      box.insertBefore(h("div", { class: "tb-group dash-sec-tools" }, h("button", { type: "button", class: "btn btn-small", "data-action": "forward-crs",
        onclick: function () { forwardSheets(s.id); } }, "Forward to originator")), wrap);
      wrap.appendChild(table([{ label: "", cls: "sel" }, "CRS No", "Doc No", "Rev", "Result", "Returned", "Days", "Originator", "File"], s.rows, function (r) {
        return h("tr", { class: "doc-row", "data-crs": r.id, onclick: function (e) { if (!e.target.closest("td.sel") && !e.target.closest("a")) openDoc(r.docId); } },
          crsTick(ticked[s.id], r), h("td", null, r.number), h("td", null, r.docNo), h("td", null, r.rev), h("td", null, r.result),
          h("td", null, r.date), daysCell(r.days), h("td", null, r.originator), h("td", null, r.file ? ui.fileLink(r.file, "Open file") : ""));
      }));
    } else if (s.id === "requests") {
      wrap.appendChild(table(["Request", "Date", "Days", "From", "Proposed Doc No", "Title", "Reason", ""], s.rows, function (r) {
        return h("tr", { "data-ar": r.id },
          h("td", null, r.number), h("td", null, r.date), daysCell(r.days), h("td", null, r.from + (r.requestedBy ? " (" + r.requestedBy + ")" : "")),
          h("td", null, r.docNo), h("td", null, r.title), h("td", null, r.reason),
          h("td", { class: "actions" },
            h("button", { type: "button", class: "btn btn-small btn-primary", "data-action": "approve", onclick: function () { if (ui.additions) ui.additions.openApprove(r.id); } }, "Approve"),
            " ",
            h("button", { type: "button", class: "btn btn-small", "data-action": "reject", onclick: function () { if (ui.additions) ui.additions.openReject(r.id); } }, "Reject")));
      }));
    }
    return box;
  }

  function render(container) {
    var s = st(), user = s.user, db = s.db;
    ui.clear(container);
    if (!user || !db) return;
    if (!hasDashboard(user)) {
      container.appendChild(h("section", { class: "message" }, h("h1", null, "My dashboard"),
        h("p", null, "Your work lists will be shown here. Until then, use the Register tab.")));
      return;
    }
    var party = user.partyId ? EDMS.model.partyName(db, user.partyId) : "";
    var tools = [], key = EDMS.roles.reviewerKey(db, user);
    if (key) {
      tools.push(h("button", { type: "button", class: "btn btn-small btn-primary", "data-action": "return", onclick: function () {
        if (ui.compose) ui.compose.openReturn(Object.keys(ticked.review));
      } }, "Return comments"));
    }
    if (EDMS.roles.isOriginatorRole(user)) {
      tools.push(h("button", { type: "button", class: "btn btn-small" + (key ? "" : " btn-primary"), "data-action": "compose", onclick: function () {
        if (ui.compose) ui.compose.openSubmit(Object.keys(ticked.ball));
      } }, "Compose transmittal"));
      tools.push(h("button", { type: "button", class: "btn btn-small", "data-action": "request", onclick: function () {
        if (ui.additions) ui.additions.openRequest();
      } }, "Request addition"));
    }
    if (user.role === "dcc") {
      if (!db.settings.mdlImportedAt) {
        tools.push(h("button", { type: "button", class: "btn btn-small btn-primary", "data-action": "upload-mdl", onclick: function () {
          if (ui.shell) ui.shell.showTab("import");
        } }, "Upload MDL"));
      }
      tools.push(h("button", { type: "button", class: "btn btn-small", "data-action": "add-doc", onclick: function () {
        if (ui.docPanel) ui.docPanel.openNew();
      } }, "Add document"));
    }
    var label = ui.shell ? ui.shell.roleLabel(user.role) : user.role;
    container.appendChild(h("div", { class: "toolbar dash-head", role: "toolbar", "aria-label": "Dashboard tools" },
      h("h1", { class: "dash-title" }, "My dashboard · " + label + (party ? ": " + party : "")),
      h("div", { class: "tb-group" }, tools)));
    var scroll = h("div", { class: "view-scroll" });
    container.appendChild(scroll);
    var asOf = s.today || EDMS.util.today(), all = EDMS.status.all(db, asOf);
    var list = sections(db, user, asOf, all), group = null;
    if (!list.length && (user.role === "client" || user.role === "agent")) {
      scroll.appendChild(h("section", { class: "message" }, h("p", null, "Your account is not linked to a reviewer. Ask the document controller to check the reviewer settings.")));
    }
    list.forEach(function (sec) {
      if (sec.group && sec.group !== group) { group = sec.group; scroll.appendChild(h("h2", { class: "dash-group" }, group)); }
      scroll.appendChild(drawSection(sec, user));
    });
    drawPanels(scroll, container, s, asOf, all);
    if (user.role === "dcc" && ui.admin && ui.admin.activityPanel) scroll.appendChild(ui.admin.activityPanel());
  }

  // ---- progress panels ----------------------------------------------------------------------
  var groupField = null;              // the field progress is grouped by, kept across redraws
  var changes = { key: null, rows: null, error: null };
  var monthly = null;                 // ui.progressView.monthlyCache(), made on first use

  // The last status changes, read from the server once per user and db version (never for vendors:
  // the server refuses them, and only the viewer's dashboard shows the panel). redraw() runs when
  // the reply lands, only while the panel is still on screen: every tab draws into the same #view.
  // Returns the request's promise (or null when nothing is read).
  function loadChanges(container, s, redraw) {
    var key = s.user.id + ":" + s.version;
    if (changes.key === key || s.user.role === "vendor") return null;
    changes.key = key;
    changes.error = null;
    function done() { if (changes.key === key && container.querySelector("[data-section=statusChanges]")) redraw(); }
    return EDMS.http.request("/api/edms/status-changes?limit=50").then(function (body) {
      if (changes.key !== key) return;
      changes.rows = ui.progressView.statusRows(body && body.rows);
      done();
    }, function () {
      if (changes.key !== key) return;
      changes.error = "The status changes could not be read just now.";
      done();
    });
  }

  function drawPanels(scroll, container, s, asOf, all) {
    var pv = ui.progressView, db = s.db, user = s.user;
    if (!pv) return;
    panels(user).forEach(function (id) {
      if (id === "statusChanges") {
        loadChanges(container, s, function () { render(container); });
        scroll.appendChild(pv.statusChangesPanel(changes.rows, changes.error));
      } else if (id === "summary") {
        scroll.appendChild(pv.summaryPanel(db, asOf, all));
      } else if (id === "progress") {
        scroll.appendChild(pv.progressPanel(db, asOf, groupField, function (key) { groupField = key; render(container); }, all));
      } else if (id === "monthly") {
        monthly = monthly || pv.monthlyCache();
        scroll.appendChild(pv.monthlyLine(db, null, null, monthly.get(db, user.id + ":" + s.version, asOf)));
      }
    });
  }

  ui.dashboard = { DASH: DASH, sections: sections, hasDashboard: hasDashboard, panels: panels, render: render, loadChanges: loadChanges,
    changes: function () { return changes; }, forwardPlan: forwardPlan,
    ticked: function (id) { return Object.keys(ticked[id || "ball"] || {}); } };
  if (ui.registerTab) {
    ui.registerTab({ id: "dashboard", label: "My dashboard", render: render, refresh: render,
      home: function (state) { return hasDashboard(state && state.user); } });
  }
})(typeof window !== "undefined" ? window : globalThis);
