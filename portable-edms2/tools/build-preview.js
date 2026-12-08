// Builds portable-edms2/preview.html: a clickable, static preview of the app made from the screens
// that tools/screenshots.js captures (the real app's HTML with demo data, no scripts, no server).
// One self-contained file: the app's CSS inline, the screens as JSON, a small script that maps
// tabs, buttons and dialogs to the next screen. Nothing is saved and nothing is fetched.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const CSS = path.join(ROOT, "pb_public", "app", "css", "edms.css");
const REPO = "https://github.com/ali-vakilzadeh/excel_fun/tree/main/portable-edms2";
const INSTALL = "https://github.com/ali-vakilzadeh/excel_fun/tree/main/portable-edms2#2-host-pc-setup";

// The guided tour: one review cycle, in order. Keys are screens captured by screenshots.js.
const TOUR = [
  ["login", "Everyone opens the app in a browser, chooses their name and types a 4-digit PIN. Pick a name and press Log in."],
  ["admin-companies", "Sys admin: names the project and the companies. Each role lands on its own page."],
  ["admin-users", "Sys admin: users, roles, companies, PIN resets."],
  ["dcc-import", "Document controller: uploads the MDL (master document list) once, all or nothing, with man-hours."],
  ["vendor-dashboard", "Vendor: the documents in its court. A vendor sees only its own company's documents."],
  ["vendor-submit", "Vendor: composes a transmittal with revision, purpose and files. The server checks every file."],
  ["dcc-dashboard", "Document controller: the vendor's transmittal has arrived. Press Forward."],
  ["dcc-forward", "Document controller: forwards it to the review agent and the client, in parallel."],
  ["client-dashboard", "Client: the documents waiting for its review, with the days waiting."],
  ["client-return", "Client: returns a result per document (here CM with a comment sheet, and AP)."],
  ["agent-dashboard", "Review agent: its reviews, and its own design documents, which go to the client only."],
  ["dcc-comments", "Document controller: forwards the returned comment sheets to the originator."],
  ["vendor-comments", "Vendor: the forwarded comment sheets, new ones marked. Nothing of a review shows before this."],
  ["register", "The register: filter, sort, saved views, CSV export. Click a row to open a document."],
  ["document-panel", "A document: revisions, transmittals, comment sheets and files."],
  ["viewer-dashboard", "Viewer: latest status changes, the summary and progress."],
  ["progress", "Progress weighted by man-hours, from a percentage per stage, with a monthly line."],
  ["dcc-activity", "The activity log: who did what, filtered and exported to CSV."],
  ["admin-snapshots", "Sys admin: daily snapshots, and restore to an earlier day."]
];
const ROLES = [
  ["vendor", "Vendor", "vendor-dashboard"],
  ["agent", "Review agent", "agent-dashboard"],
  ["client", "Client", "client-dashboard"],
  ["dcc", "Document controller", "dcc-dashboard"],
  ["viewer", "Viewer", "viewer-dashboard"],
  ["sysadmin", "Sys admin", "admin-companies"]
];
// Buttons in a screen that lead to another screen.
const ACTIONS = { compose: "vendor-submit", forward: "dcc-forward", "return": "client-return",
  "forward-crs": "vendor-comments", "upload-mdl": "dcc-import" };
// A dialog's primary button goes on to the next screen of the cycle.
const AFTER = { "vendor-submit": "dcc-dashboard", "dcc-forward": "client-dashboard",
  "client-return": "agent-dashboard", "dcc-import": "vendor-dashboard" };

// Strips anything live from a captured body: scripts, inline handlers, links to the server.
function clean(html) {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/\son[a-z]+="[^"]*"/gi, "")
    .replace(/\s(href|src|action)="(?!#)[^"]*"/gi, ' data-preview-$1=""')
    .replace(/<div id="toasts"[^>]*>[\s\S]*?<\/div>/, '<div id="toasts" class="toasts" aria-live="polite"></div>');
}

function screenMap(captured) {
  const out = {};
  for (const s of captured) {
    out[s.key] = { role: s.role, anchor: s.anchor,
      attrs: s.bodyAttrs.filter(([n]) => n !== "data-edms-ready" && n !== "data-edms-error"),
      body: clean(s.body) };
  }
  // The Import tab goes away once the MDL is in: keep the import screen for it.
  if (out["dcc-import"] && !out["tab:dcc:import"]) out["tab:dcc:import"] = out["dcc-import"];
  return out;
}

const PREVIEW_CSS = `
#pv-bar { flex: 0 0 auto; position: relative; z-index: 60; background: #1d2830; color: #fff; font: 13px/1.35 var(--body);
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 8px 14px; border-bottom: 3px solid var(--signal); }
#pv-bar .pv-brand { font-family: var(--display); font-size: 15px; font-weight: 600; white-space: nowrap; }
#pv-bar .pv-tag { background: var(--signal); color: var(--ink); font-weight: 700; font-size: 11px; letter-spacing: .04em;
  text-transform: uppercase; padding: 2px 7px; border-radius: 3px; white-space: nowrap; }
#pv-bar .pv-roles { display: flex; flex-wrap: wrap; gap: 4px; }
#pv-bar button, #pv-bar a { font: inherit; color: #fff; background: transparent; border: 1px solid rgba(255,255,255,.35);
  border-radius: 3px; padding: 3px 9px; cursor: pointer; text-decoration: none; white-space: nowrap; }
#pv-bar button:hover, #pv-bar a:hover { background: rgba(255,255,255,.12); }
#pv-bar button[aria-pressed="true"] { background: #fff; color: var(--ink); border-color: #fff; }
#pv-bar .pv-tour { display: flex; align-items: center; gap: 8px; flex: 1 1 420px; min-width: 0; }
#pv-bar .pv-step { font-variant-numeric: tabular-nums; opacity: .8; white-space: nowrap; }
#pv-bar .pv-caption { flex: 1 1 auto; min-width: 0; }
#pv-bar .pv-links { display: flex; gap: 4px; margin-left: auto; }
body .overlay, body .login-screen { top: var(--pvh, 0px); }
body .toasts .pv-toast { background: var(--ink); color: #fff; padding: 8px 12px; border-radius: 4px; box-shadow: 0 2px 8px rgba(0,0,0,.25); }
@media (max-width: 900px) { body .panel { top: var(--pvh, 0px); } }
`;

// Runs in the preview page. SCREENS, TOUR, ROLES, ACTIONS, AFTER come from the JSON block.
function runtime() {
  var D = JSON.parse(document.getElementById("pv-data").textContent);
  var S = D.screens, bar = document.getElementById("pv-bar");
  var cur = null, back = null, tourAt = -1;
  var LANDING = {}; D.roles.forEach(function (r) { LANDING[r[0]] = r[2]; });

  function toast(msg) {
    var box = document.getElementById("toasts");
    if (!box) return;
    var t = document.createElement("div");
    t.className = "pv-toast"; t.textContent = msg; box.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 2600);
  }
  function sizeBar() { document.documentElement.style.setProperty("--pvh", bar.offsetHeight + "px"); }

  function show(key, opts) {
    var s = S[key];
    if (!s) { toast("This screen is not part of the preview."); return; }
    opts = opts || {};
    if (!opts.keepBack) back = cur;
    cur = key;
    Array.prototype.slice.call(document.body.childNodes).forEach(function (n) { if (n !== bar && n.id !== "pv-data") document.body.removeChild(n); });
    Array.prototype.slice.call(document.body.attributes).forEach(function (a) { document.body.removeAttribute(a.name); });
    s.attrs.forEach(function (a) { document.body.setAttribute(a[0], a[1]); });
    var tpl = document.createElement("template");
    tpl.innerHTML = s.body;
    document.body.appendChild(tpl.content);
    tourAt = -1;
    for (var i = 0; i < D.tour.length; i++) if (D.tour[i][0] === key) tourAt = i;
    renderBar(s);
    var view = document.getElementById("view");
    if (view) view.scrollTop = 0;
    if (s.anchor) { var a = document.querySelector(s.anchor); if (a) a.scrollIntoView({ block: "start" }); }
    if (!opts.noHash) history.replaceState(null, "", "#" + encodeURIComponent(key));
  }

  function renderBar(s) {
    bar.querySelectorAll("[data-role]").forEach(function (b) { b.setAttribute("aria-pressed", s.role === b.getAttribute("data-role") ? "true" : "false"); });
    var step = bar.querySelector(".pv-step"), cap = bar.querySelector(".pv-caption");
    if (tourAt >= 0) { step.textContent = "Step " + (tourAt + 1) + " of " + D.tour.length; cap.textContent = D.tour[tourAt][1]; }
    else { step.textContent = "Exploring"; cap.textContent = "Browsing the " + (roleName(s.role) || "app") + " screens. Press Next to go back to the tour."; }
    bar.querySelector("[data-pv=prev]").disabled = tourAt === 0;
    bar.querySelector("[data-pv=next]").disabled = tourAt === D.tour.length - 1;
    sizeBar();
  }
  function roleName(r) { for (var i = 0; i < D.roles.length; i++) if (D.roles[i][0] === r) return D.roles[i][1]; return ""; }
  function lastTourIndex() {
    if (tourAt >= 0) return tourAt;
    var best = -1;
    for (var i = 0; i < D.tour.length; i++) { var t = S[D.tour[i][0]]; if (t && S[cur] && t.role === S[cur].role) { best = i; break; } }
    return best;
  }

  bar.addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-role")) show(LANDING[b.getAttribute("data-role")]);
    else if (b.getAttribute("data-pv") === "prev") show(D.tour[Math.max(0, lastTourIndex() - 1)][0]);
    else if (b.getAttribute("data-pv") === "next") show(D.tour[Math.min(D.tour.length - 1, lastTourIndex() + 1)][0]);
  });

  function roleOfUser(name) {
    var m = /^(admin|dcc|vendor|agent|client|viewer)/.exec(name || "");
    return m ? (m[1] === "admin" ? "sysadmin" : m[1]) : null;
  }

  document.addEventListener("submit", function (e) { e.preventDefault(); });
  document.addEventListener("click", function (e) {
    if (bar.contains(e.target)) return;
    var s = S[cur] || {}, t = e.target;
    var a = t.closest("a");
    if (a) { e.preventDefault(); toast("Files and links open only in the real app."); return; }
    var btn = t.closest("button");
    if (!btn) {
      var row = t.closest("tr.doc-row");
      if (row && !t.closest("input, select, label")) show("document-panel");
      return;
    }
    e.preventDefault();
    var label = btn.textContent.trim();
    if (document.querySelector(".login-screen") && btn.type === "submit") {
      var sel = document.getElementById("login-user");
      var r = roleOfUser(sel && sel.value);
      if (!r) { toast("Choose a name first."); return; }
      show(LANDING[r]); return;
    }
    if (btn.id && btn.id.indexOf("tab-") === 0) {
      var id = btn.id.slice(4);
      if (id === "dashboard" && s.role !== "sysadmin" && LANDING[s.role]) show(LANDING[s.role]);
      else if (s.role === "sysadmin" && id === "admin") show("admin-companies");
      else show("tab:" + s.role + ":" + id);
      return;
    }
    if (btn.id === "btn-logout") { show("login"); return; }
    var act = btn.getAttribute("data-action");
    if (act && D.actions[act]) {
      if (act === "forward-crs") toast("Forwarded. This is what the vendor now sees.");
      show(D.actions[act]); return;
    }
    if (btn.classList.contains("panel-close")) { show(back && back !== cur ? back : "register", { keepBack: true }); return; }
    if (btn.closest(".overlay")) {
      if (label === "Cancel" || label === "Close") { show(back && S[back] ? back : LANDING[s.role], { keepBack: true }); return; }
      if (btn.classList.contains("btn-primary") && D.after[cur]) { toast("Preview: nothing is sent. This is the next step."); show(D.after[cur]); return; }
    }
    toast("Preview only: “" + (label || "this button") + "” works in the real app.");
  });

  window.addEventListener("resize", sizeBar);
  var start = decodeURIComponent((location.hash || "").slice(1));
  show(S[start] ? start : D.tour[0][0], { noHash: !S[start] });
}

function buildPreview(captured, outFile) {
  const screens = screenMap(captured);
  for (const [k] of TOUR) if (!screens[k]) throw new Error("preview: screen " + k + " was not captured");
  const data = JSON.stringify({ screens, tour: TOUR, roles: ROLES, actions: ACTIONS, after: AFTER })
    .replace(/</g, "\\u003c");
  const css = fs.readFileSync(CSS, "utf8");
  const roleButtons = ROLES.map(([r, label]) => `<button type="button" data-role="${r}" aria-pressed="false">${label}</button>`).join("");
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PortableEDMS 2 – clickable preview</title>
<meta name="description" content="A clickable preview of PortableEDMS 2, a small document control system for one project: static screens with demo data, nothing is saved.">
<style>
${css}
${PREVIEW_CSS}
</style>
</head>
<body>
<div id="pv-bar">
<span class="pv-brand">PortableEDMS 2</span>
<span class="pv-tag" title="Static screens with made-up demo data. Nothing is saved or sent.">Preview · demo data</span>
<span class="pv-roles" aria-label="Jump to a role">${roleButtons}</span>
<span class="pv-tour"><button type="button" data-pv="prev" aria-label="Previous step">‹ Prev</button><span class="pv-step"></span><button type="button" data-pv="next" aria-label="Next step">Next ›</button><span class="pv-caption"></span></span>
<span class="pv-links"><a href="${INSTALL}" target="_blank" rel="noopener">Install guide</a><a href="${REPO}" target="_blank" rel="noopener">Source</a></span>
</div>
<script type="application/json" id="pv-data">${data}</script>
<script>
(${runtime.toString()})();
</script>
</body>
</html>
`;
  fs.writeFileSync(outFile, html);
}

module.exports = { buildPreview };

// node tools/build-preview.js <screens.json> rebuilds from a saved capture (for development).
if (require.main === module && process.argv[2]) {
  buildPreview(JSON.parse(fs.readFileSync(process.argv[2], "utf8")), path.join(ROOT, "preview.html"));
}
