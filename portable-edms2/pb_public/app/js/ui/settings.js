// Settings tab (edit mode only): project name, reviewers A/B, parties, code lists, custom fields,
// numbering patterns, saved views, backups and a full-database download. Every change is
// committed on 'change' through EDMS.app.commit; refusals (a code in use, the last reviewer,
// the last approving result...) are shown next to the control and the control is put back.
// DOM is touched only inside functions, so the file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var ui = EDMS.ui = EDMS.ui || {};

  var NUMBERING = [
    { key: "trIn", label: "Incoming transmittals" }, { key: "trOut", label: "Outgoing transmittals" },
    { key: "crs", label: "Comment sheets" }, { key: "rpl", label: "Reply sheets" }
  ];
  var LIST_TITLES = { finalStatus: "Final statuses", issuePurpose: "Issue purposes" };

  // ---- pure helpers (tested in Node) -----------------------------------------------------
  function checkPattern(pattern) {
    var p = String(pattern == null ? "" : pattern).trim();
    EDMS.numbering.parsePattern(p);   // throws BAD_PATTERN
    return p;
  }

  // Next number a draft pattern would give, computed on a copy of the settings.
  function numberingPreview(db, key, pattern) {
    var p = checkPattern(pattern);
    var numbering = Object.assign({}, db.settings.numbering);
    numbering[key] = p;
    var copy = Object.assign({}, db, { settings: Object.assign({}, db.settings, { numbering: numbering }) });
    return EDMS.numbering.nextNumber(copy, key);
  }

  function parseOptions(text) {
    var out = [];
    String(text == null ? "" : text).split(",").forEach(function (s) {
      var v = s.trim();
      if (v && out.indexOf(v) < 0) out.push(v);
    });
    return out;
  }

  // ---- UI -----------------------------------------------------------------------------------
  var containerEl = null;

  function st() { return EDMS.app.state; }
  function h() { return ui.h.apply(null, arguments); }
  function friendly(e) {
    var msg = ui.docPanel ? ui.docPanel.friendlyError(e) : String((e && e.message) || e);
    if (e && e.code === "IN_USE" && /^Cannot delete parties/.test(String(e.message))) {
      var i = String(e.message).lastIndexOf("': ");
      msg = "This party cannot be deleted: " + (i >= 0 ? String(e.message).slice(i + 3) : msg) + ".";
    }
    return msg;
  }

  // Runs a change; on a refusal shows it in msgEl (or a toast) and returns false.
  function change(fn, msgEl) {
    if (msgEl) { ui.clear(msgEl); msgEl.className = "inline-error"; }
    try { EDMS.app.commit(fn); return true; } catch (e) {
      if (msgEl) msgEl.appendChild(g.document.createTextNode(friendly(e)));
      else ui.toast(friendly(e), "error");
      return false;
    }
  }
  function note() { return h("span", { class: "inline-error", role: "alert" }); }
  function section(title, id, children) {
    return h("section", { class: "sec", id: id }, h("h2", null, title), children);
  }
  function textInput(value, label, onChange, attrs) {
    return h("input", Object.assign({ type: "text", class: "input", value: value == null ? "" : value, "aria-label": label,
      onchange: function (e) { onChange(e.target.value, e.target); } }, attrs || {}));
  }

  function projectSection(db) {
    var msg = note();
    return section("Project", "set-project", h("div", { class: "toolbar-row" },
      h("label", { class: "tb-label" }, "Project name"),
      textInput(db.settings.projectName, "Project name", function (v) {
        change(function (d) { d.settings.projectName = String(v).trim(); }, msg);
      }, { style: { width: "28em" } }), msg));
  }

  function reviewersSection(db) {
    var rows = ["A", "B"].map(function (k) {
      var r = db.settings.reviewers[k], msg = note();
      var box = h("input", { type: "checkbox", checked: r.enabled, "aria-label": "Reviewer " + k + " enabled", onchange: function (e) {
        var on = e.target.checked;
        if (!change(function (d) { EDMS.model.setReviewerEnabled(d, k, on); }, msg)) e.target.checked = !on;
      } });
      return h("tr", { "data-reviewer": k }, h("td", null, h("strong", null, k)),
        h("td", null, textInput(r.name, "Reviewer " + k + " name", function (v, el) {
          if (!change(function (d) { EDMS.model.renameReviewer(d, k, v); }, msg)) el.value = db.settings.reviewers[k].name;
        })),
        h("td", null, h("label", null, box, " Reviews documents")), h("td", null, msg));
    });
    return section("Reviewers", "set-reviewers", [
      h("p", { class: "sub" }, "A and B review in parallel. Switching one off recomputes every status at once; at least one stays on. The name is also the reviewer's party name."),
      h("table", { class: "reg form-table" }, h("tbody", null, rows))]);
  }

  function partiesSection(db) {
    var msg = note();
    var kinds = EDMS.model.PARTY_KINDS;
    var reviewerOf = {};
    ["A", "B"].forEach(function (k) { reviewerOf[db.settings.reviewers[k].partyId] = k; });
    var rows = db.settings.parties.map(function (p) {
      return h("tr", { "data-party": p.id },
        h("td", null, textInput(p.name, "Party name " + p.name, function (v, el) {
          if (!change(function (d) { EDMS.model.updateParty(d, p.id, { name: v }); }, msg)) el.value = p.name;
        })),
        h("td", null, h("select", { class: "select", "aria-label": "Kind of " + p.name, onchange: function (e) {
          var v = e.target.value;
          if (!change(function (d) { EDMS.model.updateParty(d, p.id, { kind: v }); }, msg)) e.target.value = p.kind;
        } }, kinds.map(function (k) { return h("option", { value: k, selected: k === p.kind }, k); }))),
        h("td", { class: "sub" }, reviewerOf[p.id] ? "Reviewer " + reviewerOf[p.id] : ""),
        h("td", null, h("button", { type: "button", class: "btn btn-small btn-danger", "aria-label": "Delete party " + p.name, onclick: function () {
          change(function (d) { EDMS.model.remove(d, "parties", p.id); }, msg);
        } }, "Delete")));
    });
    var name = h("input", { type: "text", class: "input", placeholder: "New party name", "aria-label": "New party name" });
    var kind = h("select", { class: "select", "aria-label": "New party kind" }, kinds.map(function (k) { return h("option", { value: k, selected: k === "originator" }, k); }));
    return section("Parties", "set-parties", [
      h("p", { class: "sub" }, "Originators (vendors, the detail designer), the reviewers' parties and the document controller. A party in use cannot be deleted."),
      h("table", { class: "reg form-table" }, h("thead", null, h("tr", null, h("th", null, "Name"), h("th", null, "Kind"), h("th", null, ""), h("th", null, ""))),
        h("tbody", null, rows)),
      h("div", { class: "toolbar-row add-row" }, name, kind, h("button", { type: "button", class: "btn", onclick: function () {
        if (!name.value.trim()) { ui.clear(msg).appendChild(g.document.createTextNode("Type a name first.")); return; }
        change(function (d) { EDMS.model.add(d, "parties", { name: name.value.trim(), kind: kind.value }); }, msg);
      } }, "Add party"), msg)]);
  }

  function simpleList(db, key) {
    var msg = note();
    var chips = db.settings.lists[key].map(function (code) {
      var n = EDMS.model.listUsage(db, key, code);
      return h("span", { class: "chip", "data-code": code }, code, h("span", { class: "sub" }, " " + n),
        h("button", { type: "button", "aria-label": "Remove " + code + " from " + LIST_TITLES[key], onclick: function () {
          change(function (d) { EDMS.model.removeListValue(d, key, code); }, msg);
        } }, "×"));
    });
    var add = h("input", { type: "text", class: "input", placeholder: "New code", "aria-label": "New code for " + LIST_TITLES[key], style: { width: "8em" } });
    return h("div", { class: "list-block", "data-list": key }, h("h3", { class: "form-sub" }, LIST_TITLES[key]),
      h("div", { class: "toolbar-row" }, chips, add, h("button", { type: "button", class: "btn btn-small", onclick: function () {
        change(function (d) { EDMS.model.addListValue(d, key, add.value); }, msg);
      } }, "Add"), msg));
  }

  function resultList(db) {
    var msg = note();
    var rows = db.settings.lists.reviewResult.map(function (r) {
      return h("tr", { "data-code": r.code }, h("td", null, h("strong", null, r.code)),
        h("td", null, textInput(r.label, "Label of " + r.code, function (v) {
          change(function (d) { EDMS.model.updateReviewResult(d, r.code, { label: v }); }, msg);
        })),
        h("td", null, h("label", null, h("input", { type: "checkbox", checked: r.approves, "aria-label": r.code + " counts as approval", onchange: function (e) {
          var on = e.target.checked;
          if (!change(function (d) { EDMS.model.updateReviewResult(d, r.code, { approves: on }); }, msg)) e.target.checked = !on;
        } }), " counts as approval")),
        h("td", { class: "sub" }, EDMS.model.listUsage(db, "reviewResult", r.code) + " sheets"),
        h("td", null, h("button", { type: "button", class: "btn btn-small btn-danger", "aria-label": "Remove result " + r.code, onclick: function () {
          change(function (d) { EDMS.model.removeListValue(d, "reviewResult", r.code); }, msg);
        } }, "Remove")));
    });
    var code = h("input", { type: "text", class: "input", placeholder: "Code", "aria-label": "New result code", style: { width: "6em" } });
    var label = h("input", { type: "text", class: "input", placeholder: "Label", "aria-label": "New result label" });
    var approves = h("input", { type: "checkbox", "aria-label": "New result counts as approval" });
    return h("div", { class: "list-block", "data-list": "reviewResult" }, h("h3", { class: "form-sub" }, "Review results"),
      h("table", { class: "reg form-table" }, h("tbody", null, rows)),
      h("div", { class: "toolbar-row add-row" }, code, label, h("label", null, approves, " counts as approval"),
        h("button", { type: "button", class: "btn btn-small", onclick: function () {
          change(function (d) { EDMS.model.addListValue(d, "reviewResult", { code: code.value, label: label.value, approves: approves.checked }); }, msg);
        } }, "Add"), msg));
  }

  function listsSection(db) {
    return section("Code lists", "set-lists", [
      h("p", { class: "sub" }, "The number after each code is how many records use it; a code in use cannot be removed. A document closes when every enabled reviewer's result counts as approval."),
      simpleList(db, "finalStatus"), simpleList(db, "issuePurpose"), resultList(db)]);
  }

  function fieldsSection(db) {
    var fields = db.settings.customFields, msg = note(), max = EDMS.model.MAX_CUSTOM_FIELDS;
    var used = {};
    db.documents.forEach(function (d) { Object.keys(d.custom || {}).forEach(function (k) { used[k] = (used[k] || 0) + 1; }); });
    var rows = fields.map(function (f) {
      return h("tr", { "data-field": f.id }, h("td", { class: "sub" }, f.id),
        h("td", null, textInput(f.label, "Label of " + f.id, function (v, el) {
          if (!change(function (d) { EDMS.model.updateCustomField(d, f.id, { label: v }); }, msg)) el.value = f.label;
        })),
        h("td", null, h("select", { class: "select", "aria-label": "Type of " + f.label, onchange: function (e) {
          var v = e.target.value;
          change(function (d) { EDMS.model.updateCustomField(d, f.id, { type: v }); }, msg);
        } }, EDMS.model.FIELD_TYPES.map(function (t) { return h("option", { value: t, selected: t === (f.type || "text") }, t); }))),
        h("td", null, (f.type === "list") ? textInput((f.options || []).join(", "), "Options of " + f.label, function (v) {
          change(function (d) { EDMS.model.updateCustomField(d, f.id, { options: parseOptions(v) }); }, msg);
        }, { placeholder: "option 1, option 2" }) : ""),
        h("td", { class: "sub" }, (used[f.id] || 0) + " docs"),
        h("td", null, h("button", { type: "button", class: "btn btn-small btn-danger", "aria-label": "Remove field " + f.label, onclick: function () {
          var n = used[f.id] || 0;
          ui.confirm("Remove the field '" + f.label + "'?" + (n ? " Its values on " + n + " documents are deleted too." : ""), "Remove field").then(function (yes) {
            if (yes) change(function (d) { EDMS.model.removeCustomField(d, f.id); }, msg);
          });
        } }, "Remove")));
    });
    var label = h("input", { type: "text", class: "input", placeholder: "New field label", "aria-label": "New field label" });
    var type = h("select", { class: "select", "aria-label": "New field type" }, EDMS.model.FIELD_TYPES.map(function (t) { return h("option", { value: t }, t); }));
    return section("Custom fields", "set-fields", [
      h("p", { class: "sub", id: "cf-count", "data-count": fields.length }, fields.length + " / " + max + " fields. Lists take their options separated by commas."),
      fields.length ? h("table", { class: "reg form-table" }, h("thead", null, h("tr", null, ["Id", "Label", "Type", "Options", "Used", ""].map(function (c) { return h("th", null, c); }))),
        h("tbody", null, rows)) : null,
      h("div", { class: "toolbar-row add-row" }, label, type, h("button", { type: "button", class: "btn", disabled: fields.length >= max, onclick: function () {
        change(function (d) { EDMS.model.addCustomField(d, { label: label.value, type: type.value }); }, msg);
      } }, "Add field"), msg)]);
  }

  function numberingSection(db) {
    var rows = NUMBERING.map(function (n) {
      var msg = note(), preview = h("span", { class: "sub", "data-preview": n.key });
      function paint(pattern) {
        ui.clear(preview); ui.clear(msg);
        try { preview.appendChild(g.document.createTextNode("next: " + numberingPreview(db, n.key, pattern))); }
        catch (e) { msg.appendChild(g.document.createTextNode(friendly(e))); }
      }
      var input = h("input", { type: "text", class: "input", value: db.settings.numbering[n.key], "aria-label": n.label + " pattern",
        oninput: function (e) { paint(e.target.value); },
        onchange: function (e) {
          var p;
          try { p = checkPattern(e.target.value); } catch (x) { return; }   // the message is already shown
          change(function (d) { d.settings.numbering[n.key] = p; }, msg);
          paint(p);
        } });
      paint(db.settings.numbering[n.key]);
      return h("tr", null, h("td", null, n.label), h("td", null, input), h("td", null, preview, msg));
    });
    return section("Numbering", "set-numbering", [
      h("p", { class: "sub" }, "{0000} is the counter (its width is the number of zeros). The next number is one more than the highest number that fits the pattern."),
      h("table", { class: "reg form-table" }, h("tbody", null, rows))]);
  }

  function viewsSection(db) {
    var views = db.settings.views || [], msg = note();
    function rename(v) {
      ui.prompt({ title: "Rename view", label: "New name", value: v.name, okLabel: "Rename" }).then(function (name) {
        name = name == null ? "" : String(name).trim();
        if (!name || name === v.name) return;
        if (views.some(function (x) { return x.name === name; })) { ui.clear(msg).appendChild(g.document.createTextNode("A view named '" + name + "' exists.")); return; }
        change(function (d) { d.settings.views.forEach(function (x) { if (x.name === v.name) x.name = name; }); }, msg);
      });
    }
    return section("Saved views", "set-views", [
      views.length ? h("ul", { class: "plain-list" }, views.map(function (v) {
        return h("li", null, h("strong", null, v.name), h("span", { class: "sub" }, " " + (v.groupKeys || []).length + " grouping levels, " + (v.filters || []).length + " filters "),
          h("button", { type: "button", class: "btn btn-small", onclick: function () { rename(v); } }, "Rename"),
          h("button", { type: "button", class: "btn btn-small btn-danger", onclick: function () {
            change(function (d) { d.settings.views = d.settings.views.filter(function (x) { return x.name !== v.name; }); }, msg);
          } }, "Delete"));
      })) : h("p", { class: "sub" }, "No saved views. Save one from the Register tab."), msg]);
  }

  function dataSection(db) {
    var a = st().adapter;
    var info = h("p", { id: "backup-info" });
    if (a && a.kind === "download") info.appendChild(g.document.createTextNode("Download mode: no backups are made here. Keep the downloaded data.js copies."));
    else if (a && a.listBackups && a.dirHandle) {
      info.appendChild(g.document.createTextNode("Backups: folder " + (a.dirHandle.name || "") + "/data/backups …"));
      a.listBackups().then(function (names) {
        ui.clear(info).appendChild(g.document.createTextNode("Backups: " + names.length + " in " + (a.dirHandle.name || "the project folder") + "/data/backups" +
          (names.length ? " (newest " + names[names.length - 1] + "). The first save of each day makes one; the newest 30 are kept." : ".")));
      }, function (e) { ui.clear(info).appendChild(g.document.createTextNode("Backups: could not list them (" + ((e && e.message) || e) + ").")); });
    } else info.appendChild(g.document.createTextNode("Backups: data/backups next to data.js."));
    var msg = note();
    return section("Data and backups", "set-data", [info,
      h("div", { class: "toolbar-row" }, h("button", { type: "button", class: "btn", id: "btn-download-db", onclick: function () {
        ui.clear(msg);
        var d = new EDMS.storage.DownloadAdapter({ dataUrl: st().dataUrl, download: function (name, text) { ui.download(name, text, "text/javascript;charset=utf-8"); } });
        d.save(db).then(function () { ui.toast("Downloaded data.js (the whole database as it is now, saved or not).", "info"); },
          function (e) { msg.appendChild(g.document.createTextNode((e && e.message) || String(e))); });
      } }, "Download full database"), msg)]);
  }

  function render(container) {
    containerEl = container;
    var db = st().db;
    var old = container.querySelector(".view-scroll");
    var keep = old ? old.scrollTop : 0;
    ui.clear(container);
    container.appendChild(h("div", { class: "toolbar", role: "toolbar", "aria-label": "Settings" },
      h("strong", null, "Settings"), h("span", { class: "sub" }, "Changes are saved like any other edit.")));
    var scroll = h("div", { class: "view-scroll settings" },
      projectSection(db), reviewersSection(db), partiesSection(db), listsSection(db), fieldsSection(db),
      numberingSection(db), viewsSection(db), dataSection(db));
    container.appendChild(scroll);
    scroll.scrollTop = keep;
  }

  // After a change, re-render unless the user is in a text field of this view (their value is on
  // screen; the next change or tab switch catches up).
  function refresh(container) {
    var a = g.document.activeElement;
    if (a && container.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.type !== "checkbox") return;
    render(container);
  }

  ui.settings = { numberingPreview: numberingPreview, checkPattern: checkPattern, parseOptions: parseOptions, render: render, refresh: refresh };
  if (ui.registerTab) ui.registerTab({ id: "settings", label: "Settings", render: render, refresh: refresh, editOnly: true });
})(typeof window !== "undefined" ? window : globalThis);
