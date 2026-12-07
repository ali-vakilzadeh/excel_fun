// End-to-end acceptance, automated: the shipped files (index.html, app/, an empty data/data.js)
// are copied to a temporary "share" and driven in headless Chrome through the DevTools protocol,
// clicking the real buttons and forms. Two parts:
//  1. file:// with the download adapter (what a share gives when the folder API is refused):
//     read-only checks, import, a full review cycle with carry-forward, IFI on receipt, Done
//     editing, data.js replaced by hand, a reader's Reload, group by 4 + export, as-of export.
//  2. Folder mode on Chrome's private file system (OPFS) over http://127.0.0.1: two saves in a
//     row without a conflict, a backup on the first save, the lock holder seen from a second tab,
//     and taking over your own lock after a window was closed without Done editing.
// Neither part replaces the checks on the real share by a person (README: first check on your share).
// Chrome path: env EDMS_CHROME, else the default install path. Skipped when Chrome is missing.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const CHROME = process.env.EDMS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const ROOT = path.join(__dirname, "..");
const skip = fs.existsSync(CHROME) ? false : "Chrome not found at " + CHROME + " (set EDMS_CHROME)";
const BOM = String.fromCharCode(0xFEFF);
const CRLF = String.fromCharCode(13, 10);

// The files a user copies to the share (no tests/, no tools/).
function makeShare() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edms-share-"));
  fs.copyFileSync(path.join(ROOT, "index.html"), path.join(dir, "index.html"));
  fs.cpSync(path.join(ROOT, "app"), path.join(dir, "app"), { recursive: true });
  fs.mkdirSync(path.join(dir, "data", "backups"), { recursive: true });
  fs.mkdirSync(path.join(dir, "files"));
  fs.copyFileSync(path.join(ROOT, "data", "data.js"), path.join(dir, "data", "data.js"));
  return dir;
}

// ---- a small DevTools-protocol client ---------------------------------------------------
async function startChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "edms-e2e-"));
  const port = 9300 + Math.floor(Math.random() * 600);
  const proc = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", "--user-data-dir=" + profile,
    "--remote-debugging-port=" + port, "about:blank"], { stdio: "ignore", windowsHide: true });
  const base = "http://127.0.0.1:" + port;
  for (let i = 0; i < 100; i++) {
    try { await (await fetch(base + "/json/version")).json(); break; } catch (e) { await new Promise((r) => setTimeout(r, 150)); }
  }
  return {
    base,
    async open(url) {
      const t = await (await fetch(base + "/json/new?" + encodeURIComponent(url), { method: "PUT" })).json();
      const page = await connect(t);
      await page.waitFor("document.body && document.body.getAttribute('data-edms-ready') === '1'");
      await page.eval(HELPERS);
      return page;
    },
    async close(page) { page.ws.close(); await fetch(base + "/json/close/" + page.id); },
    async quit() {
      proc.kill();
      await new Promise((r) => setTimeout(r, 500));
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* Chrome may still hold a file */ }
    }
  };
}

function connect(target) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const waiting = new Map();
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); }
    };
    ws.onerror = () => reject(new Error("websocket error"));
    function send(method, params) {
      return new Promise((res) => { const n = ++id; waiting.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
    }
    const page = {
      id: target.id, ws,
      // Runs an expression (it may return a promise) and returns its JSON value; page errors throw.
      async eval(expr) {
        const d = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
        if (d.result && d.result.exceptionDetails) {
          const ex = d.result.exceptionDetails;
          throw new Error("page: " + ((ex.exception && ex.exception.description) || ex.text));
        }
        return d.result.result.value;
      },
      async waitFor(cond, ms) {
        const end = Date.now() + (ms || 15000);
        for (;;) {
          let ok = false;
          try { ok = await page.eval("!!(" + cond + ")"); } catch (e) { ok = false; }
          if (ok) return;
          if (Date.now() > end) throw new Error("timed out waiting for " + cond);
          await new Promise((r) => setTimeout(r, 100));
        }
      },
      // A real press and release at the centre of the element matching a CSS selector, with a
      // pause between, as a person's click has (events in between run, e.g. a blur's change).
      async press(selector, holdMs) {
        const box = await page.eval("(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); el.scrollIntoView({ block: \"center\" }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()");
        const ev = { x: box[0], y: box[1], button: "left", clickCount: 1 };
        await send("Input.dispatchMouseEvent", Object.assign({ type: "mouseMoved" }, ev));
        await send("Input.dispatchMouseEvent", Object.assign({ type: "mousePressed" }, ev));
        await new Promise((r) => setTimeout(r, holdMs || 120));
        await send("Input.dispatchMouseEvent", Object.assign({ type: "mouseReleased" }, ev));
        await new Promise((r) => setTimeout(r, 150));
      },
      // Types into the focused element as a keyboard would (so its change event fires on blur).
      async type(text) { await send("Input.insertText", { text }); },
      // Runs an async function body in the page: run("await t.click('Edit'); return 1").
      run(body) { return page.eval("(async () => { const t = window.__t; " + body + " })()"); }
    };
    ws.onopen = () => resolve(page);
  });
}

// In-page helpers: find by button text or aria-label, set values the way a user does.
const HELPERS = `window.__t = {
  sleep(ms) { return new Promise((r) => setTimeout(r, ms || 60)); },
  modal() { const all = document.querySelectorAll(".overlay .modal"); if (!all.length) throw new Error("no dialog open"); return all[all.length - 1]; },
  btn(text, root) {
    const list = Array.from((root || document).querySelectorAll("button")).filter((b) => !b.disabled);
    const b = list.find((b) => b.textContent.trim() === text) || list.find((b) => b.textContent.trim().indexOf(text) === 0);
    if (!b) throw new Error("no button '" + text + "'");
    return b;
  },
  async click(text, root) { this.btn(text, root).click(); await this.sleep(); },
  lab(label, root) { const el = (root || document).querySelector('[aria-label="' + label + '"]'); if (!el) throw new Error("no control '" + label + "'"); return el; },
  async set(label, value, root) {
    const el = this.lab(label, root); el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
    await this.sleep(); return el;
  },
  async choose(label, text, root) {
    const el = this.lab(label, root);
    const o = Array.from(el.options).find((o) => o.textContent.trim() === text || o.textContent.trim().indexOf(text) === 0);
    if (!o) throw new Error("no option '" + text + "' in '" + label + "'");
    el.value = o.value; el.dispatchEvent(new Event("change", { bubbles: true })); await this.sleep(); return o.value;
  },
  async tick(label, on, root) { const el = this.lab(label, root); if (el.checked !== on) el.click(); await this.sleep(); },
  async tab(id) { document.getElementById("tab-" + id).click(); await this.sleep(150); },
  async form(kind) { await this.tab("transmittals"); document.querySelector('[data-form="' + kind + '"]').click(); await this.sleep(); return this.modal(); },
  async save(m) {
    await this.click("Save transmittal", m); await this.sleep(150);
    if (m.isConnected) throw new Error("form not saved: " + (m.querySelector(".form-error") || {}).textContent);
  },
  st(docNo, asOf) {
    const db = EDMS.app.state.db, d = EDMS.model.findDocByNo(db, docNo);
    return EDMS.status.of(db, d.id, asOf || "2026-12-01").stateLabel;
  },
  async editMode(timeout) {
    const end = Date.now() + (timeout || 5000);
    while (EDMS.app.state.mode !== "edit" && Date.now() < end) await this.sleep(100);
    return EDMS.app.state.mode;
  }
};`;

function parseCsv(text) {
  assert.ok(text.startsWith(BOM), "CSV starts with a UTF-8 BOM");
  const lines = text.slice(1).split(CRLF).filter(Boolean);
  return lines.map((l) => l.split(","));
}

test("e2e: a new project on file:// - import, full cycle with carry-forward, IFI, readers, exports", { skip, timeout: 240000 }, async () => {
  const share = makeShare();
  const chrome = await startChrome();
  try {
    const url = pathToFileURL(path.join(share, "index.html")).href;
    const reader = await chrome.open(url);
    const ed = await chrome.open(url);

    // Opens read-only: no Import tab, no edit forms, an empty project.
    assert.deepStrictEqual(await ed.run(`return {
      badge: document.querySelector(".mode-badge").textContent, importTab: !!document.getElementById("tab-import"),
      form: EDMS.ui.transmittals.openForm("fromOriginator"), docs: EDMS.app.state.db.documents.length, mode: EDMS.app.state.mode };`),
      { badge: "Read-only", importTab: false, form: null, docs: 0, mode: "read" });

    // Edit: the name prompt is answered and the download adapter stands in for the folder picker
    // (as when the share refuses the folder API); the Edit button itself is clicked.
    assert.equal(await ed.run(`
      window.__saved = [];
      EDMS.ui.askUserName = async () => "Controller";
      EDMS.app.state.adapter = new EDMS.storage.DownloadAdapter({ dataUrl: EDMS.app.state.dataUrl, download(name, text) { window.__saved.push(text); } });
      await t.click("Edit");
      return await t.editMode();`), "edit");

    // Import the MDL (UTF-8, quoted comma and line break, Persian title) through the wizard.
    const csv = fs.readFileSync(path.join(ROOT, "tests", "fixtures", "mdl-utf8.csv"));
    const imp = await ed.run(`
      await t.tab("import");
      EDMS.ui.importView.loadBytes(new Uint8Array(${JSON.stringify(Array.from(csv))}), "mdl.csv");
      await t.tab("import");
      const go = document.getElementById("imp-go");
      if (go.disabled) throw new Error("Import is disabled: " + document.getElementById("view").textContent.slice(0, 500));
      go.click(); await t.sleep(150);
      const db = EDMS.app.state.db;
      return { docs: db.documents.map((d) => d.docNo + "|" + d.targetFinal).sort(),
        persian: EDMS.model.findDocByNo(db, "DOC-003").title, fields: db.settings.customFields.map((f) => f.label),
        originators: db.settings.parties.filter((p) => p.kind === "originator").map((p) => p.name).sort(),
        result: document.getElementById("view").textContent.indexOf("Imported: 4 created, 0 updated") >= 0 };`);
    assert.deepStrictEqual(imp, {
      docs: ["DOC-001|AFC", "DOC-002|AFD", "DOC-003|IFI", "VD-010|AFC"],
      persian: "نقشه جانمایی سایت", fields: ["Area", "Discipline"],
      originators: ["Detail Designer", "Vendor Alpha", "Vendor Beta"], result: true });

    // 1. Receive from originator: DOC-001 rev A for review, DOC-003 for information.
    assert.deepStrictEqual(JSON.parse(await ed.run(`
      const m = await t.form("fromOriginator");
      await t.set("Date", "2026-11-02", m); await t.choose("Originator", "Vendor Alpha", m); await t.choose("Purpose", "IFR", m);
      for (const no of ["DOC-001", "DOC-003"]) { t.lab("Add document by Doc No", m).value = no; await t.click("Add", m); }
      await t.choose("Purpose of DOC-003", "IFI", m);
      const rev = t.lab("Revision of DOC-001", m).value;
      await t.save(m);
      return JSON.stringify([rev, t.st("DOC-001"), t.st("DOC-003")]);`)),
      ["A", "With controller", "Closed – IFI"], "IFI closes on receipt");

    // 2. Send to reviewers A and B: 'Add all with controller' picks DOC-001 only.
    assert.deepStrictEqual(JSON.parse(await ed.run(`
      const m = await t.form("toReviewers");
      await t.set("Date", "2026-11-03", m); await t.click("Add all with controller", m);
      const items = Array.from(m.querySelectorAll("tr[data-doc] strong")).map((s) => s.textContent);
      await t.save(m);
      return JSON.stringify([items, t.st("DOC-001"), EDMS.app.state.db.transmittals.filter((x) => x.direction === "out").length]);`)),
      [["DOC-001"], "Under review", 2]);

    // 3. A returns AP, B returns AN.
    const back = async (reviewer, date, result) => ed.run(`
      const m = await t.form("fromReviewer");
      await t.set("Date", "${date}", m); await t.choose("Reviewer", "${reviewer}", m);
      await t.click("Add all pending with this reviewer", m);
      await t.choose("Result for DOC-001", "${result}", m);
      await t.save(m);
      return t.st("DOC-001");`);
    assert.equal(await back("A", "2026-11-10", "AP"), "Under review");
    assert.equal(await back("B", "2026-11-11", "AN"), "Revise – AN");

    // 4. Forward to originator: picking the originator fills its documents to revise.
    assert.deepStrictEqual(JSON.parse(await ed.run(`
      const m = await t.form("toOriginator");
      await t.set("Date", "2026-11-12", m); await t.choose("Originator", "Vendor Alpha", m);
      const items = Array.from(m.querySelectorAll("tr[data-doc] strong")).map((s) => s.textContent);
      await t.save(m);
      return JSON.stringify([items, t.st("DOC-001")]);`)), [["DOC-001"], "Revise – AN"]);

    // 5. Receive rev B with a reply sheet answering B's comment sheet (both suggested).
    assert.deepStrictEqual(JSON.parse(await ed.run(`
      const m = await t.form("fromOriginator");
      await t.set("Date", "2026-11-20", m); await t.choose("Originator", "Vendor Alpha", m); await t.choose("Purpose", "IFA", m);
      t.lab("Add document by Doc No", m).value = "DOC-001"; await t.click("Add", m);
      const out = [t.lab("Revision of DOC-001", m).value, t.lab("Reply sheet for DOC-001", m).checked];
      await t.save(m);
      const db = EDMS.app.state.db;
      out.push(t.st("DOC-001"), db.replySheets.length, db.replySheets[0].answersCrsIds.length);
      return JSON.stringify(out);`)), ["B", true, "With controller", 1, 1]);

    // 6. Carry-forward: rev B goes to B only (A's AP on rev A stands), B approves -> closed.
    assert.deepStrictEqual(JSON.parse(await ed.run(`
      const m = await t.form("toReviewers");
      await t.set("Date", "2026-11-21", m); await t.tick("Send to reviewer A", false, m);
      await t.click("Add all with controller", m);
      await t.save(m);
      return JSON.stringify([t.st("DOC-001"), EDMS.app.state.db.transmittals.filter((x) => x.direction === "out").length]);`)),
      ["Under review", 4]);
    assert.equal(await back("B", "2026-11-28", "AP"), "Closed – AFC");

    // The register row says so; the data is valid; Done editing saves (downloads) data.js.
    const done = await ed.run(`
      await t.tab("register");
      const row = Array.from(document.querySelectorAll(".doc-row")).find((r) => r.textContent.indexOf("DOC-001") >= 0);
      const errors = EDMS.model.validateDb(EDMS.app.state.db).length;
      await t.click("Done editing"); await t.sleep(200);
      return { row: row.textContent.indexOf("Closed – AFC") >= 0, errors, mode: EDMS.app.state.mode, saved: window.__saved.length, text: window.__saved[0] };`);
    assert.deepStrictEqual([done.row, done.errors, done.mode, done.saved], [true, 0, "read", 1]);
    assert.ok(done.text.startsWith("window.EDMS_DATA = {"), "the download is a data.js");

    // The controller copies the downloaded data.js over data/data.js (download mode's manual step);
    // a reader who opened the app before sees the changes after Reload.
    fs.writeFileSync(path.join(share, "data", "data.js"), done.text);
    assert.deepStrictEqual(await reader.run(`
      const before = EDMS.app.state.db.documents.length;
      await t.click("Reload"); await t.sleep(300);
      return [before, EDMS.app.state.db.documents.length, t.st("DOC-001"), document.querySelector(".mode-badge").textContent];`),
      [0, 4, "Closed – AFC", "Read-only"]);

    // A reader groups by 4 fields and exports; then the same view as of 15 Nov.
    const view = await chrome.open(url + "?tab=register&group=cf01,cf02,originator,st.state");
    const exp = await view.run(`
      window.__dl = [];
      EDMS.ui.download = (name, text) => window.__dl.push({ name, text });
      const groups = document.querySelectorAll(".grp-row").length;
      if (!groups) throw new Error("no groups: " + JSON.stringify([EDMS.app.state.db.settings.customFields, location.search, document.getElementById("view").textContent.slice(0, 300)]));
      await t.click("Export register");
      await t.set("Status as of", "2026-11-15");
      await t.click("Export register");
      return { groups, files: window.__dl };`);
    assert.ok(exp.groups >= 4, "group rows on 4 levels (" + exp.groups + ")");
    assert.equal(exp.files.length, 2);
    const now = parseCsv(exp.files[0].text), then = parseCsv(exp.files[1].text);
    assert.deepStrictEqual(now[0].slice(0, 4), ["Area", "Discipline", "Originator", "State"], "group columns lead the export");
    assert.equal(now.length, 5, "header + 4 documents");
    const stateOf = (rows, no) => rows.find((r) => r.indexOf(no) >= 0)[3];
    assert.equal(stateOf(now, "DOC-001"), "Closed – AFC");
    assert.equal(stateOf(then, "DOC-001"), "Revise – AN", "as-of export shows the state on 15 Nov");
    assert.ok(exp.files[1].name.indexOf("2026-11-15") >= 0, "as-of export is named for its date: " + exp.files[1].name);
  } finally {
    await chrome.quit();
    try { fs.rmSync(share, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
});

test("e2e: folder mode on OPFS - two saves without conflict, a backup, the lock seen from a second tab, own-lock takeover", { skip, timeout: 120000 }, async () => {
  const share = makeShare();
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split("?")[0]).replace(/^[/]+/, "") || "index.html";
    const file = path.join(share, rel);
    if (!file.startsWith(share) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port + "/index.html";
  const chrome = await startChrome();
  // The project folder lives in the origin's private file system; showDirectoryPicker returns it.
  const pickOpfs = `
    const root = await navigator.storage.getDirectory();
    const proj = await root.getDirectoryHandle("proj", { create: true });
    window.showDirectoryPicker = async () => proj;`;
  const opfsRead = `async function opfs(name) {
      const root = await navigator.storage.getDirectory();
      const data = await (await root.getDirectoryHandle("proj")).getDirectoryHandle("data");
      try { return await (await (await data.getFileHandle(name)).getFile()).text(); } catch (e) { return null; }
    }`;
  try {
    const p1 = await chrome.open(url);
    const first = await p1.run(`${pickOpfs} ${opfsRead}
      const data = await proj.getDirectoryHandle("data", { create: true });
      const w = await (await data.getFileHandle("data.js", { create: true })).createWritable();
      await w.write(await (await fetch("data/data.js")).text()); await w.close();
      localStorage.setItem("edms.user", "Ann");
      await t.click("Edit");
      const mode = await t.editMode();
      const lock = JSON.parse(await opfs("edit.lock"));
      const results = [];
      for (const name of ["First save", "Second save"]) {
        EDMS.app.commit((db) => { db.settings.projectName = name; });
        results.push(await EDMS.app.save());
        await EDMS.app.whenIdle();
        results.push(EDMS.app.state.status.kind, !!EDMS.app.state.conflict, (await EDMS.app.state.adapter.listBackups()).length);
      }
      return { mode, lockUser: lock.user, results, onDisk: (await opfs("data.js")).indexOf('"projectName": "Second save"') >= 0 };`);
    assert.equal(first.mode, "edit");
    assert.equal(first.lockUser, "Ann");
    assert.deepStrictEqual(first.results.filter((x, i) => i % 4 !== 0), ["saved", false, 1, "saved", false, 1],
      "two saves in a row: no conflict; one backup on the first save of the day");
    assert.equal(first.onDisk, true);

    // A second person clicks Edit: the lock dialog names Ann; they stay read-only.
    const p2 = await chrome.open(url);
    assert.deepStrictEqual(await p2.run(`${pickOpfs}
      localStorage.setItem("edms.user", "Bob");
      let seen = null;
      EDMS.ui.lockHeld = async (info) => { seen = info; return "readonly"; };
      await t.click("Edit"); await t.sleep(300);
      return [EDMS.app.state.mode, seen && seen.holder.user, seen && seen.canTakeOver];`), ["read", "Ann", false]);

    // Ann closes her window without Done editing, opens the app again: her own lock can be taken over.
    await chrome.close(p1);
    const p3 = await chrome.open(url);
    const again = await p3.run(`${pickOpfs} ${opfsRead}
      localStorage.setItem("edms.user", "Ann");
      let seen = null;
      EDMS.ui.lockHeld = async (info) => { seen = info; return "takeover"; };
      await t.click("Edit");
      const mode = await t.editMode();
      EDMS.app.commit((db) => { db.settings.projectName = "After takeover"; });
      const ok = await EDMS.app.save();
      await t.click("Done editing"); await t.sleep(200);
      return [mode, seen && seen.sameUser, ok, EDMS.app.state.mode, await opfs("edit.lock"), (await opfs("data.js")).indexOf("After takeover") >= 0];`);
    assert.deepStrictEqual(again, ["edit", true, true, "read", null, true]);
  } finally {
    await chrome.quit();
    server.close();
    try { fs.rmSync(share, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
});

test("e2e: a button pressed right after typing in a text field still works (Settings)", { skip, timeout: 60000 }, async () => {
  const share = makeShare();
  const chrome = await startChrome();
  try {
    const page = await chrome.open(pathToFileURL(path.join(share, "index.html")).href);
    await page.run(`
      EDMS.ui.askUserName = async () => "Controller";
      EDMS.app.state.adapter = new EDMS.storage.DownloadAdapter({ dataUrl: EDMS.app.state.dataUrl, download() {} });
      await t.click("Edit"); await t.editMode();
      await t.tab("settings");
      t.lab("New party name").value = "Gamma Co";
      const pn = t.lab("Project name"); pn.focus(); pn.select();
      Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Add party").id = "add-party-under-test";
      return 1;`);
    await page.type("Renamed project");
    // Pressing the button blurs the project name: its change commits and the view refreshes.
    await page.press("#add-party-under-test");
    assert.deepStrictEqual(await page.run(`const s = EDMS.app.state.db.settings;
      return [s.projectName, s.parties.some((p) => p.name === "Gamma Co")];`), ["Renamed project", true]);
  } finally {
    await chrome.quit();
    try { fs.rmSync(share, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
});
