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
  function grouped(list, group) { list.forEach(function (s) { s.group = group; }); return list; }

  var BUILDERS = {
    vendor: function (db, user, asOf) { return originatorSections(db, user, asOf, EDMS.status.all(db, asOf)); },
    client: function (db, user, asOf) { return reviewerSections(db, user, asOf, EDMS.status.all(db, asOf)); },
    // The review agent reviews, and originates documents of its own.
    agent: function (db, user, asOf) {
      var all = EDMS.status.all(db, asOf);
      return grouped(reviewerSections(db, user, asOf, all), "My reviews").concat(grouped(originatorSections(db, user, asOf, all), "My own documents"));
    }
  };

  // sections(db, user, asOf) -> [{id, title, count, rows, ...}]; [] for a role without a dashboard yet.
  function sections(db, user, asOf) {
    var b = user && BUILDERS[user.role];
    return b ? b(db, user, asOf || EDMS.util.today()) : [];
  }
  function hasDashboard(user) { return !!(user && BUILDERS[user.role]); }

  // ---- UI -----------------------------------------------------------------------------------
  // Ticked rows per section ('ball' for compose, 'review' for return).
  var ticked = { ball: Object.create(null), review: Object.create(null) };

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
    var label = ui.shell ? ui.shell.roleLabel(user.role) : user.role;
    container.appendChild(h("div", { class: "toolbar dash-head", role: "toolbar", "aria-label": "Dashboard tools" },
      h("h1", { class: "dash-title" }, "My dashboard · " + label + (party ? ": " + party : "")),
      h("div", { class: "tb-group" }, tools)));
    var scroll = h("div", { class: "view-scroll" });
    container.appendChild(scroll);
    var list = sections(db, user, s.today || EDMS.util.today()), group = null;
    if (!list.length) {
      scroll.appendChild(h("section", { class: "message" }, h("p", null, "Your account is not linked to a reviewer. Ask the document controller to check the reviewer settings.")));
    }
    list.forEach(function (sec) {
      if (sec.group && sec.group !== group) { group = sec.group; scroll.appendChild(h("h2", { class: "dash-group" }, group)); }
      scroll.appendChild(drawSection(sec, user));
    });
  }

  ui.dashboard = { DASH: DASH, sections: sections, hasDashboard: hasDashboard, render: render,
    ticked: function (id) { return Object.keys(ticked[id || "ball"] || {}); } };
  if (ui.registerTab) {
    ui.registerTab({ id: "dashboard", label: "My dashboard", render: render, refresh: render,
      home: function (state) { return hasDashboard(state && state.user); } });
  }
})(typeof window !== "undefined" ? window : globalThis);
