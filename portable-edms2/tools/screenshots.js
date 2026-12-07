// Takes the README screenshots from the demo project in headless Chrome (DevTools protocol).
// Usage (from the repo root): node portable-edms/tools/screenshots.js
// Writes portable-edms/docs/images/*.png. Chrome path: env EDMS_CHROME, else the default install.
// Edit-mode shots swap in the download adapter (no folder picker, nothing is written).
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const CHROME = process.env.EDMS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "docs", "images");
const BASE = pathToFileURL(path.join(ROOT, "index.html")).href + "?data=demo/demo-data.js";
const W = 1366, H = 800;

// The demo document with the longest history, for the document panel shot (?doc= takes a Doc No).
function richestDocNo() {
  const text = fs.readFileSync(path.join(ROOT, "demo", "demo-data.js"), "utf8");
  const db = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  const n = (d) => db.revisions.filter((r) => r.docId === d.id).length + db.commentSheets.filter((c) => c.docId === d.id).length +
    db.replySheets.filter((c) => c.docId === d.id).length;
  return db.documents.slice().sort((a, b) => n(b) - n(a))[0].docNo;
}

const EDIT = `
  EDMS.ui.askUserName = async () => "Document controller";
  EDMS.app.state.adapter = new EDMS.storage.DownloadAdapter({ dataUrl: EDMS.app.state.dataUrl, download() {} });
  await EDMS.app.enterEdit();
  await new Promise((r) => setTimeout(r, 300));`;

const SHOTS = [
  { name: "register.png", query: "&tab=register&group=cf01,cf03" },
  { name: "document-panel.png", query: "&tab=register&doc=" + encodeURIComponent(richestDocNo()) },
  { name: "transmittals.png", query: "&tab=transmittals" },
  { name: "form-receive-comments.png", query: "&tab=transmittals", script: EDIT + `
    document.getElementById("tab-transmittals").click(); await new Promise((r) => setTimeout(r, 200));
    document.querySelector('[data-form="fromReviewer"]').click(); await new Promise((r) => setTimeout(r, 200));
    const m = document.querySelector(".overlay .modal");
    const rv = m.querySelector('[aria-label="Reviewer"]'); rv.value = "B"; rv.dispatchEvent(new Event("change", { bubbles: true }));
    Array.from(m.querySelectorAll("button")).find((b) => b.textContent.indexOf("Add all pending") === 0).click();
    await new Promise((r) => setTimeout(r, 200));
    const sel = m.querySelectorAll('select[aria-label^="Result for"]');
    if (sel[0]) { sel[0].value = "AP"; sel[0].dispatchEvent(new Event("change", { bubbles: true })); }
    if (sel[1]) { sel[1].value = "AN"; sel[1].dispatchEvent(new Event("change", { bubbles: true })); }` },
  { name: "import.png", query: "", script: EDIT + `
    document.getElementById("tab-import").click(); await new Promise((r) => setTimeout(r, 200));
    EDMS.ui.importView.loadBytes(new Uint8Array(__CSV__), "MDL from Excel.csv");
    document.getElementById("tab-import").click(); await new Promise((r) => setTimeout(r, 300));` },
  { name: "settings.png", query: "", script: EDIT + `
    document.getElementById("tab-settings").click(); await new Promise((r) => setTimeout(r, 300));` }
];

async function main() {
  if (!fs.existsSync(CHROME)) throw new Error("Chrome not found at " + CHROME + " (set EDMS_CHROME)");
  fs.mkdirSync(OUT, { recursive: true });
  const csv = JSON.stringify(Array.from(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "mdl-utf8.csv"))));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "edms-shots-"));
  const port = 9300 + Math.floor(Math.random() * 600);
  const proc = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars", "--user-data-dir=" + profile,
    "--remote-debugging-port=" + port, "about:blank"], { stdio: "ignore", windowsHide: true });
  const base = "http://127.0.0.1:" + port;
  try {
    for (let i = 0; i < 100; i++) {
      try { await (await fetch(base + "/json/version")).json(); break; } catch (e) { await new Promise((r) => setTimeout(r, 150)); }
    }
    for (const shot of SHOTS) {
      const t = await (await fetch(base + "/json/new?" + encodeURIComponent(BASE + shot.query), { method: "PUT" })).json();
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((r) => (ws.onopen = r));
      let id = 0;
      const waiting = new Map();
      ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
      const send = (method, params) => new Promise((res) => { const n = ++id; waiting.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
      const evalJs = async (expr) => {
        const d = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
        if (d.result.exceptionDetails) throw new Error(shot.name + ": " + JSON.stringify(d.result.exceptionDetails));
        return d.result.result.value;
      };
      await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
      for (let i = 0; i < 100 && !(await evalJs("document.body.getAttribute('data-edms-ready') === '1'")); i++) await new Promise((r) => setTimeout(r, 100));
      if (shot.script) await evalJs("(async () => {" + shot.script.replace("__CSV__", csv) + "})()");
      await new Promise((r) => setTimeout(r, 400));
      await evalJs("const tb = document.getElementById('toasts'); if (tb) tb.textContent = ''");
      const err = await evalJs("document.body.getAttribute('data-edms-error')");
      if (err) throw new Error(shot.name + ": page error " + err);
      const png = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(OUT, shot.name), Buffer.from(png.result.data, "base64"));
      console.log("wrote docs/images/" + shot.name);
      ws.close();
      await fetch(base + "/json/close/" + t.id);
    }
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 500));
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* Chrome may still hold a file */ }
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
