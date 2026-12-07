// Addition requests (spec 10): a vendor or the review agent asks the controller to add a
// document to the MDL: proposed Doc No, title, class, target final status, man-hours, the
// custom fields and a reason. The request is the server op 'requestAddition'; the dashboard
// lists the requests with their state and, once rejected, the reason. DOM is touched only
// inside functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  function isBlank(v) { return v == null || String(v).trim() === ""; }
  function trim(v) { return v == null ? "" : String(v).trim(); }

  function manHoursOf(v) {
    if (isBlank(v)) return null;
    var n = typeof v === "number" ? v : Number(String(v).trim());
    return isFinite(n) && n >= 0 ? n : NaN;
  }

  // validate(db, fields) -> the first problem as a message, or null. db is the user's view: a
  // Doc No used by another party's document is caught by the server.
  function validate(db, f) {
    f = f || {};
    if (isBlank(f.docNo)) return "Enter the document number";
    if (isBlank(f.title)) return "Enter the title";
    if (EDMS.model.findDocByNo(db, trim(f.docNo))) return "Document " + trim(f.docNo) + " is already in the register";
    if (isNaN(manHoursOf(f.manHours))) return "Man-hours must be a number of 0 or more";
    return null;
  }

  // Form values -> the op's arguments: blanks become null, man-hours a number; custom values
  // left blank are dropped.
  function buildArgs(f, reason) {
    f = f || {};
    var custom = {};
    Object.keys(f.custom || {}).forEach(function (k) { if (!isBlank(f.custom[k])) custom[k] = f.custom[k]; });
    return {
      fields: { docNo: trim(f.docNo), title: trim(f.title), docClass: isBlank(f.docClass) ? null : f.docClass,
        targetFinal: isBlank(f.targetFinal) ? null : f.targetFinal, manHours: manHoursOf(f.manHours), custom: custom },
      reason: trim(reason)
    };
  }

  // ---- UI -----------------------------------------------------------------------------------
  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function friendly(e) { return ui.docPanel ? ui.docPanel.friendlyError(e) : String((e && e.message) || e); }

  function openRequest() {
    var s = st(), db = s.db, user = s.user;
    if (!EDMS.roles.isOriginatorRole(user)) { ui.toast("Only vendors and the review agent request additions.", "warn"); return null; }
    var f = { docNo: "", title: "", docClass: "", targetFinal: "", manHours: "", custom: {} };
    var reason = "";
    var errBox = h("div", { class: "form-error", role: "alert", hidden: true });
    function showErr(msg) { errBox.textContent = msg || ""; errBox.hidden = !msg; }
    function row(label, control) { return h("label", { class: "frow" }, h("span", { class: "field-label" }, label), control); }
    function text(key, label, attrs) {
      return row(label, h("input", Object.assign({ type: "text", class: "input", "aria-label": label, oninput: function (e) { f[key] = e.target.value; } }, attrs || {})));
    }
    function select(key, label, options) {
      return row(label, h("select", { class: "select", "aria-label": label, onchange: function (e) { f[key] = e.target.value; } },
        h("option", { value: "" }, "—"), options.map(function (o) { return h("option", { value: o.value }, o.label); })));
    }
    var customRows = (db.settings.customFields || []).map(function (cf) {
      var set = function (e) { f.custom[cf.id] = cf.type === "number" && !isBlank(e.target.value) ? Number(e.target.value) : e.target.value; };
      if (cf.type === "list") {
        return row(cf.label, h("select", { class: "select", "aria-label": cf.label, onchange: set },
          h("option", { value: "" }, "—"), (cf.options || []).map(function (o) { return h("option", { value: o }, o); })));
      }
      return row(cf.label, h("input", { type: cf.type === "number" ? "number" : cf.type === "date" ? "date" : "text", class: "input", "aria-label": cf.label, oninput: set }));
    });
    var body = h("form", { class: "ar-form", onsubmit: function (e) { e.preventDefault(); } },
      h("div", { class: "form-grid" },
        text("docNo", "Proposed Doc No"),
        text("title", "Title"),
        select("docClass", "Class", [{ value: "VD", label: "VD (vendor)" }, { value: "DD", label: "DD (design)" }]),
        select("targetFinal", "Final status", (db.settings.lists.finalStatus || []).map(function (x) { return { value: x, label: x }; })),
        text("manHours", "Man-hours", { inputmode: "decimal" }),
        customRows),
      row("Reason", h("textarea", { class: "input", rows: 3, "aria-label": "Reason", oninput: function (e) { reason = e.target.value; } })),
      errBox);

    function submit(close) {
      var problem = validate(db, f);
      if (problem) { showErr(problem); return; }
      var args = buildArgs(f, reason), r;
      try { r = EDMS.app.op("requestAddition", args); } catch (e) { showErr(friendly(e)); return; }
      close();
      r.saved.then(function (ok) { if (ok) ui.toast("Addition request sent for " + args.fields.docNo + ".", "info"); });
    }
    return ui.modal({ title: "Request addition", body: body, wide: true,
      actions: [{ label: "Cancel" }, { label: "Send request", primary: true, onClick: submit }] });
  }

  ui.additions = { validate: validate, buildArgs: buildArgs, openRequest: openRequest };
})(typeof window !== "undefined" ? window : globalThis);
