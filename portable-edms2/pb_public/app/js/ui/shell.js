// Shell: header (project name, who is logged in, Change PIN, About, Log out, save status, the
// 'New changes - Reload' flag), the error banner, the tab bar (tabs per role), view switching
// and the error dialog. DOM is touched only inside functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var ROLE_LABEL = {
    sysadmin: "Sys admin", dcc: "Document controller", vendor: "Vendor",
    agent: "Review agent", client: "Client", viewer: "Viewer"
  };
  var FALLBACK_TAB = "register";
  var ORDER = ["dashboard", "register", "transmittals", "sheets", "import", "settings", "admin"];

  var tabs = [];
  var current = null;
  var refreshTimer = null;

  function $(id) { return g.document.getElementById(id); }
  function app() { return EDMS.app; }
  function st() { return EDMS.app.state; }

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  function roleLabel(role) { return ROLE_LABEL[role] || String(role || ""); }

  // A tab is shown when the user's role is in tab.roles (no roles: every role) and tab.show(state),
  // if given, says yes.
  function tabVisible(tab, state) {
    var role = state && state.user ? state.user.role : null;
    if (!role) return false;
    if (tab.roles && tab.roles.indexOf(role) < 0) return false;
    if (tab.show) { try { return !!tab.show(state); } catch (e) { return false; } }
    return true;
  }

  // registerTab({id, label, render(container) -> optional Promise, refresh?(container), roles?, show?(state)})
  ui.registerTab = function (tab) {
    tabs = tabs.filter(function (t) { return t.id !== tab.id; });
    tabs.push(tab);
  };
  function rank(t) { var i = ORDER.indexOf(t.id); return i < 0 ? ORDER.length : i; }
  function visibleTabs() {
    var s = st();
    return tabs.filter(function (t) { return tabVisible(t, s); }).sort(function (a, b) { return rank(a) - rank(b); });
  }
  // The landing tab: the first visible tab whose home(state) says yes (the dashboard, for the
  // roles it has sections for), else the register.
  function defaultTab() {
    var s = st();
    var home = visibleTabs().filter(function (t) { try { return !!(t.home && t.home(s)); } catch (e) { return false; } })[0];
    return home ? home.id : FALLBACK_TAB;
  }
  function findTab(id) {
    var list = visibleTabs(), dflt = defaultTab();
    return list.filter(function (t) { return t.id === id; })[0] ||
      list.filter(function (t) { return t.id === dflt; })[0] || list[0] || null;
  }

  // ---- header -----------------------------------------------------------------------
  function runAction(btn, fn) {
    btn.disabled = true;
    Promise.resolve().then(fn).then(function () { btn.disabled = false; }, function (e) {
      btn.disabled = false;
      ui.showError("Something went wrong", [(e && e.message) || String(e)]);
    });
  }

  // The header's buttons after the user's name, in order (no DOM: the tests read it).
  function headerButtons(s) {
    if (!s || !s.user) return [];
    return [
      { id: "btn-pin", label: "Change PIN", cls: "btn", run: function () { return ui.login.changePin(false); } },
      { id: "btn-about", label: "About", cls: "btn btn-small", run: showAbout },
      { id: "btn-logout", label: "Log out", cls: "btn", run: function () { return app().logout(); } }
    ];
  }

  function aboutText(v, projectName) {
    v = v || {};
    return ["PortableEDMS " + (v.codename || "") + " - version " + (v.text || ""),
      "Project: " + (projectName || "Untitled project")];
  }

  function showAbout() {
    var s = st();
    ui.modal({
      title: "About",
      body: ui.h("div", { class: "about-body" }, aboutText(EDMS.appVersion, s.db && s.db.settings.projectName)
        .map(function (l) { return ui.h("p", null, l); })),
      actions: [{ label: "Close", primary: true }],
      message: true
    });
  }

  function renderHeader() {
    var h = ui.h, s = st(), hdr = $("hdr");
    if (!hdr) return;
    g.document.body.setAttribute("data-mode", s.mode || "read");
    g.document.body.setAttribute("data-role", s.user ? s.user.role : "");
    var buttons = [];
    if (s.user && s.stale) {
      buttons.push(h("button", { type: "button", class: "btn btn-stale", id: "btn-reload",
        title: "Someone saved changes while you had a form open",
        onclick: function (e) { runAction(e.currentTarget, app().reload); } }, "New changes – Reload"));
    }
    if (s.user) buttons.push(h("span", { class: "who", id: "who" }, (s.user.name || s.user.username) + " · " + roleLabel(s.user.role)));
    headerButtons(s).forEach(function (b) {
      buttons.push(h("button", { type: "button", class: b.cls, id: b.id,
        onclick: function (e) { runAction(e.currentTarget, b.run); } }, b.label));
    });
    ui.clear(hdr);
    hdr.appendChild(h("div", { class: "hdr-title" },
      h("span", { class: "brand" }, "PortableEDMS"),
      h("span", { class: "project", id: "project-name" }, s.db ? (s.db.settings.projectName || "Untitled project") : "")));
    hdr.appendChild(h("div", { class: "hdr-actions" },
      h("span", { class: "save-status status-" + s.status.kind, id: "save-status", role: "status" }, app().statusText(s.status)),
      buttons));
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
    if (!tabVisible(current, st())) { showTab(defaultTab()); return; }
    renderTabs();     // a tab may have come or gone (Import goes after the MDL import)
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
    return showTab((params && params.get("tab")) || defaultTab()).then(function () {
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

  // Placeholder until ui/dashboard.js registers the real tab (same id).
  ui.registerTab({ id: "dashboard", label: "Dashboard", render: function (view) {
    var h = ui.h;
    view.appendChild(h("section", { class: "message" }, h("h1", null, "Dashboard"),
      h("p", null, "Your work list will be shown here. Until then, use the Register tab.")));
  } });

  ui.shell = {
    ROLE_LABEL: ROLE_LABEL, roleLabel: roleLabel, tabVisible: tabVisible, headerButtons: headerButtons, aboutText: aboutText,
    mount: mount, start: start, showTab: showTab, refresh: scheduleRefresh,
    showMessage: showMessage, errorBanner: ui.errorBanner,
    visibleTabs: function () { return visibleTabs().map(function (t) { return t.id; }); },
    defaultTab: defaultTab,
    tabLabel: function (id) { var t = tabs.filter(function (x) { return x.id === id; })[0]; return t ? t.label : null; },
    currentTab: function () { return current ? current.id : null; }
  };
})(typeof window !== "undefined" ? window : globalThis);
