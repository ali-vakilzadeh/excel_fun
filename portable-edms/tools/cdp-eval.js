// Runs a JavaScript expression in a page opened by headless Chrome/Edge and prints the result.
// Uses the DevTools protocol in real time, because --dump-dom never completes IndexedDB calls.
// Usage: node portable-edms/tools/cdp-eval.js <browser.exe> <file:///...page.html> "<expression>"
// The expression may return a promise; the printed value is its JSON.
const { spawn } = require("child_process"); const os = require("os"), fs = require("fs"), path = require("path");
const [exe, url, expr] = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdp-"));
const port = 9300 + Math.floor(Math.random() * 500);
const p = spawn(exe, ["--headless=new", "--disable-gpu", "--user-data-dir=" + dir, "--remote-debugging-port=" + port, url], { stdio: "ignore" });
const done = (out, code) => { console.log(out); p.kill(); setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} process.exit(code); }, 500); };
setTimeout(() => done("TIMEOUT", 2), 20000);
(async () => {
  let targets;
  for (let i = 0; i < 50; i++) { try { targets = await (await fetch("http://127.0.0.1:" + port + "/json")).json(); if (targets.some(t => t.type === "page")) break; } catch (e) {} await new Promise(r => setTimeout(r, 200)); }
  const page = targets.find(t => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  ws.onopen = () => setTimeout(() => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true } })), 1500);
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) done(JSON.stringify(d.result.result ? d.result.result.value : d.result), 0); };
})().catch(e => done("ERR " + e.message, 1));
