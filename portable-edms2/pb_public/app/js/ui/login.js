// Login and PIN screens (EDMS.ui.login). Full-page views, not modals: they cannot be closed
// with Escape and do not count as an open form. Talk to the server through EDMS.http.
//   show() -> Promise<user>          name list + PIN; resolves after a good login
//   changePin(force) -> Promise<void> current PIN, new PIN twice; force: no Cancel (first login)
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};
  var LAST_KEY = "edms2.lastUser";
  var PIN_RE = /^[0-9]{4}$/;

  function lastUser() { try { return g.localStorage.getItem(LAST_KEY) || ""; } catch (e) { return ""; } }
  function rememberUser(u) { try { g.localStorage.setItem(LAST_KEY, u); } catch (e) { /* blocked */ } }

  function screen(title, sub, form) {
    var h = ui.h;
    var el = h("div", { class: "login-screen", role: "dialog", "aria-modal": "true", "aria-label": title },
      h("div", { class: "login-box" },
        h("div", { class: "login-brand" }, "PortableEDMS"),
        h("h1", { class: "login-title" }, title),
        sub ? h("p", { class: "login-sub" }, sub) : null,
        form));
    g.document.body.appendChild(el);
    return function close() { if (el.parentNode) el.parentNode.removeChild(el); };
  }

  function pinInput(id, label) {
    var h = ui.h;
    var input = h("input", { id: id, class: "input pin", type: "password", inputmode: "numeric", autocomplete: "off",
      maxlength: "4", pattern: "[0-9]{4}", required: true });
    return { input: input, row: h("div", { class: "row" }, h("label", { for: id }, label), input) };
  }

  function show() {
    var h = ui.h;
    return new Promise(function (resolve) {
      var select = h("select", { id: "login-user", class: "select", required: true });
      var pin = pinInput("login-pin", "PIN");
      var msg = h("p", { class: "login-error", role: "alert" });
      var btn = h("button", { type: "submit", class: "btn btn-primary" }, "Log in");
      var form = h("form", { class: "login-form", novalidate: true },
        h("div", { class: "row" }, h("label", { for: "login-user" }, "Name"), select), pin.row, msg,
        h("div", { class: "login-actions" }, btn));
      var close = screen("Log in", null, form);

      function loadNames() {
        msg.textContent = "";
        EDMS.http.loginNames().then(function (list) {
          ui.clear(select);
          var last = lastUser();
          select.appendChild(h("option", { value: "" }, "Choose your name…"));
          (list || []).forEach(function (u) {
            select.appendChild(h("option", { value: u.username, selected: u.username === last }, u.name ? u.name + " (" + u.username + ")" : u.username));
          });
          (last && select.value ? pin.input : select).focus();
        }, function (e) {
          msg.textContent = (e && e.message) || "Cannot reach the server";
          msg.appendChild(h("button", { type: "button", class: "btn btn-small", onclick: loadNames }, "Try again"));
        });
      }

      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        msg.textContent = "";
        if (!select.value) { msg.textContent = "Choose your name"; select.focus(); return; }
        if (!PIN_RE.test(pin.input.value)) { msg.textContent = "The PIN is 4 digits"; pin.input.focus(); return; }
        btn.disabled = true;
        EDMS.http.login(select.value, pin.input.value).then(function (user) {
          rememberUser(select.value);
          close();
          resolve(user);
        }, function (e) {
          btn.disabled = false;
          pin.input.value = "";
          msg.textContent = (e && e.message) || "Could not log in";
          pin.input.focus();
        });
      });
      loadNames();
    });
  }

  function changePin(force) {
    var h = ui.h;
    return new Promise(function (resolve) {
      var cur = pinInput("pin-old", "Current PIN");
      var nw = pinInput("pin-new", "New PIN (4 digits)");
      var again = pinInput("pin-again", "New PIN again");
      var msg = h("p", { class: "login-error", role: "alert" });
      var btn = h("button", { type: "submit", class: "btn btn-primary" }, "Change PIN");
      var cancel = force ? null : h("button", { type: "button", class: "btn", onclick: function () { close(); resolve(); } }, "Cancel");
      var form = h("form", { class: "login-form", novalidate: true }, cur.row, nw.row, again.row, msg,
        h("div", { class: "login-actions" }, cancel, btn));
      var close = screen(force ? "Choose your own PIN" : "Change PIN",
        force ? "You logged in with a starting PIN. Choose a 4-digit PIN only you know before you go on." : null, form);
      cur.input.focus();

      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        msg.textContent = "";
        var a = nw.input.value;
        if (!PIN_RE.test(cur.input.value)) { msg.textContent = "Type your current 4-digit PIN"; cur.input.focus(); return; }
        if (!PIN_RE.test(a)) { msg.textContent = "The new PIN must be exactly 4 digits"; nw.input.focus(); return; }
        if (a === "0000") { msg.textContent = "Choose a PIN other than 0000"; nw.input.focus(); return; }
        if (a !== again.input.value) { msg.textContent = "The two new PINs are not the same"; again.input.focus(); return; }
        btn.disabled = true;
        EDMS.http.changePin(cur.input.value, a).then(function () {
          close();
          if (ui.toast) ui.toast("PIN changed");
          resolve();
        }, function (e) {
          btn.disabled = false;
          msg.textContent = (e && e.message) || "The PIN was not changed";
        });
      });
    });
  }

  ui.login = { show: show, changePin: changePin };
})(typeof window !== "undefined" ? window : globalThis);
