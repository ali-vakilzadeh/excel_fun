// Takes the README screenshots: starts the real server on a temporary folder (tests/helpers/server),
// runs one review cycle through the UI in headless Chrome as each role, and captures the screens.
// Usage (from the repo root): node portable-edms2/tools/screenshots.js
// Writes portable-edms2/docs/images/*.png and the clickable preview portable-edms2/preview.html
// (the same screens as static HTML, built by tools/build-preview.js). With --preview-only the
// PNGs are left alone. Needs bin/pocketbase.exe and Chrome (env EDMS_CHROME).
// Never touches portable-edms2/pb_data.
"use strict";
const LF = String.fromCharCode(10), CRLF = String.fromCharCode(13, 10);
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { startServer, hasExe } = require("../tests/helpers/server");
const { openPage, hasChrome } = require("../tests/helpers/chrome");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "docs", "images");
const PDF = path.join(ROOT, "tests", "fixtures", "files", "real.pdf");
const MDR = path.join(ROOT, "tests", "fixtures", "mdr-messy.csv");
const PREVIEW_ONLY = process.argv.includes("--preview-only");
const { buildPreview } = require("./build-preview");

// A small demo MDL: vendor 1 (V1), vendor 2 (V2) and the review agent's own design documents (A).
const MDL_ROWS = [
  ["Doc No", "Title", "Originator", "Class", "Final Status", "Man-hours"],
  ["NTX-V1-ME-GA-0001", "Pump skid general arrangement", "V1", "VD", "AFC", "24"],
  ["NTX-V1-ME-DS-0002", "Booster pump datasheet", "V1", "VD", "AFC", "8"],
  ["NTX-V1-ME-CA-0003", "Skid lifting calculation", "V1", "VD", "AFD", "12"],
  ["NTX-V1-EL-SD-0004", "Motor single line diagram", "V1", "VD", "AFC", "10"],
  ["NTX-V1-QA-IT-0005", "Inspection and test plan", "V1", "VD", "IFI", "6"],
  ["NTX-V2-IN-NA-0001", "Control narrative", "V2", "VD", "AFC", "20"],
  ["NTX-V2-IN-CS-0002", "Cable schedule", "V2", "VD", "AFD", "16"],
  ["NTX-V2-IN-LD-0003", "Loop diagrams", "V2", "VD", "AFC", "40"],
  ["NTX-A-PI-PP-0001", "Plot plan", "A", "DD", "AFC", "24"],
  ["NTX-A-PI-LA-0002", "Piping layout - pump area", "A", "DD", "AFP", "32"],
  ["NTX-A-PR-LL-0003", "Line list", "A", "DD", "IFI", "10"],
  ["NTX-A-CV-FN-0004", "Pump foundation drawing", "A", "DD", "AFC", "18"]
];
const SENT = ["NTX-V1-ME-GA-0001", "NTX-V1-ME-DS-0002", "NTX-V1-ME-CA-0003"];

const idle = "document.body.getAttribute('data-edms-ready') === '1' && EDMS.app.state.status.kind !== 'saving' && !document.querySelector('.login-screen')";
const noModal = "!document.querySelector('.overlay .modal')";
const selected = (id) => "document.getElementById('tab-" + id + "') && document.getElementById('tab-" + id + "').getAttribute('aria-selected') === 'true'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function firstLogin(p, username, newPin) {
  await p.waitFor(`document.querySelector('#login-user option[value="${username}"]')`);
  await p.choose("#login-user", username);
  await p.type("#login-pin", "0000");
  await p.click(".login-form button[type=submit]");
  await p.waitFor("document.getElementById('pin-old')");
  await p.type("#pin-old", "0000");
  await p.type("#pin-new", newPin);
  await p.type("#pin-again", newPin);
  await p.click(".login-form button[type=submit]");
  await p.waitFor(idle);
}
async function tab(p, id) {
  await p.click("#tab-" + id);
  await p.waitFor(selected(id), 5000);
}
async function tick(p, section, docNo) {
  await p.run(`t.el("[data-section=${section}] input[aria-label='Tick ${docNo}']").click(); await t.sleep();`);
}
// The page as static HTML for the preview: typed values, ticks and choices are copied into
// attributes first (outerHTML keeps attributes only); the builder strips anything live.
const screens = [];
const FREEZE = `(() => {
  document.querySelectorAll("input").forEach((i) => {
    if (i.type === "checkbox" || i.type === "radio") { if (i.checked) i.setAttribute("checked", ""); else i.removeAttribute("checked"); }
    else if (i.type !== "file" && i.type !== "password") i.setAttribute("value", i.value);
  });
  document.querySelectorAll("select").forEach((s) => Array.from(s.options).forEach((o) => { if (o.selected) o.setAttribute("selected", ""); else o.removeAttribute("selected"); }));
  document.querySelectorAll("textarea").forEach((t) => { t.textContent = t.value; });
  const st = window.EDMS && EDMS.app && EDMS.app.state;
  return { role: st && st.user ? st.user.role : null,
    bodyAttrs: Array.from(document.body.attributes).map((a) => [a.name, a.value]), body: document.body.innerHTML };
})()`;
async function grab(p, key, scrollTo) {
  await p.waitFor("!document.getElementById('view') || document.getElementById('view').textContent.indexOf('Loading...') < 0", 10000);
  await p.eval("document.querySelectorAll('.toast').forEach((x) => x.remove())");
  const r = await p.eval(FREEZE);
  screens.push(Object.assign({ key, anchor: scrollTo || null }, r));
}
// Every tab of a logged-in page, as "tab:<role>:<tab id>", in the state it ends in.
async function grabTabs(p) {
  await p.reload();
  await p.waitFor(idle);
  const ids = await p.eval("Array.from(document.querySelectorAll('#tabs .tab')).map((b) => b.id.slice(4))");
  const role = await p.eval("EDMS.app.state.user.role");
  for (const id of ids) {
    await tab(p, id);
    await sleep(200);
    await grab(p, "tab:" + role + ":" + id);
  }
}
// Captures the visible page once nothing is loading; toasts are removed first.
async function shot(p, name, scrollTo) {
  await p.waitFor("document.getElementById('view').textContent.indexOf('Loading...') < 0", 10000);
  await p.eval("document.querySelectorAll('.toast').forEach((x) => x.remove())");
  await grab(p, name.replace(/\.png$/, ""), scrollTo);
  if (PREVIEW_ONLY) return;
  if (scrollTo) await p.eval("document.querySelector(" + JSON.stringify(scrollTo) + ").scrollIntoView({ block: 'start' })");
  await sleep(400);
  await p.screenshot(path.join(OUT, name));
  console.log("wrote docs/images/" + name);
}
async function rows(s, coll) {
  const su = await s.superuserToken();
  const r = await s.api("GET", "/api/collections/" + coll + "/records?perPage=500", undefined, su);
  return r.body.items.map((x) => x.data);
}
async function until(what, get, check) {
  const end = Date.now() + 20000;
  for (;;) {
    const v = await get();
    if (check(v)) return v;
    if (Date.now() > end) throw new Error("server never showed " + what);
    await sleep(150);
  }
}

async function main() {
  if (!hasExe()) throw new Error("bin/pocketbase.exe is missing: run tools/get-pocketbase.ps1");
  if (!hasChrome()) throw new Error("Chrome not found (set EDMS_CHROME)");
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "edms2-shots-"));
  const mdl = path.join(tmp, "MDL.csv");
  fs.writeFileSync(mdl, MDL_ROWS.map((r) => r.join(",")).join(CRLF) + CRLF);

  const s = await startServer();
  const pages = [];
  const open = async (who, pin) => { const p = await openPage(s.url + "/"); pages.push(p); if (who) await firstLogin(p, who, pin); return p; };
  try {
    // ---- the login screen; the sys admin names the project ----------------------------------
    const admin = await open(null);
    await admin.waitFor(`document.querySelector('#login-user option[value="admin1"]')`);
    await shot(admin, "login.png");
    await firstLogin(admin, "admin1", "5813");
    await tab(admin, "admin");
    await admin.run("await t.set('#admin-project-name', 'North Terminal Expansion'); t.click('Save', t.el('[data-section=admin-project]')); await t.sleep(300);");
    await admin.run("await t.set('tr[data-party=p_V1] input[data-field=name]', 'Nordic Pumps'); await t.sleep(300);" +
      " await t.set('tr[data-party=p_A] input[data-field=name]', 'Delta Engineering'); await t.sleep(300);" +
      " await t.set('tr[data-party=p_B] input[data-field=name]', 'Harbour Authority'); await t.sleep(300);");
    await shot(admin, "admin-companies.png", "[data-section=admin-parties]");
    await until("the project name", async () => {
      const su = await s.superuserToken();
      const r = await s.api("GET", "/api/collections/edms_meta/records?filter=" + encodeURIComponent("key='settings'"), undefined, su);
      return r.body.items[0].data.projectName;
    }, (n) => n === "North Terminal Expansion");

    // ---- dcc1 imports the MDL -----------------------------------------------------------------
    const dcc = await open("dcc1", "4821");
    await tab(dcc, "import");
    await dcc.upload("input[type=file][aria-label='CSV file']", mdl);
    await dcc.waitFor("document.getElementById('imp-summary') && document.getElementById('imp-summary').getAttribute('data-creates') === '" + (MDL_ROWS.length - 1) + "'");
    await shot(dcc, "dcc-import.png");
    await dcc.click("#imp-go");
    await until("the documents", () => rows(s, "documents"), (d) => d.length === MDL_ROWS.length - 1);
    await dcc.waitFor(idle);

    // ---- the MDR migration wizard: step 5 after a dry run on the fixture (nothing imported) ------
    // A PNG only: the preview (preview.html) is not given this screen.
    if (!PREVIEW_ONLY) {
      await dcc.click("#imp-mode-mdr");
      await dcc.waitFor("document.getElementById('mdr-file')");
      await dcc.upload("#mdr-file", MDR);
      await dcc.waitFor("document.getElementById('mdr-originator')");
      await dcc.eval("(() => { const el = document.getElementById('mdr-originator'); el.value = el.options[1].value; el.dispatchEvent(new Event('change', { bubbles: true })); })()");
      await dcc.click("#mdr-dry");
      await dcc.waitFor("document.getElementById('mdr-counts')");
      await dcc.eval("document.querySelectorAll('.toast').forEach((x) => x.remove()); document.getElementById('mdr-step5').scrollIntoView({ block: 'start' })");
      await sleep(400);
      await dcc.screenshot(path.join(OUT, "dcc-mdr-import.png"));
      console.log("wrote docs/images/dcc-mdr-import.png");
    }

    // ---- vendor1 sends three documents with files -----------------------------------------------
    const v1 = await open("vendor1", "4831");
    await v1.waitFor(selected("dashboard"));
    await shot(v1, "vendor-dashboard.png");
    for (const d of SENT) await tick(v1, "ball", d);
    await v1.click("[data-action=compose]");
    await v1.waitFor("document.querySelector('form[data-kind=submit] table.compose-items')");
    for (const d of SENT) await v1.upload("form[data-kind=submit] input[aria-label='Files for " + d + "']", PDF);
    await v1.waitFor("document.querySelectorAll('form[data-kind=submit] .files-cell').length === " + SENT.length);
    await shot(v1, "vendor-submit.png");
    await v1.run("await t.click('Send', t.modal());");
    await until("the vendor's revisions", () => rows(s, "revisions"), (r) => r.length === SENT.length);
    await v1.waitFor(noModal + " && " + idle);

    // ---- dcc1 forwards them to the review agent and the client ----------------------------------
    await dcc.reload();
    await dcc.waitFor(idle + " && " + selected("dashboard"));
    await dcc.waitFor("document.querySelectorAll('[data-section=vendors] tr[data-tr]').length === 1");
    await shot(dcc, "dcc-dashboard.png");
    await dcc.click("[data-section=vendors] [data-action=forward]");
    await dcc.waitFor("document.querySelectorAll('.overlay .modal input[data-reviewer]:checked').length === 2");
    await shot(dcc, "dcc-forward.png");
    await dcc.run("await t.click('Forward', t.modal());");
    await dcc.waitFor(noModal + " && EDMS.app.state.status.kind !== 'saving'");
    await until("transmittals to the reviewers", () => rows(s, "transmittals"), (t) => t.filter((x) => x.direction === "out").length === 2);

    // ---- the client returns CM with a comment sheet, and AP ------------------------------------
    const client = await open("client", "4841");
    await client.waitFor(selected("dashboard"));
    await grab(client, "client-dashboard");
    for (const d of SENT.slice(0, 2)) await tick(client, "review", d);
    await client.click("[data-action=return]");
    await client.waitFor("document.querySelector('form[data-kind=return] table.compose-items')");
    await client.run(`const m = t.modal(); await t.choose('[aria-label="Result for ${SENT[0]}"]', 'CM', m);` +
      ` await t.choose('[aria-label="Result for ${SENT[1]}"]', 'AP', m);`);
    await client.upload("form[data-kind=return] input[aria-label='Comment sheet file for " + SENT[0] + "']", PDF);
    await client.waitFor("document.querySelector('form[data-kind=return]').textContent.indexOf('real.pdf') >= 0");
    await shot(client, "client-return.png");
    await client.run("await t.click('Send', t.modal());");
    await until("the client's sheets", () => rows(s, "commentSheets"), (c) => c.length === 2);
    await client.waitFor(noModal + " && " + idle);

    // ---- the review agent returns AP on one --------------------------------------------------
    const agent = await open("agent", "4851");
    await agent.waitFor(selected("dashboard"));
    await tick(agent, "review", SENT[0]);
    await agent.click("[data-action=return]");
    await agent.waitFor("document.querySelector('form[data-kind=return] table.compose-items')");
    await agent.run(`const m = t.modal(); await t.choose('[aria-label="Result for ${SENT[0]}"]', 'AP', m); await t.click('Send', m);`);
    await until("the agent's sheet", () => rows(s, "commentSheets"), (c) => c.length === 3);
    await agent.waitFor(noModal + " && " + idle);
    await shot(agent, "agent-dashboard.png");

    // ---- dcc1 forwards the comments --------------------------------------------------------------
    await dcc.reload();
    await dcc.waitFor(idle + " && " + selected("dashboard"));
    await dcc.waitFor("document.querySelectorAll('[data-section=clientCrs] tr[data-crs]').length === 2");
    await shot(dcc, "dcc-comments.png", "[data-section=clientCrs]");
    for (const sec of ["clientCrs", "agentCrs"]) {
      await dcc.run("document.querySelectorAll('[data-section=" + sec + "] tr[data-crs] td.sel input').forEach((x) => x.click()); await t.sleep();");
      await dcc.click("[data-section=" + sec + "] [data-action=forward-crs]");
      await dcc.waitFor("EDMS.app.state.status.kind !== 'saving' && !document.querySelector('[data-section=" + sec + "] tr[data-crs]')");
    }
    await until("the sheets forwarded", () => rows(s, "commentSheets"), (c) => c.every((x) => !!x.forwardedTrId));

    // ---- vendor1 sees the comments --------------------------------------------------------------
    await v1.reload();
    await v1.waitFor(idle + " && " + selected("dashboard"));
    await v1.waitFor("document.querySelectorAll('[data-section=crs] tr.is-new').length === 3");
    await shot(v1, "vendor-comments.png", "[data-section=crs]");

    // ---- the register and a document's history ----------------------------------------------------
    await dcc.reload();
    await dcc.waitFor(idle);
    await tab(dcc, "register");
    await shot(dcc, "register.png");
    await dcc.run("const tr = Array.from(document.querySelectorAll('tr.doc-row')).find((r) => r.textContent.indexOf('" + SENT[0] + "') >= 0);" +
      " tr.querySelector('td:last-child').click(); await t.sleep(200);");
    await dcc.waitFor("!document.getElementById('panel').hidden");
    await shot(dcc, "document-panel.png");
    await dcc.reload();
    await dcc.waitFor(idle + " && " + selected("dashboard"));
    await shot(dcc, "dcc-activity.png", "[data-section=activity]");

    // ---- the viewer: progress ------------------------------------------------------------------
    const viewer = await open("viewer", "4861");
    await viewer.waitFor(selected("dashboard"));
    await shot(viewer, "viewer-dashboard.png");
    await shot(viewer, "progress.png", "[data-section=progress]");

    // ---- the sys admin: users, snapshots, activity ---------------------------------------------
    await admin.reload();
    await admin.waitFor(idle);
    await tab(admin, "admin");
    await admin.waitFor("document.querySelector('#admin-snapshots-list tr[data-snapshot]')");
    await shot(admin, "admin-users.png", "[data-section=admin-users]");
    await shot(admin, "admin-snapshots.png", "[data-section=admin-snapshots]");

    // ---- every tab of every role, for the preview's tab buttons --------------------------------
    for (const p of [v1, agent, client, dcc, viewer, admin]) await grabTabs(p);
    const out = path.join(ROOT, "preview.html");
    if (process.env.EDMS_PREVIEW_DUMP) fs.writeFileSync(process.env.EDMS_PREVIEW_DUMP, JSON.stringify(screens));
    buildPreview(screens, out);
    console.log("wrote preview.html (" + screens.length + " screens)");

    const errs = pages.flatMap((p) => p.consoleErrors());
    if (errs.length) console.log("console errors:" + LF + errs.join(LF));
  } finally {
    for (const p of pages) await p.close();
    await s.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
