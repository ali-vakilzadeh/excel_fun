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

  // The request form: the fields of spec 10, starting from init. Returns {body, f, reason()}.
  function requestForm(db, init, withReason) {
    init = init || {};
    var f = { docNo: init.docNo || "", title: init.title || "", docClass: init.docClass || "", targetFinal: init.targetFinal || "",
      manHours: init.manHours == null ? "" : String(init.manHours), custom: JSON.parse(JSON.stringify(init.custom || {})) };
    var reason = "";
    var errBox = h("div", { class: "form-error", role: "alert", hidden: true });
    function row(label, control) { return h("label", { class: "frow" }, h("span", { class: "field-label" }, label), control); }
    function text(key, label, attrs) {
      return row(label, h("input", Object.assign({ type: "text", class: "input", "aria-label": label, value: f[key], oninput: function (e) { f[key] = e.target.value; } }, attrs || {})));
    }
    function select(key, label, options) {
      if (f[key] && !options.some(function (o) { return o.value === f[key]; })) options = options.concat([{ value: f[key], label: f[key] }]);
      return row(label, h("select", { class: "select", "aria-label": label, onchange: function (e) { f[key] = e.target.value; } },
        h("option", { value: "" }, "—"), options.map(function (o) { return h("option", { value: o.value, selected: o.value === f[key] }, o.label); })));
    }
    var customRows = (db.settings.customFields || []).map(function (cf) {
      var cur = f.custom[cf.id] == null ? "" : String(f.custom[cf.id]);
      var set = function (e) { f.custom[cf.id] = cf.type === "number" && !isBlank(e.target.value) ? Number(e.target.value) : e.target.value; };
      if (cf.type === "list") {
        return row(cf.label, h("select", { class: "select", "aria-label": cf.label, onchange: set },
          h("option", { value: "" }, "—"), (cf.options || []).map(function (o) { return h("option", { value: o, selected: o === cur }, o); })));
      }
      return row(cf.label, h("input", { type: cf.type === "number" ? "number" : cf.type === "date" ? "date" : "text", class: "input", "aria-label": cf.label, value: cur, oninput: set }));
    });
    var body = h("form", { class: "ar-form", onsubmit: function (e) { e.preventDefault(); } },
      h("div", { class: "form-grid" },
        text("docNo", "Proposed Doc No"),
        text("title", "Title"),
        select("docClass", "Class", [{ value: "VD", label: "VD (vendor)" }, { value: "DD", label: "DD (design)" }]),
        select("targetFinal", "Final status", (db.settings.lists.finalStatus || []).map(function (x) { return { value: x, label: x }; })),
        text("manHours", "Man-hours", { inputmode: "decimal" }),
        customRows),
      withReason ? row("Reason", h("textarea", { class: "input", rows: 3, "aria-label": "Reason", oninput: function (e) { reason = e.target.value; } })) : null,
      errBox);
    return { body: body, f: f, reason: function () { return reason; },
      showErr: function (msg) { errBox.textContent = msg || ""; errBox.hidden = !msg; } };
  }

  function openRequest() {
    var s = st(), db = s.db, user = s.user;
    if (!EDMS.roles.isOriginatorRole(user)) { ui.toast("Only vendors and the review agent request additions.", "warn"); return null; }
    var form = requestForm(db, null, true), f = form.f;
    function submit(close) {
      var problem = validate(db, f);
      if (problem) { form.showErr(problem); return; }
      var args = buildArgs(f, form.reason()), r;
      try { r = EDMS.app.op("requestAddition", args); } catch (e) { form.showErr(friendly(e)); return; }
      close();
      r.saved.then(function (ok) { if (ok) ui.toast("Addition request sent for " + args.fields.docNo + ".", "info"); });
    }
    return ui.modal({ title: "Request addition", body: form.body, wide: true,
      actions: [{ label: "Cancel" }, { label: "Send request", primary: true, onClick: submit }] });
  }

  // ---- the DCC decides (spec 10) ---------------------------------------------------------------
  // approveArgs(ar, fields) -> decideAddition's arguments; the fields as the DCC edited them.
  function approveArgs(ar, f) { return { id: ar.id, approve: true, fields: buildArgs(f, "").fields }; }
  function rejectArgs(ar, reason) { return { id: ar.id, approve: false, reason: trim(reason) }; }

  // Runs decideAddition; the form stays open on a local refusal and closes once applied.
  function decide(args, done, onError) {
    var r;
    try { r = EDMS.app.op("decideAddition", args); } catch (e) { onError(friendly(e)); return null; }
    done();
    return r.saved;
  }

  function openApprove(arId) {
    var db = st().db, ar = EDMS.model.get(db, "additionRequests", arId);
    if (!ar) return null;
    var form = requestForm(db, ar.fields, false), f = form.f;
    var who = EDMS.model.partyName(db, ar.partyId);
    var intro = h("p", { class: "sub" }, ar.number + " from " + who + (ar.reason ? ": " + ar.reason : "") + ". Check or edit the fields; Approve adds the document to the register for " + who + ".");
    return ui.modal({ title: "Approve " + ar.number, body: h("div", null, intro, form.body), wide: true,
      actions: [{ label: "Cancel" }, { label: "Approve", primary: true, onClick: function (close) {
        var problem = validate(db, f);
        if (problem) { form.showErr(problem); return; }
        var saved = decide(approveArgs(ar, f), close, form.showErr);
        if (saved) saved.then(function (ok) { if (ok) ui.toast("Approved " + ar.number + ": " + trim(f.docNo) + " is in the register.", "info"); });
      } }] });
  }

  function openReject(arId) {
    var db = st().db, ar = EDMS.model.get(db, "additionRequests", arId);
    if (!ar) return Promise.resolve(null);
    return ui.prompt({ title: "Reject " + ar.number, label: "Reason (the requester sees it)", okLabel: "Reject" }).then(function (reason) {
      if (reason == null) return null;
      if (isBlank(reason)) { ui.toast("A reason is required to reject a request.", "warn"); return null; }
      var saved = decide(rejectArgs(ar, reason), function () {}, function (msg) { ui.toast(msg, "error"); });
      if (saved) saved.then(function (ok) { if (ok) ui.toast("Rejected " + ar.number + ".", "info"); });
      return saved;
    });
  }

  ui.additions = { validate: validate, buildArgs: buildArgs, approveArgs: approveArgs, rejectArgs: rejectArgs,
    openRequest: openRequest, openApprove: openApprove, openReject: openReject };
})(typeof window !== "undefined" ? window : globalThis);
