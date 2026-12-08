// Headless Chrome over the DevTools protocol, for the end-to-end tests. Same approach as
// tools/cdp-eval.js: Chrome is spawned directly (its own profile per page, so localStorage is
// never shared) and killed on close or when the test process exits.
//   openPage(url) -> {eval, run, click, type, upload, choose, waitFor, reload, consoleErrors, screenshot, close}
// Chrome path: env EDMS_CHROME, else the default install path. chromeTest() skips when Chrome
// is missing, or fails instead when EDMS_REQUIRE_CHROME=1.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { test } = require("node:test");

const CHROME = process.env.EDMS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const START_TIMEOUT_MS = 15000;

const running = new Set();
process.on("exit", () => { for (const c of running) { try { c.kill(); } catch (_) { /* gone */ } } });

function hasChrome() { return fs.existsSync(CHROME); }

function chromeTest(name, opts, fn) {
  if (hasChrome()) return test(name, opts, fn);
  if (process.env.EDMS_REQUIRE_CHROME === "1") {
    return test(name, () => { throw new Error("Chrome not found at " + CHROME + " (set EDMS_CHROME)"); });
  }
  return test(name, Object.assign({}, opts, { skip: "Chrome not found at " + CHROME + " (set EDMS_CHROME)" }), fn);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// In-page helpers, injected into every document (they survive a reload): find a button by its
// text, the last open dialog, set a value the way a user's edit ends (input + change events).
const HELPERS = `window.__t = {
  sleep(ms) { return new Promise((r) => setTimeout(r, ms || 60)); },
  modal() { const all = document.querySelectorAll(".overlay .modal"); if (!all.length) throw new Error("no dialog open"); return all[all.length - 1]; },
  el(sel, root) { const e = (root || document).querySelector(sel); if (!e) throw new Error("nothing matches " + sel); return e; },
  btn(text, root) {
    const list = Array.from((root || document).querySelectorAll("button")).filter((b) => !b.disabled);
    const b = list.find((b) => b.textContent.trim() === text) || list.find((b) => b.textContent.trim().indexOf(text) === 0);
    if (!b) throw new Error("no button '" + text + "'");
    return b;
  },
  async click(text, root) { this.btn(text, root).click(); await this.sleep(); },
  async set(sel, value, root) {
    const e = this.el(sel, root); e.value = value;
    e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true }));
    await this.sleep(); return e;
  },
  async choose(sel, text, root) {
    const e = this.el(sel, root);
    const o = Array.from(e.options).find((o) => o.textContent.trim() === text || o.value === text)
      || Array.from(e.options).find((o) => o.textContent.trim().indexOf(text) === 0);
    if (!o) throw new Error("no option '" + text + "' in " + sel);
    e.value = o.value; e.dispatchEvent(new Event("change", { bubbles: true })); await this.sleep(); return o.value;
  }
};`;

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const waiting = new Map();
    const listeners = new Map();
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); return; }
      if (d.method && listeners.has(d.method)) listeners.get(d.method).slice().forEach((f) => f(d.params || {}));
    };
    ws.onerror = () => reject(new Error("DevTools websocket error"));
    ws.onclose = () => { for (const f of waiting.values()) f({ error: { message: "DevTools connection closed" } }); waiting.clear(); };
    const conn = {
      ws,
      send(method, params) {
        return new Promise((res, rej) => {
          const n = ++id;
          waiting.set(n, (d) => (d.error ? rej(new Error(method + ": " + d.error.message)) : res(d.result)));
          ws.send(JSON.stringify({ id: n, method, params: params || {} }));
        });
      },
      on(method, f) { if (!listeners.has(method)) listeners.set(method, []); listeners.get(method).push(f); },
      once(method) {
        return new Promise((res) => {
          const f = (p) => { const l = listeners.get(method); l.splice(l.indexOf(f), 1); res(p); };
          conn.on(method, f);
        });
      }
    };
    ws.onopen = () => resolve(conn);
  });
}

async function openPage(url) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "edms2-chrome-"));
  const proc = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--window-size=1400,900", "--user-data-dir=" + profile, "--remote-debugging-port=0", "about:blank"],
  { stdio: "ignore", windowsHide: true });
  running.add(proc);
  const exited = new Promise((r) => proc.once("exit", r));
  exited.then(() => running.delete(proc));

  async function kill() {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await Promise.race([exited, sleep(3000)]);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (_) { /* Chrome may still hold a file */ }
  }

  let base = "";
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!base && Date.now() < deadline) {
    try {
      const port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0].trim();
      if (port) base = "http://127.0.0.1:" + port;
    } catch (_) { /* not written yet */ }
    if (!base) await sleep(100);
  }
  let target = null;
  while (base && !target && Date.now() < deadline) {
    try { target = (await (await fetch(base + "/json/list")).json()).find((t) => t.type === "page"); } catch (_) { /* not yet */ }
    if (!target) await sleep(100);
  }
  if (!target) { await kill(); throw new Error("Chrome did not start within " + START_TIMEOUT_MS + " ms"); }

  const c = await connect(target.webSocketDebuggerUrl);
  const errors = [];
  c.on("Runtime.exceptionThrown", (p) => {
    const ex = p.exceptionDetails || {};
    errors.push("exception: " + ((ex.exception && ex.exception.description) || ex.text));
  });
  c.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error" || p.type === "assert") errors.push("console." + p.type + ": " + (p.args || []).map((a) => a.value !== undefined ? a.value : a.description).join(" "));
  });
  c.on("Log.entryAdded", (p) => {
    const e = p.entry || {};
    if (e.level === "error") errors.push("log (" + e.source + "): " + e.text + (e.url ? " " + e.url : ""));
  });
  // A dialog (e.g. beforeunload while saving) would block the page: accept it and record it.
  c.on("Page.javascriptDialogOpening", (p) => {
    errors.push("dialog: " + p.type + " " + p.message);
    c.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
  });
  await c.send("Runtime.enable");
  await c.send("Page.enable");
  await c.send("Log.enable");
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: HELPERS });

  async function load(nav) {
    const loaded = c.once("Page.loadEventFired");
    await nav();
    await Promise.race([loaded, sleep(20000).then(() => { throw new Error("page did not load: " + url); })]);
  }

  const page = {
    // Runs an expression (it may return a promise) and returns its JSON value; page errors throw.
    async eval(expr) {
      const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) {
        const ex = r.exceptionDetails;
        throw new Error("page: " + ((ex.exception && ex.exception.description) || ex.text));
      }
      return r.result.value;
    },
    // Runs an async function body with t = the in-page helpers: run("await t.click('Add'); return 1").
    run(body) { return page.eval("(async () => { const t = window.__t; " + body + " })()"); },
    async waitFor(expr, ms) {
      const end = Date.now() + (ms || 15000);
      let last = null;
      for (;;) {
        try { if (await page.eval("!!(" + expr + ")")) return; } catch (e) { last = e; }
        if (Date.now() > end) throw new Error("timed out waiting for " + expr + (last ? " (" + last.message + ")" : ""));
        await sleep(100);
      }
    },
    // A real press and release at the centre of the element (mouse events through Chrome).
    async click(selector) {
      const box = await page.eval("(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); if (!el) return null;" +
        " el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()");
      if (!box) throw new Error("nothing to click at " + selector);
      const ev = { x: box[0], y: box[1], button: "left", clickCount: 1 };
      await c.send("Input.dispatchMouseEvent", Object.assign({ type: "mouseMoved" }, ev));
      await c.send("Input.dispatchMouseEvent", Object.assign({ type: "mousePressed" }, ev));
      await sleep(60);
      await c.send("Input.dispatchMouseEvent", Object.assign({ type: "mouseReleased" }, ev));
      await sleep(120);
    },
    // Focuses the field, replaces its text as typing would, then leaves it (its change event fires).
    async type(selector, text) {
      const ok = await page.eval("(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); if (!el) return false;" +
        " el.focus(); if (el.select) el.select(); return true; })()");
      if (!ok) throw new Error("nothing to type into at " + selector);
      await c.send("Input.insertText", { text });
      await page.eval("document.activeElement && document.activeElement.blur()");
      await sleep(60);
    },
    // Puts a file in an <input type=file> as the file picker would (its change event fires).
    async upload(selector, filePath) {
      const root = await c.send("DOM.getDocument", { depth: 0 });
      const q = await c.send("DOM.querySelector", { nodeId: root.root.nodeId, selector });
      if (!q.nodeId) throw new Error("no file input at " + selector);
      await c.send("DOM.setFileInputFiles", { nodeId: q.nodeId, files: [path.resolve(filePath)] });
      await sleep(150);
    },
    choose(selector, text) { return page.eval("window.__t.choose(" + JSON.stringify(selector) + ", " + JSON.stringify(text) + ")"); },
    reload() { return load(() => c.send("Page.reload", { ignoreCache: true })); },
    consoleErrors() { return errors.slice(); },
    // Writes a PNG of the visible page (tools/screenshots.js).
    async screenshot(file) {
      const r = await c.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(file, Buffer.from(r.data, "base64"));
    },
    async close() {
      try { await Promise.race([c.send("Browser.close"), sleep(2000)]); } catch (_) { /* already gone */ }
      try { c.ws.close(); } catch (_) { /* closed */ }
      await kill();
    }
  };
  try {
    await load(() => c.send("Page.navigate", { url }));
  } catch (e) { await page.close(); throw e; }
  return page;
}

module.exports = { openPage, chromeTest, hasChrome, CHROME };
