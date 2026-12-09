// Admin tab (the sys admin's): project name, user accounts, the progress map. The project name
// and the map are server ops (admin.setProjectName, admin.setProgress) through EDMS.app.op; the
// accounts are not in the db, so they go through the /api/edms/users routes and the list is
// fetched again after each change. DOM is touched only inside functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var USERNAME_RE = /^[a-z0-9._-]{2,30}$/;
  var PIN_RE = /^[0-9]{4}$/;
  var ROLES = [
    { id: "vendor", label: "Vendor" }, { id: "dcc", label: "Document controller" },
    { id: "agent", label: "Review agent" }, { id: "client", label: "Client" },
    { id: "viewer", label: "General viewer" }, { id: "sysadmin", label: "Sys admin" }
  ];

  function fail(code, message) { var e = new Error(message); e.code = code; return e; }

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  // Same rule as the server: trimmed, lower-cased, 2 to 30 of a-z 0-9 . _ -
  function checkUsername(text) {
    var u = String(text == null ? "" : text).trim().toLowerCase();
    if (!USERNAME_RE.test(u)) throw fail("BAD_USERNAME", "A user name is 2 to 30 characters: a-z, 0-9, dot, underscore or hyphen");
    return u;
  }

  function checkPin(text) {
    var p = String(text == null ? "" : text).trim();
    if (!PIN_RE.test(p)) throw fail("BAD_PIN", "The PIN must be exactly 4 digits");
    return p;
  }

  // One row per stage: not issued, the issue purposes, the final statuses (a code in both lists
  // once), then AB-FB.
  function progressRows(db) {
    var L = db.settings.lists, map = db.settings.progress || {}, seen = {}, rows = [];
    function add(code, label) {
      if (seen[code]) return;
      seen[code] = true;
      rows.push({ code: code, label: label, pct: typeof map[code] === "number" ? map[code] : 0 });
    }
    add("NOT_ISSUED", "Not issued");
    L.issuePurpose.forEach(function (c) {
      add(c, L.finalStatus.indexOf(c) >= 0 ? c + " (issue purpose and final status)" : c + " (issue purpose)");
    });
    L.finalStatus.forEach(function (c) { add(c, c + " (final status)"); });
    add("AB_FB", "AB-FB (As-Built)");
    return rows;
  }

  // values: {code: text} as typed -> {map: {code: number}, errors: {code: message}}.
  function parseProgress(values) {
    var map = {}, errors = {};
    Object.keys(values || {}).forEach(function (code) {
      var t = String(values[code] == null ? "" : values[code]).trim();
      var n = Number(t);
      if (!/^[0-9]{1,3}$/.test(t) || n > 100) errors[code] = "Enter a whole number from 0 to 100";
      else map[code] = n;
    });
    return { map: map, errors: errors };
  }

  // The parties a role may link to (the server applies the same rule).
  function partyChoices(db, role) {
    var s = db.settings, parties = s.parties || [];
    function byId(id) { return parties.filter(function (p) { return p.id === id; }); }
    if (role === "vendor") return parties.filter(function (p) { return p.kind === "originator"; });
    if (role === "agent") return byId(s.reviewers.A.partyId);
    if (role === "client") return byId(s.reviewers.B.partyId);
    if (role === "dcc") return parties.filter(function (p) { return p.kind === "controller"; }).slice(0, 1);
    return [];
  }

  // The confirm text of a restore (spec 13).
  function restoreWarning(snap) {
    var at = String(snap.takenAt || "").replace("T", " ").slice(0, 16);
    return "Everything entered after " + at + " will be lost. Users, PINs and the activity log are kept.";
  }
  function snapshotLabel(snap) { return snap.kind === "daily" ? "Daily" : snap.kind === "before-import" ? "Before the MDR migration" : "Before a restore"; }

  // ---- UI -----------------------------------------------------------------------------------
  var containerEl = null;
  var usersCache = null;   // the last list fetched, so a redraw does not flash an empty table
  var snapsCache = null;
  var partyQueue = Promise.resolve();   // Companies changes, saved one after another

  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function http() { return EDMS.http; }
  function msgOf(e) { return ui.docPanel ? ui.docPanel.friendlyError(e) : String((e && e.message) || e); }
  function note() { return h("span", { class: "inline-error", role: "alert" }); }
  function say(el, text) { ui.clear(el); if (text) el.appendChild(g.document.createTextNode(text)); }
  function section(title, id, children) {
    return h("section", { class: "sec", id: id, "data-section": id }, h("h2", null, title), children);
  }
  function roleLabel(id) { var r = ROLES.filter(function (x) { return x.id === id; })[0]; return r ? r.label : id; }
  function partyName(db, id) {
    var p = (db.settings.parties || []).filter(function (x) { return x.id === id; })[0];
    return p ? p.name : (id || "");
  }
  function shown() { return containerEl && containerEl.querySelector("[data-section=admin-users]"); }

  function projectSection(db) {
    var msg = note();
    var input = h("input", { type: "text", class: "input", value: db.settings.projectName || "", "aria-label": "Project name", id: "admin-project-name" });
    var save = h("button", { type: "button", class: "btn btn-primary", onclick: function () {
      say(msg, "");
      try {
        EDMS.app.op("admin.setProjectName", { name: input.value }).saved.then(function (ok) { if (ok) ui.toast("Project name saved"); });
      } catch (e) { say(msg, msgOf(e)); }
    } }, "Save");
    return section("Project", "admin-project", h("div", { class: "row" }, h("label", { class: "field-label" }, "Name"), input, save, msg));
  }

  // Companies (spec 7, setup): the vendors' names and codes, the review agent's and the client's names.
  function partiesSection(db) {
    var msg = note();
    // One change at a time: a box left while the last change is still saving waits for it
    // (the app refuses a second op while one is saving).
    function change(id, patch, el, old) {
      say(msg, "");
      partyQueue = partyQueue.then(function () {
        try { return EDMS.app.op("settings.updateParty", { args: [id, patch] }).saved; } catch (e) { say(msg, msgOf(e)); el.value = old; }
      }).then(null, function () {});
    }
    var reviewerOf = {};
    ["A", "B"].forEach(function (k) { reviewerOf[db.settings.reviewers[k].partyId] = k; });
    var rows = (db.settings.parties || []).filter(function (p) { return p.kind !== "controller"; }).map(function (p) {
      var name = h("input", { type: "text", class: "input", value: p.name, "data-field": "name", "aria-label": "Name of " + p.name,
        onchange: function (e) { change(p.id, { name: e.target.value.trim() }, e.target, p.name); } });
      var code = reviewerOf[p.id] ? h("span", { class: "sub" }, p.code || "") :
        h("input", { type: "text", class: "input code-input", value: p.code || "", "data-field": "code", "aria-label": "Code of " + p.name,
          onchange: function (e) { change(p.id, { code: e.target.value.trim() }, e.target, p.code || ""); } });
      var role = reviewerOf[p.id] ? (reviewerOf[p.id] === "A" ? "Review agent" : "Client") : (p.kind === "originator" ? "Vendor" : p.kind);
      return h("tr", { "data-party": p.id }, h("td", null, role), h("td", null, name), h("td", null, code));
    });
    return section("Companies", "admin-parties", [
      h("p", { class: "sub" }, "The vendors' names and short codes (each code is the folder name of that vendor's files), and the reviewers' names. A change is saved when you leave the box."),
      h("table", { class: "reg admin-parties" }, h("thead", null, h("tr", null, h("th", null, "Role"), h("th", null, "Name"), h("th", null, "Code"))), h("tbody", null, rows)),
      msg]);
  }

  function progressSection(db) {
    var msg = note(), inputs = {}, notes = {};
    var rows = progressRows(db).map(function (r) {
      inputs[r.code] = h("input", { type: "text", inputmode: "numeric", class: "input pct-input", value: String(r.pct),
        "aria-label": r.label + " %", "data-code": r.code });
      notes[r.code] = note();
      return h("tr", null, h("td", null, r.label), h("td", null, inputs[r.code], " %"), h("td", null, notes[r.code]));
    });
    var save = h("button", { type: "button", class: "btn btn-primary", id: "admin-progress-save", onclick: function () {
      var values = {};
      Object.keys(inputs).forEach(function (k) { values[k] = inputs[k].value; });
      var r = parseProgress(values);
      Object.keys(notes).forEach(function (k) { say(notes[k], r.errors[k] || ""); });
      if (Object.keys(r.errors).length) { say(msg, "Fix the marked percentages first: nothing was saved."); return; }
      say(msg, "");
      try {
        EDMS.app.op("admin.setProgress", { map: r.map }).saved.then(function (ok) { if (ok) ui.toast("Progress map saved"); });
      } catch (e) { say(msg, msgOf(e)); }
    } }, "Save");
    return section("Progress map", "admin-progress", h("div", null,
      h("p", { class: "sub" }, "The share of a document's man-hours earned at each stage."),
      h("table", { class: "reg admin-progress" }, h("thead", null, h("tr", null, h("th", null, "Stage"), h("th", null, "%"), h("th", null, ""))),
        h("tbody", null, rows)),
      h("div", { class: "row" }, save, msg)));
  }

  // ---- users ------------------------------------------------------------------------------
  function loadUsers() {
    return http().admin("GET", "/api/edms/users").then(function (list) {
      usersCache = list;
      if (shown()) drawUsers();
      return list;
    }, function (e) {
      if (shown()) ui.toast(msgOf(e), "error");
    });
  }

  function patch(u, body, done) {
    return http().admin("PATCH", "/api/edms/users/" + encodeURIComponent(u.id), body).then(function (r) {
      ui.toast(done);
      if (st().user && st().user.id === u.id && EDMS.app.reload) EDMS.app.reload();   // my own name: the header
      return loadUsers().then(function () { return r; });
    }, function (e) { ui.toast(msgOf(e), "error"); throw e; });
  }

  function field(label, control) { return h("label", { class: "field" }, h("span", { class: "field-label" }, label), control); }

  function renameUser(u) {
    var msg = note();
    var user = h("input", { type: "text", class: "input", value: u.username, "aria-label": "User name" });
    var name = h("input", { type: "text", class: "input", value: u.name, "aria-label": "Display name" });
    ui.modal({ title: "Rename " + u.username, body: h("div", null, field("User name", user), field("Display name", name), msg),
      actions: [{ label: "Cancel" }, { label: "Save", primary: true, onClick: function (close) {
        var username;
        try { username = checkUsername(user.value); } catch (e) { say(msg, e.message); return; }
        if (!name.value.trim()) { say(msg, "The display name is required"); return; }
        http().admin("PATCH", "/api/edms/users/" + encodeURIComponent(u.id), { username: username, name: name.value.trim() }).then(function () {
          close();
          ui.toast("Saved");
          if (st().user && st().user.id === u.id && EDMS.app.reload) EDMS.app.reload();
          loadUsers();
        }, function (e) { say(msg, msgOf(e)); });
      } }] });
  }

  function resetPin(u) {
    ui.prompt({ title: "Reset the PIN of " + u.username, label: "New PIN (4 digits). " + u.username + " must choose their own PIN at the next login.", okLabel: "Reset PIN" })
      .then(function (text) {
        if (text === null) return;
        var pin;
        try { pin = checkPin(text); } catch (e) { ui.toast(e.message, "error"); return; }
        patch(u, { pin: pin }, "PIN reset: tell " + u.username + " the new PIN").catch(function () { /* shown */ });
      });
  }

  function toggleActive(u) {
    var text = u.active ? "Disable " + u.username + "? They can no longer log in, and their open sessions stop working." : "Enable " + u.username + " again?";
    ui.confirm(text, u.active ? "Disable" : "Enable").then(function (yes) {
      if (yes) patch(u, { active: !u.active }, u.active ? "Disabled" : "Enabled").catch(function () { /* shown */ });
    });
  }

  function addUser() {
    var db = st().db, msg = note();
    var user = h("input", { type: "text", class: "input", "aria-label": "User name" });
    var name = h("input", { type: "text", class: "input", "aria-label": "Display name" });
    var pin = h("input", { type: "text", class: "input", inputmode: "numeric", "aria-label": "First PIN" });
    var role = h("select", { class: "input", "aria-label": "Role" }, ROLES.map(function (r) { return h("option", { value: r.id }, r.label); }));
    var party = h("select", { class: "input", "aria-label": "Party" });
    var newName = h("input", { type: "text", class: "input", "aria-label": "New company name" });
    var newCode = h("input", { type: "text", class: "input", "aria-label": "New company code" });
    var newBox = h("div", { class: "new-party" }, field("Company name", newName), field("Company code", newCode));
    function fillParties() {
      ui.clear(party);
      var list = partyChoices(db, role.value);
      list.forEach(function (p) { party.appendChild(h("option", { value: p.id }, p.name)); });
      if (role.value === "vendor") party.appendChild(h("option", { value: "+new" }, "New company..."));
      if (!party.options.length) party.appendChild(h("option", { value: "" }, "(none)"));
      party.disabled = role.value !== "vendor";
      newBox.style.display = party.value === "+new" ? "" : "none";
    }
    role.onchange = fillParties;
    party.onchange = function () { newBox.style.display = party.value === "+new" ? "" : "none"; };
    fillParties();
    ui.modal({ title: "Add a user", wide: true,
      body: h("div", null, field("User name", user), field("Display name", name), field("Role", role), field("Party", party), newBox,
        field("First PIN", pin), h("p", { class: "sub" }, "The user must choose their own PIN at the first login."), msg),
      actions: [{ label: "Cancel" }, { label: "Add user", primary: true, onClick: function (close) {
        var body;
        try {
          body = { username: checkUsername(user.value), name: name.value.trim(), role: role.value, partyId: party.value, pin: checkPin(pin.value) };
        } catch (e) { say(msg, e.message); return; }
        if (!body.name) { say(msg, "The display name is required"); return; }
        if (party.value === "+new") {
          if (!newName.value.trim()) { say(msg, "Enter the new company's name"); return; }
          body.partyId = "";
          body.party = { name: newName.value.trim(), code: newCode.value.trim() };
        }
        http().admin("POST", "/api/edms/users", body).then(function () {
          close();
          ui.toast("Added " + body.username);
          if (body.party && EDMS.app.reload) EDMS.app.reload();   // the new party is in the settings
          loadUsers();
        }, function (e) { say(msg, msgOf(e)); });
      } }] });
  }

  function usersTable(list) {
    var db = st().db, me = st().user || {};
    return h("table", { class: "reg admin-users" },
      h("thead", null, h("tr", null, ["User name", "Display name", "Role", "Party", "Active", "Last login", ""].map(function (t) { return h("th", null, t); }))),
      h("tbody", null, list.map(function (u) {
        return h("tr", { "data-user": u.username, class: u.active ? "" : "inactive" },
          h("td", null, u.username), h("td", null, u.name), h("td", null, roleLabel(u.role)), h("td", null, partyName(db, u.partyId)),
          h("td", null, u.active ? "yes" : "no"), h("td", null, u.lastLoginAt ? u.lastLoginAt.replace("T", " ") : ""),
          h("td", { class: "actions" },
            h("button", { type: "button", class: "btn btn-small", onclick: function () { renameUser(u); } }, "Rename"),
            h("button", { type: "button", class: "btn btn-small", onclick: function () { resetPin(u); } }, "Reset PIN"),
            u.id === me.id ? null : h("button", { type: "button", class: "btn btn-small", onclick: function () { toggleActive(u); } }, u.active ? "Disable" : "Enable")));
      })));
  }

  function drawUsers() {
    var box = containerEl && containerEl.querySelector("#admin-users-list");
    if (!box) return;
    ui.clear(box);
    box.appendChild(usersCache ? usersTable(usersCache) : h("p", { class: "sub" }, "Loading..."));
  }

  function usersSection() {
    return section("Users", "admin-users", h("div", null,
      h("div", { class: "row" }, h("button", { type: "button", class: "btn", id: "admin-add-user", onclick: addUser }, "Add user")),
      h("div", { id: "admin-users-list" })));
  }

  // ---- snapshots ----------------------------------------------------------------------------
  function loadSnapshots() {
    return http().admin("GET", "/api/edms/snapshots").then(function (list) {
      snapsCache = list;
      if (shown()) drawSnapshots();
      return list;
    }, function (e) {
      if (shown()) ui.toast(msgOf(e), "error");
    });
  }

  function restoreSnapshot(snap) {
    ui.confirm("Restore the snapshot of " + snap.takenAt.replace("T", " ").slice(0, 16) + " (" + snap.name + ")? " + restoreWarning(snap), "Restore")
      .then(function (yes) {
        if (!yes) return;
        http().admin("POST", "/api/edms/restore", { name: snap.name }).then(function (r) {
          ui.toast("Restored " + snap.name + ". The data before it is in " + r.beforeRestore + ".");
          if (EDMS.app.reload) EDMS.app.reload();
          loadSnapshots();
        }, function (e) { ui.toast(msgOf(e), "error"); });
      });
  }

  function snapshotsTable(list) {
    if (!list.length) return h("p", { class: "sub" }, "No snapshots yet. One is taken every day at 23:00 and when the server starts.");
    return h("table", { class: "reg admin-snapshots" },
      h("thead", null, h("tr", null, ["Taken", "Kind", "Documents", ""].map(function (t) { return h("th", null, t); }))),
      h("tbody", null, list.map(function (snap) {
        return h("tr", { "data-snapshot": snap.name },
          h("td", null, snap.takenAt.replace("T", " ")), h("td", null, snapshotLabel(snap)),
          h("td", { class: "num" }, snap.documents == null ? "" : String(snap.documents)),
          h("td", { class: "actions" }, h("button", { type: "button", class: "btn btn-small", onclick: function () { restoreSnapshot(snap); } }, "Restore")));
      })));
  }

  function drawSnapshots() {
    var box = containerEl && containerEl.querySelector("#admin-snapshots-list");
    if (!box) return;
    ui.clear(box);
    box.appendChild(snapsCache ? snapshotsTable(snapsCache) : h("p", { class: "sub" }, "Loading..."));
  }

  function snapshotsSection() {
    return section("Snapshots", "admin-snapshots", h("div", null,
      h("p", { class: "sub" }, "The project data as it was each day (the newest 7 kept), and before each restore (the newest 3)."),
      h("div", { id: "admin-snapshots-list" })));
  }

  // ---- activity log (the Admin tab, and the DCC's dashboard) ----------------------------------
  var ACTIONS = ["login", "login_failed", "logout", "pin", "user", "op", "create", "update", "delete", "status", "snapshot", "restore"];
  var PER_PAGE = 50;
  var act = { filters: {}, page: 1, data: null, error: null, seq: 0 };

  // The query string of GET /api/edms/activity: from, to, username, action (when set), page, perPage.
  function activityQuery(filters, page, perPage) {
    var parts = [];
    ["from", "to", "username", "action"].forEach(function (k) {
      var v = String((filters && filters[k]) || "").trim();
      if (v) parts.push(k + "=" + encodeURIComponent(v));
    });
    parts.push("page=" + page, "perPage=" + perPage);
    return parts.join("&");
  }

  function getActivity(page, perPage) {
    return http().admin("GET", "/api/edms/activity?" + activityQuery(act.filters, page, perPage));
  }

  function loadActivity() {
    var seq = ++act.seq;
    return getActivity(act.page, PER_PAGE).then(function (r) {
      if (seq !== act.seq) return;
      act.data = r;
      act.error = null;
      drawActivity();
    }, function (e) {
      if (seq !== act.seq) return;
      act.error = msgOf(e);
      drawActivity();
    });
  }

  // Every matching row, 500 at a time, as a CSV download.
  function exportActivity() {
    var rows = [];
    function next(page) {
      return getActivity(page, 500).then(function (r) {
        rows = rows.concat(r.items || []);
        if (rows.length < r.totalItems && (r.items || []).length) return next(page + 1);
      });
    }
    return next(1).then(function () {
      ui.download("activity-" + EDMS.util.today() + ".csv", EDMS.exporter.activityCsv(rows), "text/csv;charset=utf-8");
    }, function (e) { ui.toast(msgOf(e), "error"); });
  }

  function activityTable(r) {
    var items = r.items || [];
    if (!items.length) return h("p", { class: "sub" }, "No activity matches these filters.");
    var first = (r.page - 1) * PER_PAGE + 1, last = first + items.length - 1;
    function go(page) { act.page = page; loadActivity(); }
    return h("div", null,
      h("table", { class: "reg activity-log" },
        h("thead", null, h("tr", null, ["When", "User", "Role", "Action", "Doc No", "Summary"].map(function (t) { return h("th", null, t); }))),
        h("tbody", null, items.map(function (x) {
          return h("tr", null, h("td", null, String(x.at || "").replace("T", " ")), h("td", null, x.username),
            h("td", null, roleLabel(x.role)), h("td", null, x.action), h("td", null, x.docNo), h("td", null, x.summary));
        }))),
      h("div", { class: "activity-pager" },
        h("span", { class: "sub" }, "Rows " + first + " to " + last + " of " + r.totalItems),
        h("button", { type: "button", class: "btn btn-small", disabled: r.page <= 1, onclick: function () { go(r.page - 1); } }, "Newer"),
        h("button", { type: "button", class: "btn btn-small", disabled: last >= r.totalItems, onclick: function () { go(r.page + 1); } }, "Older")));
  }

  function drawActivity() {
    var box = g.document.getElementById("activity-list");
    if (!box) return;
    ui.clear(box);
    if (act.error) box.appendChild(h("p", { class: "inline-error", role: "alert" }, act.error));
    else box.appendChild(act.data ? activityTable(act.data) : h("p", { class: "sub" }, "Loading..."));
  }

  // The section: filters, the paged list and Export CSV. It loads its rows itself.
  function activityPanel() {
    var f = act.filters;
    var from = h("input", { type: "date", class: "input", "aria-label": "From", value: f.from || "" });
    var to = h("input", { type: "date", class: "input", "aria-label": "To", value: f.to || "" });
    var user = h("input", { type: "text", class: "input", "aria-label": "User", placeholder: "User", value: f.username || "" });
    var action = h("select", { class: "input", "aria-label": "Action" },
      [h("option", { value: "" }, "All actions")].concat(ACTIONS.map(function (a) { return h("option", { value: a }, a); })));
    action.value = f.action || "";
    function apply() {
      act.filters = { from: from.value, to: to.value, username: user.value, action: action.value };
      act.page = 1;
      loadActivity();
    }
    var el = section("Activity", "activity", h("div", null,
      h("div", { class: "row activity-filters" }, field("From", from), field("To", to), field("User", user), field("Action", action),
        h("button", { type: "button", class: "btn btn-primary", onclick: apply }, "Show"),
        h("button", { type: "button", class: "btn", "data-action": "activity-export", onclick: exportActivity }, "Export CSV")),
      h("div", { id: "activity-list" })));
    user.onkeydown = function (ev) { if (ev.key === "Enter") apply(); };
    g.setTimeout(function () { drawActivity(); loadActivity(); }, 0);
    return el;
  }

  function render(container) {
    containerEl = container;
    var db = st().db;
    var old = container.querySelector(".view-scroll");
    var keep = old ? old.scrollTop : 0;
    ui.clear(container);
    container.appendChild(h("div", { class: "toolbar", role: "toolbar", "aria-label": "Admin" },
      h("strong", null, "Admin"), h("span", { class: "sub" }, "Project, accounts, the progress map, snapshots and the activity log.")));
    var scroll = h("div", { class: "view-scroll settings admin" }, projectSection(db), partiesSection(db), usersSection(), progressSection(db), snapshotsSection(), activityPanel());
    container.appendChild(scroll);
    scroll.scrollTop = keep;
    drawUsers();
    drawSnapshots();
    loadUsers();
    loadSnapshots();
  }

  // After a change, re-render unless the user is typing in a field of this view.
  function refresh(container) {
    var a = g.document.activeElement;
    if (a && container.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    render(container);
  }

  function isAdmin(state) { return !!(state && state.user && state.user.role === "sysadmin"); }

  ui.admin = { checkUsername: checkUsername, checkPin: checkPin, progressRows: progressRows, parseProgress: parseProgress,
    partyChoices: partyChoices, restoreWarning: restoreWarning, snapshotLabel: snapshotLabel,
    activityQuery: activityQuery, activityPanel: activityPanel,
    render: render, refresh: refresh, loadUsers: loadUsers, loadSnapshots: loadSnapshots };
  if (ui.registerTab) ui.registerTab({ id: "admin", label: "Admin", render: render, refresh: refresh, roles: ["sysadmin"], home: isAdmin });
})(typeof window !== "undefined" ? window : globalThis);
