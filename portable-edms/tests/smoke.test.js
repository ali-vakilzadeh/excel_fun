// Smoke tests: open index.html in headless Chrome (--dump-dom) and check the rendered page.
// Chrome path: env EDMS_CHROME, else the default install path. Skipped when Chrome is missing.
// The page sets body[data-edms-ready="1"] when boot is done, and body[data-edms-error] on errors.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { load } = require("./helpers/load");

const CHROME = process.env.EDMS_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const INDEX = path.join(__dirname, "..", "index.html");
const SAMPLE = "data=tests/fixtures/sample-data.js";
const skip = fs.existsSync(CHROME) ? false : "Chrome not found at " + CHROME + " (set EDMS_CHROME)";

// Returns the page's DOM as HTML after boot (virtual time lets timers and chunked rendering finish).
function dump(query) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edms-smoke-"));
  try {
    const url = pathToFileURL(INDEX).href + (query ? "?" + query : "");
    const r = spawnSync(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", "--user-data-dir=" + dir,
      "--virtual-time-budget=5000", "--dump-dom", url], { encoding: "utf8", timeout: 90000, windowsHide: true });
    if (r.error) throw r.error;
    return r.stdout || "";
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* Chrome may still hold a file */ }
  }
}

function sampleDb() {
  const E = load(["core/ns.js", "core/model.js"]);
  const text = fs.readFileSync(path.join(__dirname, "fixtures", "sample-data.js"), "utf8");
  const json = text.replace(/^\s*window\.EDMS_DATA\s*=\s*/, "").replace(/;\s*$/, "");
  return E.model.migrate(JSON.parse(json));
}

function ready(html) {
  assert.ok(html.includes('data-edms-ready="1"'), "page did not finish booting:\n" + html.slice(0, 2000));
  const m = /data-edms-error="([^"]*)"/.exec(html);
  assert.equal(m, null, "page reported an error: " + (m && m[1]));
}

test("smoke: boots with the sample data and shows the project name", { skip }, () => {
  const html = dump(SAMPLE);
  ready(html);
  assert.ok(html.includes(sampleDb().settings.projectName));
  assert.ok(html.includes("Read-only"), "opens read-only");
});

test("smoke: a missing data file shows 'No database found', not a crash", { skip }, () => {
  const html = dump("data=tests/fixtures/missing.js");
  ready(html);
  assert.ok(html.includes("No database found"));
});

test("smoke: ?data= with an absolute or scheme path is refused", { skip }, () => {
  const html = dump("data=" + encodeURIComponent("http://example.invalid/x.js"));
  ready(html);
  assert.ok(html.includes("Invalid data path"));
});

