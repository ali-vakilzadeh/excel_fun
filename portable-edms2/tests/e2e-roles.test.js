// End-to-end, the new roles: a vendor submits through the dashboard, the DCC forwards to the two
// reviewers, the client and the review agent return comments from their dashboards, the DCC
// forwards the comments, and the vendor sees and opens them. All through the UI of the shipped
// pb_public on the real server; results are read back through the superuser API.
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { startServer, hasExe } = require("./helpers/server");
const { openPage, chromeTest } = require("./helpers/chrome");

const MDL = path.join(__dirname, "fixtures", "mdl-small.csv");
const PDF = path.join(__dirname, "fixtures", "files", "real.pdf");

async function rows(s, coll) {
  const su = await s.superuserToken();
  const r = await s.api("GET", "/api/collections/" + coll + "/records?perPage=500", undefined, su);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items.map((x) => x.data);
}
async function setUser(s, username, patch) {
  const su = await s.superuserToken();
  const list = await s.api("GET", "/api/collections/users/records?filter=" + encodeURIComponent("username='" + username + "'"), undefined, su);
  assert.equal(list.body.items.length, 1);
  const r = await s.api("PATCH", "/api/collections/users/records/" + list.body.items[0].id, patch, su);
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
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
const noModal = "!document.querySelector('.overlay .modal')";
const selected = (id) => "document.getElementById('tab-" + id + "') && document.getElementById('tab-" + id + "').getAttribute('aria-selected') === 'true'";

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
  try { await p.waitFor(idle); } catch (e) {
    e.message += " / " + JSON.stringify(await p.eval("({ ready: document.body.getAttribute('data-edms-ready'), err: document.body.getAttribute('data-edms-error'), view: (document.getElementById('view') || {}).textContent, login: (document.querySelector('.login-screen') || {}).textContent, status: EDMS.app && EDMS.app.state && EDMS.app.state.status })")) + " " + JSON.stringify(p.consoleErrors());
    throw e;
  }
}
async function tab(p, id) {
  await p.click("#tab-" + id);
  await p.waitFor(selected(id), 5000);
}
// Ticks a document in one dashboard section.
async function tick(p, section, docNo) {
  await p.run("t.el(\"[data-section=" + section + "] input[aria-label='Tick " + docNo + "']\").click(); await t.sleep();");
}
const viewText = "document.getElementById('view').textContent";

chromeTest("e2e: vendor, reviewers and DCC through the UI", { timeout: 300000, skip: hasExe() ? false : "bin/pocketbase.exe is missing" }, async () => {
  const s = await startServer();
  const pages = [];
  const open = async (who, pin) => { const p = await openPage(s.url + "/"); pages.push(p); await firstLogin(p, who, pin); return p; };
  try {
    // ---- dcc1 imports the MDL ------------------------------------------------------------------
    const dcc = await open("dcc1", "4821");
    await tab(dcc, "import");
    await dcc.upload("input[type=file][aria-label='CSV file']", MDL);
    await dcc.waitFor("document.getElementById('imp-summary') && document.getElementById('imp-summary').getAttribute('data-creates') === '10'");
    await dcc.click("#imp-go");
    await until("10 documents", () => rows(s, "documents"), (d) => d.length === 10);
    await dcc.waitFor(idle);

    // ---- vendor1 lands on the dashboard, ticks E2E-001 and sends it with a real PDF ------------
    const v1 = await open("vendor1", "4831");
    await v1.waitFor(selected("dashboard"));
    // About: the code name and version, then Close.
    await v1.click("#btn-about");
    await v1.waitFor("document.querySelector('.overlay .modal')");
    const about = await v1.eval("document.querySelector('.overlay .modal').textContent");
    assert.match(about, /Zoha/);
    assert.match(about, /version 1\.1/i);
    await v1.run("await t.click('Close', t.modal());");
    await v1.waitFor(noModal);
    await tick(v1, "ball", "E2E-001");
    await v1.click("[data-action=compose]");
    await v1.waitFor("document.querySelector('form[data-kind=submit] table.compose-items')");
    await v1.upload("form[data-kind=submit] input[aria-label='Files for E2E-001']", PDF);
    await v1.waitFor("document.querySelector('form[data-kind=submit] .files-cell').textContent.indexOf('real.pdf') >= 0");
    await v1.run("await t.click('Send', t.modal());");
    const revs = await until("the vendor's revision", () => rows(s, "revisions"), (r) => r.length === 1);
    assert.ok(revs[0].trInId, "the revision came in on a transmittal");
    await v1.waitFor(noModal + " && " + idle);

    // ---- dcc1 forwards it from its dashboard to the review agent and the client ----------------
    await dcc.reload();
    await dcc.waitFor(idle);
    await dcc.waitFor(selected("dashboard"));
    await dcc.waitFor("document.querySelectorAll('[data-section=vendors] tr[data-tr]').length === 1");
    assert.match(await dcc.eval("document.querySelector('[data-section=vendors] tr[data-tr]').textContent"), /E2E-001/);
    await dcc.click("[data-section=vendors] [data-action=forward]");
    await dcc.waitFor("document.querySelectorAll('.overlay .modal input[data-reviewer]:checked').length === 2");
    await dcc.run("await t.click('Forward', t.modal());");
    await dcc.waitFor(noModal + " && EDMS.app.state.status.kind !== 'saving'");
    await until("transmittals to A and B", () => rows(s, "transmittals"),
      (t) => t.filter((x) => x.direction === "out").map((x) => x.toId).sort().join() === "p_A,p_B");

    // ---- client returns CM: the file is asked for first ----------------------------------------
    const client = await open("client", "4841");
    await client.waitFor(selected("dashboard"));
    await tick(client, "review", "E2E-001");
    await client.click("[data-action=return]");
    await client.waitFor("document.querySelector('form[data-kind=return] table.compose-items')");
    await client.run("const m = t.modal(); await t.choose('[aria-label=\"Result for E2E-001\"]', 'CM', m); await t.click('Send', m);");
    assert.equal(await client.eval("document.querySelector('form[data-kind=return] .form-error').textContent"), "Add the comment sheet file for E2E-001");
    await client.upload("form[data-kind=return] input[aria-label='Comment sheet file for E2E-001']", PDF);
    await client.waitFor("document.querySelector('form[data-kind=return]').textContent.indexOf('real.pdf') >= 0");
    await client.run("await t.click('Send', t.modal());");
    await until("the client's comment sheet", () => rows(s, "commentSheets"), (c) => c.length === 1 && c[0].reviewer === "B" && c[0].result === "CM" && !!c[0].file);
    await client.waitFor(noModal + " && " + idle);

    // ---- the review agent: two groups; returns AP without a file -------------------------------
    const agent = await open("agent", "4851");
    await agent.waitFor(selected("dashboard"));
    assert.deepStrictEqual(await agent.eval("Array.from(document.querySelectorAll('h2.dash-group')).map((x) => x.textContent.trim())"),
      ["My reviews", "My own documents"]);
    await tick(agent, "review", "E2E-001");
    await agent.click("[data-action=return]");
    await agent.waitFor("document.querySelector('form[data-kind=return] table.compose-items')");
    await agent.run("const m = t.modal(); await t.choose('[aria-label=\"Result for E2E-001\"]', 'AP', m); await t.click('Send', m);");
    await until("the agent's comment sheet", () => rows(s, "commentSheets"), (c) => c.length === 2 && c.some((x) => x.reviewer === "A" && x.result === "AP" && !x.file));
    await agent.waitFor(noModal + " && " + idle);

    // ---- dcc1 forwards the comments from its dashboard: the client's, then the agent's -----------
    await dcc.reload();
    await dcc.waitFor(idle);
    await dcc.waitFor(selected("dashboard"));
    await dcc.waitFor("document.querySelectorAll('[data-section=clientCrs] tr[data-crs]').length === 1 && document.querySelectorAll('[data-section=agentCrs] tr[data-crs]').length === 1");
    for (const sec of ["clientCrs", "agentCrs"]) {
      await dcc.run("t.el('[data-section=" + sec + "] tr[data-crs] td.sel input').click(); await t.sleep();");
      await dcc.click("[data-section=" + sec + "] [data-action=forward-crs]");
      await dcc.waitFor("EDMS.app.state.status.kind !== 'saving' && !document.querySelector('[data-section=" + sec + "] tr[data-crs]')");
    }
    await until("both sheets forwarded", () => rows(s, "commentSheets"), (c) => c.length === 2 && c.every((x) => !!x.forwardedTrId));

    // ---- vendor1 sees both as new and opens the client's sheet ---------------------------------
    await v1.reload();
    await v1.waitFor(idle + " && " + selected("dashboard"));
    assert.equal(await v1.eval("document.querySelectorAll('[data-section=crs] tr.is-new').length"), 2);
    // openFile opens about:blank and then points it at the file URL: record that URL instead.
    await v1.run("window.open = function () { const w = { location: {} }; window.__opened = w; return w; };" +
      " const tr = Array.from(document.querySelectorAll('[data-section=crs] tr.is-new')).find((r) => r.textContent.indexOf('CM') >= 0);" +
      " t.el('a.file-link', tr).click(); await t.sleep();");
    await v1.waitFor("window.__opened && window.__opened.location.href");
    const got = await v1.run("const r = await fetch(window.__opened.location.href); const b = new Uint8Array(await r.arrayBuffer());" +
      " let s = ''; b.forEach((x) => { s += String.fromCharCode(x); }); return { status: r.status, b64: btoa(s) };");
    assert.equal(got.status, 200);
    assert.equal(got.b64, fs.readFileSync(PDF).toString("base64"), "the same bytes as uploaded");

    // ---- vendor2 sees nothing of vendor1's ------------------------------------------------------
    const v2 = await open("vendor2", "4832");
    await v2.waitFor(selected("dashboard"));
    const hidden = ["E2E-001", "E2E-002", "E2E-003", "E2E-004"];
    const dashText = await v2.eval(viewText);
    hidden.forEach((n) => assert.ok(dashText.indexOf(n) < 0, "vendor2's dashboard shows " + n));
    await tab(v2, "register");
    const regText = await v2.eval("Array.from(document.querySelectorAll('tr.doc-row')).map((r) => r.textContent).join(' ')");
    hidden.forEach((n) => assert.ok(regText.indexOf(n) < 0, "vendor2's register shows " + n));
    assert.ok(regText.indexOf("E2E-005") >= 0, "vendor2 sees its own documents");

    // ---- vendor1 requests an addition -----------------------------------------------------------
    await v1.click("[data-action=request]");
    await v1.run("const m = t.modal(); await t.set('[aria-label=\"Proposed Doc No\"]', 'E2E-011', m);" +
      " await t.set('[aria-label=\"Title\"]', 'Anchor bolt list', m); await t.set('[aria-label=\"Reason\"]', 'Missing from the MDL', m);" +
      " await t.click('Send request', m);");
    await until("the addition request", () => rows(s, "additionRequests"), (a) => a.length === 1 && a[0].fields.docNo === "E2E-011");
    await v1.waitFor("document.querySelectorAll('[data-section=additions] tr[data-ar]').length === 1");
    assert.match(await v1.eval("document.querySelector('[data-section=additions] tr[data-ar]').textContent"), /pending/);

    // ---- dcc1 approves it from its dashboard, editing the title ---------------------------------
    await dcc.reload();
    await dcc.waitFor(idle);
    await dcc.waitFor("document.querySelectorAll('[data-section=requests] tr[data-ar]').length === 1");
    await dcc.click("[data-section=requests] [data-action=approve]");
    await dcc.run("const m = t.modal(); await t.set('[aria-label=Title]', 'Anchor bolt schedule', m); await t.click('Approve', m);");
    const ar = (await until("the request approved", () => rows(s, "additionRequests"), (a) => a[0].state === "approved"))[0];
    await until("E2E-011 in the register", () => rows(s, "documents"), (d) => d.some((x) => x.docNo === "E2E-011" && x.title === "Anchor bolt schedule" && x.originatorId === ar.partyId));
    await dcc.waitFor("!document.querySelector('[data-section=requests] tr[data-ar]')");

    // ---- RF5: disabled while composing: the form stays open with its rows -----------------------
    await v1.waitFor(idle);
    await tick(v1, "ball", "E2E-002");
    await v1.click("[data-action=compose]");
    await v1.waitFor("document.querySelector('form[data-kind=submit] table.compose-items')");
    await v1.upload("form[data-kind=submit] input[aria-label='Files for E2E-002']", PDF);
    await v1.waitFor("document.querySelector('form[data-kind=submit] .files-cell').textContent.indexOf('real.pdf') >= 0");
    await setUser(s, "vendor1", { active: false });
    // The compose form's own Send: a poll may already have put the 'disabled' message on top.
    await v1.run("t.btn('Send', t.el('form[data-kind=submit]').closest('.modal')).click(); await t.sleep();");
    await v1.waitFor("document.querySelector('form[data-kind=submit] .form-error') && !document.querySelector('form[data-kind=submit] .form-error').hidden");
    const after = await v1.eval("(() => { const f = document.querySelector('form[data-kind=submit]');" +
      " return { err: f.querySelector('.form-error').textContent, rows: f.querySelector('table.compose-items').getAttribute('data-count')," +
      " dialogs: Array.from(document.querySelectorAll('.overlay .modal')).map((m) => m.textContent.indexOf('Your account is disabled') >= 0) }; })()");
    assert.match(after.err, /Your account is disabled/);
    assert.equal(after.rows, "1");
    assert.ok(after.dialogs.length >= 2 && after.dialogs.some(Boolean), "the disabled message shows over the open form: " + JSON.stringify(after.dialogs));
    assert.equal((await rows(s, "revisions")).length, 1, "nothing was sent");
  } finally {
    for (const pg of pages) await pg.close();
    await s.stop();
  }
});
