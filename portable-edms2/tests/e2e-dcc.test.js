// End-to-end, DCC parity: the real server (startServer) and the shipped pb_public driven in
// headless Chrome through the UI only. Results are read back through the superuser API, and
// every change is checked again after a page reload (so it came from the server).
"use strict";
const assert = require("node:assert");
const path = require("node:path");
const { startServer, hasExe } = require("./helpers/server");
const { openPage, chromeTest } = require("./helpers/chrome");

const MDL = path.join(__dirname, "fixtures", "mdl-small.csv");
const MAN_HOURS = { "E2E-001": "12", "E2E-002": "8", "E2E-003": "5.5", "E2E-004": "3", "E2E-005": "20",
  "E2E-006": "16", "E2E-007": "40", "E2E-008": "24", "E2E-009": "32", "E2E-010": "10" };

// Superuser reads of the stored data (edms data collections are {key, data}).
async function rows(s, coll) {
  const su = await s.superuserToken();
  const r = await s.api("GET", "/api/collections/" + coll + "/records?perPage=500", undefined, su);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items.map((x) => x.data);
}
async function settings(s) {
  const su = await s.superuserToken();
  const r = await s.api("GET", "/api/collections/edms_meta/records?filter=" + encodeURIComponent("key='settings'"), undefined, su);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items[0].data;
}
// Polls the server until check(value) is true: proves the browser's POST landed.
async function until(what, get, check, ms) {
  const end = Date.now() + (ms || 15000);
  let v;
  for (;;) {
    v = await get();
    if (check(v)) return v;
    if (Date.now() > end) throw new Error("server never showed " + what + ": " + JSON.stringify(v).slice(0, 400));
    await new Promise((r) => setTimeout(r, 150));
  }
}

const idle = "document.body.getAttribute('data-edms-ready') === '1' && EDMS.app.state.status.kind !== 'saving' && !document.querySelector('.login-screen')";
const tabs = "Array.from(document.querySelectorAll('#tabs .tab')).map((b) => b.id.replace('tab-', ''))";

// Logs in with the starting PIN and sets a new one on the forced PIN screen.
async function firstLogin(p, username, newPin) {
  await p.waitFor("document.querySelector('#login-user option[value=\"" + username + "\"]')");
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
  try {
    await p.waitFor("document.getElementById('tab-" + id + "').getAttribute('aria-selected') === 'true'", 5000);
  } catch (e) {
    e.message += " / " + JSON.stringify(await p.eval("(() => { const b = document.getElementById('tab-" + id + "'); const r = b && b.getBoundingClientRect();" +
      " const at = r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);" +
      " return { tab: !!b, at: at && (at.id || at.className), modal: (document.querySelector('.overlay .modal') || {}).textContent, view: document.getElementById('view').textContent.slice(0, 200) }; })()")) +
      " " + JSON.stringify(p.consoleErrors());
    throw e;
  }
}

async function openDoc(p, docNo) {
  await tab(p, "register");
  await p.run("const tr = Array.from(document.querySelectorAll('tr.doc-row')).find((r) => r.textContent.indexOf(" + JSON.stringify(docNo) + ") >= 0);" +
    " if (!tr) throw new Error('no row ' + " + JSON.stringify(docNo) + "); tr.querySelector('td:last-child').click(); await t.sleep(150);");
  await p.waitFor("!document.getElementById('panel').hidden && document.getElementById('panel').textContent.indexOf(" + JSON.stringify(docNo) + ") >= 0");
}

async function saveModal(p) {
  await p.run("await t.click('Save transmittal', t.modal());");
  await p.waitFor("!document.querySelector('.overlay .modal') && EDMS.app.state.status.kind !== 'saving'");
}

chromeTest("e2e: DCC parity on the server, through the UI", { timeout: 240000, skip: hasExe() ? false : "bin/pocketbase.exe is missing" }, async () => {
  const s = await startServer();
  const pages = [];
  try {
    // ---- dcc1: first login, forced PIN change ----------------------------------------------
    const p = await openPage(s.url + "/");
    pages.push(p);
    await firstLogin(p, "dcc1", "4821");
    const dccTabs = await p.eval(tabs);
    for (const t of ["dashboard", "register", "import"]) assert.ok(dccTabs.includes(t), "dcc sees " + t + ": " + dccTabs);
    assert.match(await p.eval("document.getElementById('who').textContent"), /Document controller/);
    await s.login("dcc1", "4821");   // the new PIN is the one the server keeps

    // ---- import the MDL through the file input ----------------------------------------------
    await tab(p, "import");
    await p.upload("input[type=file][aria-label='CSV file']", MDL);
    await p.waitFor("document.getElementById('imp-summary') && document.getElementById('imp-summary').getAttribute('data-creates') === '10'");
    assert.equal(await p.eval("document.getElementById('imp-summary').getAttribute('data-errors')"), "0");
    await p.click("#imp-go");
    const docs = await until("10 documents", () => rows(s, "documents"), (d) => d.length === 10);
    assert.deepStrictEqual(Object.fromEntries(docs.map((d) => [d.docNo, String(d.manHours)])), MAN_HOURS);
    await p.waitFor(idle);
    // The plain import is done; the MDR migration is still offered while the project has no history.
    await p.waitFor("document.getElementById('imp-result') && document.getElementById('imp-result').getAttribute('data-creates') === '10'");
    assert.ok(await p.eval("!!document.getElementById('tab-import') && !!document.getElementById('imp-mode-mdr')"),
      "Import tab stays with the MDR mode after the plain import");

    // ---- the register: 10 documents, with a Man-hours column ---------------------------------
    await tab(p, "register");
    assert.equal(await p.eval("document.querySelectorAll('tr.doc-row').length"), 10);
    await p.run("await t.click('Columns'); const m = t.modal();" +
      " m.querySelector('input[value=\"manHours\"]').click(); await t.click('Apply', m);");
    const shown = await p.eval("(() => { const heads = Array.from(document.querySelectorAll('table.reg thead th')).map((th) => th.textContent.trim());" +
      " const i = heads.indexOf('Man-hours'), d = heads.indexOf('Doc No'); if (i < 0) return heads;" +
      " const o = {}; document.querySelectorAll('tr.doc-row').forEach((tr) => { o[tr.children[d].textContent.trim()] = tr.children[i].textContent.trim(); }); return o; })()");
    assert.deepStrictEqual(shown, MAN_HOURS);

    // ---- v1 transmittal forms: a submission from V1, sent to A and B, comments from A --------
    await tab(p, "transmittals");
    await p.click("[data-form=fromOriginator]");
    await p.run("const m = t.modal(); await t.choose('[aria-label=\"Originator\"]', 'Vendor 1', m); await t.choose('[aria-label=\"Purpose\"]', 'IFR', m);" +
      " await t.set('[aria-label=\"Add document by Doc No\"]', 'E2E-001', m); await t.click('Add', m);");
    assert.equal(await p.eval("window.__t.modal().querySelectorAll('table.items tbody tr').length"), 1);
    await saveModal(p);
    await until("the submission", () => rows(s, "revisions"), (r) => r.length === 1);

    await p.click("[data-form=toReviewers]");
    await p.run("const m = t.modal(); await t.click('Add all with controller', m);");
    assert.equal(await p.eval("window.__t.modal().querySelectorAll('table.items tbody tr').length"), 1);
    await saveModal(p);
    const trs = await until("the two transmittals to A and B", () => rows(s, "transmittals"), (t) => t.length === 3);
    await p.waitFor("!document.getElementById('tab-import')");   // the project has history: no import mode is left
    assert.deepStrictEqual(trs.filter((t) => t.direction === "out").map((t) => t.toId).sort(), ["p_A", "p_B"]);

    await p.click("[data-form=fromReviewer]");
    await p.run("const m = t.modal(); await t.click('Add all pending with this reviewer', m);" +
      " await t.choose('[aria-label=\"Result for E2E-001\"]', 'CM', m);");
    await saveModal(p);
    await until("a comment sheet", () => rows(s, "commentSheets"), (c) => c.length === 1);

    // ---- the side panel: edit a title ---------------------------------------------------------
    await openDoc(p, "E2E-002");
    await p.type("#panel [aria-label='Title']", "Foundation plan, revised");
    await until("the new title", () => rows(s, "documents"), (d) => d.some((x) => x.docNo === "E2E-002" && x.title === "Foundation plan, revised"));
    await p.waitFor(idle);
    await p.run("t.el('#panel .panel-close').click(); await t.sleep();");

    // ---- Settings: add a custom field ---------------------------------------------------------
    await tab(p, "settings");
    await p.type("[aria-label='New field label']", "Package");
    await p.run("await t.click('Add field');");
    await until("the custom field", () => settings(s), (st) => st.customFields.some((f) => f.label === "Package"));
    await p.waitFor(idle);

    // ---- Sheets: delete the comment sheet -----------------------------------------------------
    await tab(p, "sheets");
    await p.click("tr.crs-row");
    await p.run("await t.click('Delete', t.modal()); await t.click('Delete', t.modal());");
    await until("no comment sheet", () => rows(s, "commentSheets"), (c) => c.length === 0);
    await p.waitFor(idle + " && !document.querySelector('.overlay .modal')");

    // ---- reload: everything above comes back from the server ---------------------------------
    await p.reload();
    await p.waitFor(idle);
    const after = await p.run(`
      const db = EDMS.app.state.db;
      return {
        user: EDMS.app.state.user.username, tabs: ${tabs},
        docs: db.documents.length,
        title: EDMS.model.findDocByNo(db, "E2E-002").title,
        fields: db.settings.customFields.map((f) => f.label),
        transmittals: db.transmittals.length, revisions: db.revisions.length, sheets: db.commentSheets.length
      };`);
    assert.deepStrictEqual(after, { user: "dcc1", tabs: after.tabs, docs: 10, title: "Foundation plan, revised",
      fields: ["Package"], transmittals: 4, revisions: 1, sheets: 0 });
    assert.ok(!after.tabs.includes("import"), "Import is not offered again: " + after.tabs);
    await openDoc(p, "E2E-002");
    assert.equal(await p.eval("document.querySelector(\"#panel [aria-label='Title']\").value"), "Foundation plan, revised");
    assert.ok(await p.eval("!!document.querySelector(\"#panel [aria-label='Package']\")"), "the custom field is in the panel");
    await tab(p, "sheets");
    assert.equal(await p.eval("document.getElementById('crs-count').textContent.trim()"), "Comment sheets (0)");
    assert.deepStrictEqual(p.consoleErrors(), []);

    // ---- viewer: read-only ------------------------------------------------------------------
    const v = await openPage(s.url + "/");
    pages.push(v);
    await firstLogin(v, "viewer", "4822");
    const viewerTabs = await v.eval(tabs);
    assert.ok(!viewerTabs.includes("import") && !viewerTabs.includes("settings"), "viewer tabs: " + viewerTabs);
    assert.ok(viewerTabs.includes("register"));
    assert.equal(await v.eval("EDMS.app.state.mode"), "read");
    // The viewer lands on its dashboard: status changes, summary, progress and the monthly line.
    assert.equal(await v.eval("document.getElementById('tab-dashboard').getAttribute('aria-selected')"), "true");
    await v.waitFor("document.querySelectorAll('[data-section=statusChanges] tbody tr').length > 0", 10000);
    assert.deepStrictEqual(await v.eval("Array.from(document.querySelectorAll('#view [data-section]')).map((x) => x.getAttribute('data-section'))"),
      ["statusChanges", "summary", "progress", "monthly"]);
    assert.ok(await v.eval("!!document.querySelector('[data-section=progress] .pv-hero')"), "the progress tile");
    assert.ok(await v.eval("!!document.querySelector('[data-section=monthly] svg.pv-line')"), "the monthly line");
    assert.ok(await v.eval("!document.querySelector('#view .message')"), "no reviewer message for the viewer");
    // The DCC's dashboard keeps its own sections and adds summary and progress below them.
    await tab(p, "dashboard");
    const dccSecs = await p.eval("Array.from(document.querySelectorAll('#view [data-section]')).map((x) => x.getAttribute('data-section'))");
    assert.deepStrictEqual(dccSecs.slice(-3), ["summary", "progress", "activity"], "dcc sections: " + dccSecs);
    assert.ok(!dccSecs.includes("statusChanges") && !dccSecs.includes("monthly"));
    // The DCC reads the activity log on the dashboard, newest first.
    await p.waitFor("document.querySelectorAll('[data-section=activity] tbody tr').length > 0", 10000);
    assert.ok(await p.eval("!!document.querySelector('[data-section=activity] [data-action=activity-export]')"), "the export button");
    await openDoc(v, "E2E-002");
    assert.equal(await v.eval("document.querySelectorAll('#panel input, #panel select, #panel textarea').length"), 0);
    assert.match(await v.eval("document.getElementById('panel').textContent"), /Foundation plan, revised/);
    await tab(v, "transmittals");
    assert.equal(await v.eval("document.querySelectorAll('[data-form]').length"), 0, "no transmittal forms for the viewer");
    assert.deepStrictEqual(v.consoleErrors(), []);

    // ---- sys admin: lands on Admin; users, progress map ---------------------------------------
    const a = await openPage(s.url + "/");
    pages.push(a);
    await firstLogin(a, "admin1", "5931");
    assert.equal(await a.eval("document.getElementById('tab-admin').getAttribute('aria-selected')"), "true", "the sys admin lands on Admin");
    const adminTabs = await a.eval(tabs);
    assert.ok(!adminTabs.includes("settings") && !adminTabs.includes("import"), "admin tabs: " + adminTabs);
    await a.waitFor("document.querySelectorAll('#admin-users-list tbody tr').length === 12", 10000);
    // The progress map refuses 101 with a message and saves nothing.
    await a.run("await t.set('[data-code=IFR]', '101'); await t.click('Save', t.el('[data-section=admin-progress]'));");
    assert.match(await a.eval("document.querySelector('[data-section=admin-progress]').textContent"), /0 to 100/);
    assert.equal((await settings(s)).progress.IFR, 30);
    await a.run("await t.set('[data-code=IFR]', '35'); await t.click('Save', t.el('[data-section=admin-progress]'));");
    await until("IFR at 35%", async () => (await settings(s)).progress.IFR, (x) => x === 35);
    await a.reload();
    await a.waitFor(idle);
    await a.waitFor("document.querySelector('[data-code=IFR]')");
    assert.equal(await a.eval("document.querySelector('[data-code=IFR]').value"), "35");
    assert.equal(await a.eval("EDMS.progress.percent(EDMS.app.state.db, 'IFR')"), 35);
    // Rename vendor5 through the dialog; the list shows the new name.
    await a.waitFor("document.querySelector('tr[data-user=vendor5]')", 10000);
    await a.run("await t.click('Rename', t.el('tr[data-user=vendor5]')); const m = t.modal();" +
      " await t.set(" + JSON.stringify('input[aria-label="User name"]') + ", 'acme5', m); await t.click('Save', m);");
    await a.waitFor("document.querySelector('tr[data-user=acme5]') && !document.querySelector('.overlay .modal')", 10000);
    await s.login("acme5", "0000");
    // Companies (spec section 7, setup): the sys admin names a vendor company and its code, and the reviewers.
    await a.waitFor("document.querySelector('[data-section=admin-parties] tr[data-party=p_V5]')", 10000);
    // Back to back, like someone tabbing quickly through the boxes: a change made while the last one
    // is still saving waits for it instead of being refused.
    await a.run("await t.set('tr[data-party=p_V5] input[data-field=code]', 'ACME');" +
      " await t.set('tr[data-party=p_V5] input[data-field=name]', 'Acme Pumps');" +
      " await t.set('tr[data-party=p_A] input[data-field=name]', 'Delta Engineering');");
    await until("the companies renamed", () => settings(s), (x) => x.parties.some((p) => p.id === "p_V5" && p.name === "Acme Pumps" && p.code === "ACME") &&
      x.reviewers.A.name === "Delta Engineering");
    assert.equal(await a.eval("document.querySelectorAll('[data-section=admin-parties] tr[data-party=p_CTRL]').length"), 0, "the controller party is not listed");
    // Restore the start snapshot (empty project, IFR 30): the warning, then the data goes back; users stay.
    await a.waitFor("document.querySelectorAll('#admin-snapshots-list tbody tr').length === 1", 10000);
    await a.run("await t.click('Restore', t.el('#admin-snapshots-list'));");
    assert.match(await a.eval("window.__t.modal().textContent"), /Everything entered after .* will be lost[.] Users, PINs and the activity log are kept[.]/);
    await a.run("await t.click('Restore', t.modal());");
    await until("documents gone after the restore", async () => a.eval("EDMS.app.state.db.documents.length"), (x) => x === 0);
    await a.waitFor("document.querySelector('[data-code=IFR]') && document.querySelector('[data-code=IFR]').value === '30'", 10000);
    await a.waitFor("document.querySelectorAll('#admin-snapshots-list tbody tr').length === 2", 10000);
    // The activity log, filtered to restores: the one just made.
    await a.waitFor("document.querySelectorAll('[data-section=activity] tbody tr').length > 0", 10000);
    await a.run("await t.set('[data-section=activity] select', 'restore'); await t.click('Show', t.el('[data-section=activity]'));");
    await a.waitFor("document.querySelectorAll('[data-section=activity] tbody tr').length === 1", 10000);
    assert.match(await a.eval("document.querySelector('[data-section=activity] tbody tr').textContent"), /admin1.*restore/);
    await s.login("acme5", "0000");
    assert.deepStrictEqual(a.consoleErrors(), []);
  } finally {
    for (const pg of pages) await pg.close();
    await s.stop();
  }
});
