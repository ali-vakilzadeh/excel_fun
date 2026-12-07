// Shell: header (project, mode, Edit/Done/Save/Reload, save status), conflict and error
// banners, tab bar, view switching, and the dialogs the controller asks for
// (askUserName, lockHeld, showError). DOM is touched only inside functions.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var tabs = [];
  var current = null;
  var refreshTimer = null;

  function $(id) { return g.document.getElementById(id); }
  function app() { return EDMS.app; }
  function st() { return EDMS.app.state; }

  // registerTab({id, label, render(container) -> optional Promise, refresh?(container), editOnly?})
  ui.registerTab = function (tab) {
    tabs = tabs.filter(function (t) { return t.id !== tab.id; });
    tabs.push(tab);
  };
  function visibleTabs() {
    return tabs.filter(function (t) { return !t.editOnly || st().mode === "edit"; });
  }
  function findTab(id) {
    var list = visibleTabs();
    return list.filter(function (t) { return t.id === id; })[0] || list[0] || null;
  }

  // ---- header -----------------------------------------------------------------------
  function localTime(iso) {
    var d = iso ? new Date(iso) : null;
    return d && !isNaN(d.getTime()) ? d.toLocaleString() : "unknown time";
  }

  function runAction(btn, fn) {
    btn.disabled = true;
    Promise.resolve().then(fn).then(function () { btn.disabled = false; }, function (e) {
      btn.disabled = false;
      ui.showError("Something went wrong", [(e && e.message) || String(e)]);
    });
  }

  function renderHeader() {
    var h = ui.h, s = st(), hdr = $("hdr");
    if (!hdr) return;
    var editing = s.mode === "edit";
    var download = s.adapter && s.adapter.kind === "download";
    g.document.body.setAttribute("data-mode", s.mode);
    var buttons = [];
    // Edit always opens data/data.js of the picked folder, so a page showing another data file
    // (?data=, e.g. demo.html) offers no Edit: it would switch to a different project.
    var otherFile = !!s.dataUrl && s.dataUrl !== "data/data.js";
    if (s.db) {
      if (!editing) {
        if (!otherFile) {
          buttons.push(h("button", { type: "button", class: "btn btn-edit", id: "btn-edit",
            onclick: function (e) { runAction(e.currentTarget, app().enterEdit); } }, "Edit"));
        }
      } else {
        if (download || s.dirty) {
          buttons.push(h("button", { type: "button", class: "btn", id: "btn-save",
            onclick: function (e) { runAction(e.currentTarget, app().save); } }, download ? "Save (download)" : "Save now"));
        }
        buttons.push(h("button", { type: "button", class: "btn btn-done", id: "btn-done",
          onclick: function (e) { runAction(e.currentTarget, app().doneEditing); } }, "Done editing"));
      }
      buttons.push(h("button", { type: "button", class: "btn", id: "btn-reload",
        onclick: function (e) { runAction(e.currentTarget, app().reload); } }, "Reload"));
    }
    var badge = editing
      ? h("span", { class: "mode-badge mode-edit" }, "Editing as " + s.userName + (download ? " (download mode)" : ""))
      : h("span", { class: "mode-badge mode-read" }, otherFile ? "Read-only – viewing " + s.dataUrl : "Read-only");
    var statusText = app().statusText(s.status);
    ui.clear(hdr);
    hdr.appendChild(h("div", { class: "hdr-title" },
      h("span", { class: "brand" }, "PortableEDMS"),
      h("span", { class: "project", id: "project-name" }, s.db ? (s.db.settings.projectName || "Untitled project") : "")));
    hdr.appendChild(h("div", { class: "hdr-actions" },
      h("span", { class: "save-status status-" + s.status.kind, id: "save-status", role: "status" }, statusText),
      badge, buttons));
    renderBanner();
  }

  function renderBanner() {
    var h = ui.h, s = st(), el = $("banner");
    if (!el) return;
    ui.clear(el);
    if (!s.conflict) { el.hidden = true; return; }
    var who = s.conflict.holder && s.conflict.holder.user;
    var msg = s.conflict.code === "LOCK_LOST"
      ? (who || "Someone else") + " has taken over editing. Your latest changes are not saved."
      : "Someone else saved the data file after you loaded it. Your latest changes are not saved.";
    el.hidden = false;
    el.className = "banner banner-conflict";
    el.appendChild(h("span", null, msg + " Reload to see their version (your unsaved changes are dropped), or download your version first."));
    el.appendChild(h("button", { type: "button", class: "btn", onclick: function (e) { runAction(e.currentTarget, app().downloadMine); } }, "Download my version"));
    el.appendChild(h("button", { type: "button", class: "btn btn-primary", onclick: function (e) { runAction(e.currentTarget, app().reload); } }, "Reload"));
  }

  ui.errorBanner = function (msg) {
    var el = $("errbar");
    if (!el) return;
    el.hidden = false;
    ui.clear(el);
    el.appendChild(ui.h("span", null, "Error: " + msg + " Reload the page; if it keeps happening, tell the document controller."));
  };

  // ---- tabs and views -------------------------------------------------------------
  function renderTabs() {
    var h = ui.h, el = $("tabs");
    if (!el) return;
    ui.clear(el);
    visibleTabs().forEach(function (t) {
      el.appendChild(h("button", { type: "button", role: "tab", class: "tab", id: "tab-" + t.id,
        "aria-selected": current && current.id === t.id ? "true" : "false",
        onclick: function () { showTab(t.id); } }, t.label));
    });
  }

  function showTab(id) {
    var t = findTab(id);
    current = t;
    renderTabs();
    var view = $("view");
    ui.clear(view);
    if (!t) return Promise.resolve();
    return Promise.resolve(t.render(view));
  }

  function refreshView() {
    refreshTimer = null;
    renderHeader();   // the project name may have changed
    if (!current || !st().db) return;
    if (current.editOnly && st().mode !== "edit") { showTab("register"); return; }
    if (current.refresh) current.refresh($("view"));
    else showTab(current.id);
  }
  function scheduleRefresh() {
    if (refreshTimer) return;
    // refreshTimer stays set while the refresh waits for a pressed button's click (afterPointer).
    refreshTimer = setTimeout(function () { (ui.afterPointer || function (fn) { fn(); })(refreshView); }, 0);
  }

  var mounted = false;
  function mount() {
    if (!mounted) {
      mounted = true;
      EDMS.bus.on("app:state", renderHeader);
      EDMS.bus.on("app:mode", function () { renderHeader(); renderTabs(); scheduleRefresh(); EDMS.bus.emit("ui:refresh"); });
      EDMS.bus.on("app:loaded", function () { renderHeader(); scheduleRefresh(); EDMS.bus.emit("ui:refresh"); });
      EDMS.bus.on("db:changed", scheduleRefresh);
    }
    renderHeader();
  }

  function start(params) {
    return showTab((params && params.get("tab")) || "register").then(function () {
      var docNo = params && params.get("doc");
      if (docNo && ui.docPanel) ui.docPanel.openByNo(docNo);
    });
  }

  function showMessage(title, lines, extra) {
    var h = ui.h, view = $("view");
    ui.clear(view);
    view.appendChild(h("section", { class: "message" }, h("h1", null, title),
      (lines || []).map(function (l) { return h("p", null, l); }), extra || null));
  }

  function showNoDatabase(dataUrl) {
    showMessage("No database found", [
      "The app could not read " + dataUrl + ".",
      "Open index.html from the PortableEDMS folder on the share, next to its data folder. If this is a new project, copy an empty data.js into the data folder first."
    ]);
  }

  // ---- dialogs used by the controller -------------------------------------------
  ui.askUserName = function (current) {
    return ui.prompt({ title: "Your name", label: "Other people see this name while you edit.", value: current || "", okLabel: "Continue" });
  };

  ui.lockHeld = function (info) {
    var h = ui.h, holder = info.holder || {};
    var who = holder.user || "Someone";
    var where = holder.machine ? " on " + holder.machine : "";
    var lines = [h("p", null, who + where + " has been editing since " + localTime(holder.since) + ".")];
    if (info.stale) lines.push(h("p", null, "That lock is more than 12 hours old. They probably closed the app without clicking Done editing."));
    else if (info.sameUser) lines.push(h("p", null, "The lock is in your name. If you closed a window without clicking Done editing, take over. If you are still editing in another window, taking over makes that window's saves fail."));
    else lines.push(h("p", null, "Only one person can edit at a time. Ask them to click Done editing, then try again."));
    return new Promise(function (resolve) {
      var choice = "readonly";
      var actions = [{ label: "Open read-only", primary: !info.canTakeOver }];
      if (info.canTakeOver) actions.push({ label: "Take over", primary: true, onClick: function (close) { choice = "takeover"; close(); } });
      ui.modal({ title: "Someone is editing", body: h("div", null, lines), actions: actions, onClose: function () { resolve(choice); } });
    });
  };

  ui.showError = function (title, lines) {
    var h = ui.h;
    var list = (lines || []).slice(0, 50);
    var more = (lines || []).length - list.length;
    ui.modal({
      title: title,
      body: h("div", { class: "error-body" }, list.length > 1
        ? h("ul", null, list.map(function (l) { return h("li", null, l); }), more > 0 ? h("li", null, "… and " + more + " more") : null)
        : h("p", null, list[0] || "")),
      actions: [{ label: "OK", primary: true }],
      message: true
    });
  };

  ui.shell = {
    mount: mount, start: start, showTab: showTab, refresh: scheduleRefresh,
    showMessage: showMessage, showNoDatabase: showNoDatabase, errorBanner: ui.errorBanner,
    currentTab: function () { return current ? current.id : null; }
  };
})(typeof window !== "undefined" ? window : globalThis);
