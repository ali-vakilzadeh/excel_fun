// DOM helpers: h() element builder, toast, modal, confirm, prompt, download, afterPointer.
// Text always goes in as text nodes / attributes (never innerHTML), because titles and other
// values come from CSV imports and a shared data file.
// The DOM is touched only inside these functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var PROPS = { value: 1, checked: 1, selected: 1, disabled: 1, indeterminate: 1 };

  function append(el, child) {
    if (child === null || child === undefined || child === false || child === true) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    if (typeof child === "string" || typeof child === "number") { el.appendChild(g.document.createTextNode(String(child))); return; }
    el.appendChild(child);
  }

  // h('tr', {class: 'x', 'data-id': 1, onclick: fn, style: {width: '3em'}}, 'text', [nodes], null)
  function h(tag, attrs) {
    var el = g.document.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v === null || v === undefined || v === false) return;
      if (k.slice(0, 2) === "on" && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "style" && typeof v === "object") Object.keys(v).forEach(function (p) { el.style[p] = v[p]; });
      else if (PROPS[k]) el[k] = v;
      else el.setAttribute(k === "className" ? "class" : k, v === true ? "" : String(v));
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); return el; }

  function toast(msg, kind) {
    var host = g.document.getElementById("toasts");
    if (!host) return;
    kind = kind || "info";
    var t = h("div", { class: "toast toast-" + kind, role: kind === "error" ? "alert" : "status" }, msg);
    host.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, kind === "info" ? 4000 : 8000);
  }

  // modal({title, body: Element|string, actions: [{label, primary?, onClick(close)}], onClose, wide?, message?}) -> close()
  // Open modals other than messages ({message: true}): the controller does not reload the db
  // under them (ui.isFormOpen). Other screens can add checks with ui.addFormGuard(fn).
  var openForms = [], formGuards = [];
  function isFormOpen() {
    if (openForms.length) return true;
    for (var i = 0; i < formGuards.length; i++) { try { if (formGuards[i]()) return true; } catch (e) { /* a guard never blocks */ } }
    return false;
  }
  function closeForm() { var c = openForms[openForms.length - 1]; if (c) c(); }
  function addFormGuard(fn) { formGuards.push(fn); }

  function modal(o) {
    var doc = g.document;
    var prevFocus = doc.activeElement;
    var closed = false;
    var overlay, box;
    function close() {
      if (closed) return;
      closed = true;
      doc.removeEventListener("keydown", onKey, true);
      var at = openForms.indexOf(close);
      if (at >= 0) openForms.splice(at, 1);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (o.onClose) o.onClose();
      if (prevFocus && prevFocus.focus) { try { prevFocus.focus(); } catch (e) { /* gone */ } }
    }
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); close(); }
    }
    var buttons = (o.actions || [{ label: "OK", primary: true }]).map(function (a) {
      return h("button", { type: "button", class: a.primary ? "btn btn-primary" : "btn",
        onclick: function () { if (a.onClick) a.onClick(close); else close(); } }, a.label);
    });
    box = h("div", { class: o.wide ? "modal modal-wide" : "modal", role: "dialog", "aria-modal": "true", "aria-label": o.title || "Dialog" },
      o.title ? h("h2", { class: "modal-title" }, o.title) : null,
      h("div", { class: "modal-body" }, o.body || null),
      h("div", { class: "modal-actions" }, buttons));
    overlay = h("div", { class: "overlay" }, box);
    doc.body.appendChild(overlay);
    doc.addEventListener("keydown", onKey, true);
    if (!o.message) openForms.push(close);
    var first = box.querySelector("input, select, textarea") || buttons.filter(function (b) { return b.className.indexOf("btn-primary") >= 0; })[0] || buttons[0];
    if (first) first.focus();
    return close;
  }

  function confirm(msg, okLabel) {
    return new Promise(function (resolve) {
      var answer = false;
      modal({
        title: "Please confirm", message: true,
        body: h("p", null, msg),
        actions: [
          { label: "Cancel" },
          { label: okLabel || "OK", primary: true, onClick: function (close) { answer = true; close(); } }
        ],
        onClose: function () { resolve(answer); }
      });
    });
  }

  // prompt({title, label, value, okLabel}) -> Promise<string|null>
  function prompt(o) {
    return new Promise(function (resolve) {
      var result = null;
      var input = h("input", { type: "text", class: "input", value: o.value || "", "aria-label": o.label || o.title });
      function ok(close) { result = input.value; close(); }
      var form = h("form", { onsubmit: function (e) { e.preventDefault(); ok(closeFn); } },
        o.label ? h("label", { class: "field-label" }, o.label) : null, input);
      var closeFn = modal({
        title: o.title,
        body: form,
        actions: [{ label: "Cancel" }, { label: o.okLabel || "OK", primary: true, onClick: ok }],
        onClose: function () { resolve(result); }
      });
    });
  }

  function download(filename, text, mime) {
    var doc = g.document;
    var url = g.URL.createObjectURL(new g.Blob([text], { type: mime || "text/plain;charset=utf-8" }));
    var a = h("a", { href: url, download: filename, style: { display: "none" } });
    doc.body.appendChild(a);
    a.click();
    doc.body.removeChild(a);
    setTimeout(function () { g.URL.revokeObjectURL(url); }, 1000);
  }

  // Holds re-renders while a mouse button or finger is down. Pressing a button blurs a text field
  // whose change event commits; re-rendering at that moment replaced the pressed button, so its
  // click was lost (press again). Held work runs just after pointerup, which is after the click.
  // A press whose pointerup never arrives (released outside the window) is let go after
  // SAFETY_MS, so the view cannot stay frozen.
  var SAFETY_MS = 1500;
  function pointerGate(target, setTimer) {
    var down = false, press = 0, safetyFor = -1, queue = [];
    function flush() { if (down) return; var q = queue; queue = []; q.forEach(function (fn) { fn(); }); }
    function release() { if (!down) return; down = false; setTimer(flush, 0); }
    target.addEventListener("pointerdown", function () { down = true; press++; }, true);
    target.addEventListener("pointerup", release, true);
    target.addEventListener("pointercancel", release, true);
    return function later(fn) {
      if (!down) { fn(); return; }
      queue.push(fn);
      if (safetyFor === press) return;
      var mine = safetyFor = press;
      setTimer(function () { if (press === mine) release(); }, SAFETY_MS);
    };
  }
  var gate = g.document && g.document.addEventListener ? pointerGate(g.document, function (fn, ms) { return setTimeout(fn, ms); }) : null;
  function afterPointer(fn) { if (gate) gate(fn); else fn(); }

  // ---- file links ------------------------------------------------------------------------
  // What a stored path points at: a file kept by the server ({kind:'server', path}), a web link
  // ({kind:'web', href}), or null (blank, or a drive/share/file: path a web page cannot open).
  var BACKSLASH = String.fromCharCode(92);
  function fileTarget(path) {
    if (path == null) return null;
    var raw = String(path).trim();
    if (!raw) return null;
    var s = raw.split(BACKSLASH).join("/");
    var scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s);
    if (scheme) {
      var sc = scheme[1].toLowerCase();
      if (sc === "http" || sc === "https") return { kind: "web", href: s };
      return null;                                   // C:/..., file:, mailto:, javascript: ...
    }
    if (s.slice(0, 2) === "//" || s.charAt(0) === "/") return null;   // //server/share, /abs
    return { kind: "server", path: raw };
  }

  // Opens a server file in a new tab. The tab is opened at once (inside the click, so the
  // browser allows it) and pointed at the file when its short-lived link arrives.
  function openFile(path) {
    var t = fileTarget(path);
    if (!t) return Promise.resolve(false);
    if (t.kind === "web") { g.open(t.href, "_blank", "noopener"); return Promise.resolve(true); }
    var w = g.open("about:blank", "_blank");
    return Promise.resolve().then(function () { return EDMS.http.fileUrl(t.path); }).then(function (url) {
      if (w) { try { w.opener = null; } catch (e) { /* some browsers lock it */ } w.location.href = url; }
      else g.location.assign(url);
      return true;
    }, function (e) {
      if (w) w.close();
      toast("Could not open the file: " + ((e && e.message) || e), "error");
      return false;
    });
  }

  // A link for a stored path: label (default the file name) that opens it; plain text when
  // the browser cannot open it.
  function fileLink(path, label) {
    var t = fileTarget(path);
    var name = label || String(path == null ? "" : path).split(BACKSLASH).join("/").split("/").pop();
    if (!t) return h("span", { class: "file-missing", title: "Open this from Windows Explorer" }, String(path == null ? "" : path));
    return h("a", { href: t.kind === "web" ? t.href : "#", class: "file-link", target: "_blank", rel: "noopener",
      onclick: function (e) { e.preventDefault(); openFile(path); } }, name);
  }

  // The previous values of a patch's keys, for record.update's stale-copy check.
  function baseFor(rec, patch) {
    var base = {};
    Object.keys(patch || {}).forEach(function (k) { base[k] = rec && rec[k] !== undefined ? rec[k] : null; });
    return JSON.parse(JSON.stringify(base));
  }

  ui.fileTarget = fileTarget;
  ui.openFile = openFile;
  ui.fileLink = fileLink;
  ui.baseFor = baseFor;
  ui.h = h;
  ui.clear = clear;
  ui.pointerGate = pointerGate;
  ui.afterPointer = afterPointer;
  ui.toast = toast;
  ui.modal = modal;
  ui.isFormOpen = isFormOpen;
  ui.closeForm = closeForm;
  ui.addFormGuard = addFormGuard;
  ui.confirm = confirm;
  ui.prompt = prompt;
  ui.download = download;
})(typeof window !== "undefined" ? window : globalThis);
