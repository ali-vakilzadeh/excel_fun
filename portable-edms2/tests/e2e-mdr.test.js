// End-to-end, MDR migration (advanced importer MI3): the DCC runs the wizard in headless Chrome
// on the messy fixture against the real server: mode switch, a column and a value changed, the
// default originator, the dry run, the report CSV, Import with its before-import snapshot. After a
// reload the Import tab is gone, a migrated document shows its '**' note line, and vendor 1 sees
// the migrated comment sheets on its dashboard.
"use strict";
const assert = require("node:assert");
const path = require("node:path");
const { startServer, hasExe } = require("./helpers/server");
const { openPage, chromeTest } = require("./helpers/chrome");

const MDR = path.join(__dirname, "fixtures", "mdr-messy.csv");
const idle = "document.body.getAttribute('data-edms-ready') === '1' && EDMS.app.state.status.kind !== 'saving' && !document.querySelector('.login-screen')";

async function rows(s, coll) {
  const su = await s.superuserToken();
  const r = await s.api("GET", "/api/collections/" + coll + "/records?perPage=500", undefined, su);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items.map((x) => x.data);
}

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
  await p.waitFor("document.getElementById('tab-" + id + "').getAttribute('aria-selected') === 'true'", 5000);
}

// Sets a <select> as a person would (its change event fires; the wizard repaints).
async function pick(p, selector, value) {
  const ok = await p.eval("(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); if (!el) return false;" +
    " el.value = " + JSON.stringify(value) + "; if (el.value !== " + JSON.stringify(value) + ") return false;" +
    " el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  assert.ok(ok, "could not choose " + value + " at " + selector);
}

chromeTest("e2e: MDR migration through the wizard", { timeout: 240000, skip: hasExe() ? false : "bin/pocketbase.exe is missing" }, async () => {
  const s = await startServer();
  const pages = [];
  try {
    const p = await openPage(s.url + "/");
    pages.push(p);
    await firstLogin(p, "dcc1", "4821");

    // ---- mode, file -------------------------------------------------------------------------
    await tab(p, "import");
    await p.waitFor("document.getElementById('imp-mode-mdr')");
    await p.click("#imp-mode-mdr");
    await p.waitFor("document.getElementById('mdr-file')");
    await p.upload("#mdr-file", MDR);
    await p.waitFor("document.getElementById('mdr-mapping')");
    assert.equal(Number(await p.eval("document.getElementById('mdr-rows').getAttribute('data-count')")), 40);

    // ---- columns, values, defaults ------------------------------------------------------------
    const dur = await p.eval("(document.querySelector('#mdr-mapping thead') && Array.from(document.querySelectorAll('#mdr-mapping tbody tr')).findIndex((tr) => tr.children[0].textContent === 'Duration'))");
    assert.ok(dur >= 0, "a Duration column");
    await pick(p, "#mdr-mapping select[data-col='" + dur + "']", "sub.note");
    await p.waitFor("document.querySelector(\"[data-target='b.result'] select[data-value='E']\")");
    await pick(p, "[data-target='b.result'] select[data-value='E']", "**");
    await pick(p, "#mdr-originator", "p_V1");
    assert.equal(await p.eval("document.querySelector('#mdr-mapping select[data-col=\"" + dur + "\"]').value"), "sub.note", "the choice survives the repaint");

    // ---- dry run and the report ---------------------------------------------------------------
    await p.click("#mdr-dry");
    await p.waitFor("document.getElementById('mdr-counts')");
    assert.ok(Number(await p.eval("document.getElementById('mdr-counts').getAttribute('data-documents')")) > 0);
    assert.ok(Number(await p.eval("document.getElementById('mdr-counts').getAttribute('data-misfits')")) > 0, "E is kept as a misfit");
    await p.eval("window.__dl = []; EDMS.ui.download = (name, text) => { window.__dl.push({ name, text }); }; true");
    await p.click("#mdr-report");
    const dl = await p.eval("window.__dl[0]");
    assert.match(dl.name, /mdr-messy_import_report\.csv$/);
    assert.equal(dl.text.replace(/^﻿/, "").split(/\r?\n/)[0], "Row,Doc No,What,Column,Original,Imported as,Reason");

    // ---- import --------------------------------------------------------------------------------
    assert.equal(await p.eval("document.getElementById('mdr-go').disabled"), false);
    await p.click("#mdr-go");
    await p.waitFor("document.getElementById('mdr-result')", 30000);
    assert.match(await p.eval("document.getElementById('mdr-result').getAttribute('data-snapshot')"), /^before-import-/);
    const revs = await rows(s, "revisions");
    assert.ok(revs.length > 0, "revisions on the server");
    assert.ok(await p.eval("!!document.getElementById('tab-import')"), "the result stays on screen until the page is reloaded");

    // ---- after a reload: no Import tab; the '**' note line in the document panel --------------
    await p.reload();
    await p.waitFor(idle);
    assert.ok(await p.eval("!document.getElementById('tab-import')"), "the project has history: no Import tab");
    await tab(p, "register");
    await p.run("const tr = Array.from(document.querySelectorAll('tr.doc-row')).find((r) => r.textContent.indexOf('TQ-AC-0001') >= 0);" +
      " if (!tr) throw new Error('no row TQ-AC-0001'); tr.querySelector('td:last-child').click(); await t.sleep(150);");
    await p.waitFor("!document.getElementById('panel').hidden && document.getElementById('panel').textContent.indexOf('TQ-AC-0001') >= 0");
    await p.waitFor("document.querySelector('#panel .note-line.misfit')");

    // ---- vendor 1 sees the migrated comment sheets ---------------------------------------------
    const v = await openPage(s.url + "/");
    pages.push(v);
    await firstLogin(v, "vendor1", "5932");
    await v.waitFor("document.querySelectorAll('[data-section=crs] tbody tr').length > 0", 10000);
    assert.deepStrictEqual(p.consoleErrors(), []);
    assert.deepStrictEqual(v.consoleErrors(), []);
  } finally {
    for (const x of pages) await x.close().catch(() => {});
    await s.stop();
  }
});
