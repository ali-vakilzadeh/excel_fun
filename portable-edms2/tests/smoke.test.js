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


// ---- register ---------------------------------------------------------------------
function regCount(html) {
  const m = /id="reg-count"[^>]*data-count="(\d+)"/.exec(html) || /data-count="(\d+)"[^>]*id="reg-count"/.exec(html);
  assert.ok(m, "no register count in the page");
  return Number(m[1]);
}

test("smoke: register groups by two fields and shows the total", { skip }, () => {
  const html = dump(SAMPLE + "&tab=register&group=cf01,cf03");
  ready(html);
  assert.ok(html.includes('class="grp-row"'), "group rows rendered");
  assert.ok(html.includes("200 documents"));
  assert.equal(regCount(html), 200);
  assert.equal((html.match(/class="doc-row"/g) || []).length, 200, "groups under 500 rows start expanded");
});

test("smoke: a URL filter gives the same count as EDMS.query in Node", { skip }, () => {
  const html = dump(SAMPLE + "&tab=register&filter=cf01:eq:100");
  ready(html);
  const E = load(["core/ns.js", "core/model.js", "core/status.js", "core/query.js"]);
  const db = sampleDb();
  const want = E.query.filter(E.query.rows(db, E.util.today()), [{ key: "cf01", op: "eq", value: "100" }]).length;
  assert.ok(want > 0 && want < 200);
  assert.equal(regCount(html), want);
  assert.equal((html.match(/class="doc-row"/g) || []).length, want);
});

// ---- document panel -------------------------------------------------------------------
test("smoke: ?doc= opens the panel with every history entry of that document", { skip }, () => {
  const db = sampleDb();
  // Count straight from the data: revisions, transmittal items, comment and reply sheets.
  const count = (d) => db.revisions.filter((r) => r.docId === d.id).length +
    db.transmittals.reduce((n, t) => n + (t.items || []).filter((it) => it.docId === d.id).length, 0) +
    db.commentSheets.filter((c) => c.docId === d.id).length + db.replySheets.filter((c) => c.docId === d.id).length;
  const doc = db.documents.slice().sort((a, b) => count(b) - count(a))[0];
  const want = count(doc);
  assert.ok(want > 5);
  const html = dump(SAMPLE + "&doc=" + encodeURIComponent(doc.docNo));
  ready(html);
  const m = /<ol class="timeline" data-count="(\d+)"/.exec(html);
  assert.ok(m, "timeline rendered");
  assert.equal(Number(m[1]), want);
  assert.equal((html.match(/class="tl-event[^"]*" data-type=/g) || []).length, want);
  assert.ok(html.includes("<h2>" + doc.docNo + "</h2>"));
});

// ---- transmittals, sheets -------------------------------------------------------------
function countAttr(html, id) {
  const m = new RegExp('id="' + id + '"[^>]*data-count="([0-9]+)"').exec(html) || new RegExp('data-count="([0-9]+)"[^>]*id="' + id + '"').exec(html);
  assert.ok(m, "no #" + id + " count in the page");
  return Number(m[1]);
}

test("smoke: the transmittals tab lists every transmittal of the sample", { skip }, () => {
  const html = dump(SAMPLE + "&tab=transmittals");
  ready(html);
  const want = sampleDb().transmittals.length;
  assert.ok(want > 100);
  assert.equal(countAttr(html, "tr-count"), want);
  assert.equal((html.match(/class="doc-row tr-row"/g) || []).length, want);
  assert.ok(html.includes(want + " transmittals"));
});

test("smoke: the sheets tab counts every comment and reply sheet of the sample", { skip }, () => {
  const html = dump(SAMPLE + "&tab=sheets");
  ready(html);
  const db = sampleDb();
  assert.ok(db.commentSheets.length > 100 && db.replySheets.length > 10);
  assert.equal(countAttr(html, "crs-count"), db.commentSheets.length);
  assert.equal(countAttr(html, "rpl-count"), db.replySheets.length);
  assert.equal((html.match(/class="doc-row sheet-row crs-row"/g) || []).length, db.commentSheets.length);
});

test("smoke: edit-only tabs (import, settings) are hidden in read mode; ?tab=import falls back to the register", { skip }, () => {
  const html = dump(SAMPLE + "&tab=import");
  ready(html);
  assert.ok(!html.includes('id="tab-import"'), "no Import tab in read mode");
  assert.ok(!html.includes('id="tab-settings"'), "no Settings tab in read mode");
  assert.ok(html.includes('id="tab-sheets"') && html.includes('id="tab-transmittals"'));
  assert.equal(regCount(html), 200);
});

// ---- WP6: the demo (a data file other than data/data.js) is view-only ----------------------
test("smoke: with ?data= another file (the demo), there is no Edit button and the badge names the file", { skip }, () => {
  const html = dump(SAMPLE);
  ready(html);
  assert.ok(!html.includes('id="btn-edit"'), "no Edit button: Edit always opens data/data.js, not the file on screen");
  assert.ok(!html.includes('id="btn-done"') && !html.includes('id="btn-save"'), "no edit-mode buttons in read mode");
  assert.ok(html.includes('id="btn-reload"'));
  assert.ok(html.includes("Read-only – viewing tests/fixtures/sample-data.js"));
});

test("smoke: the project's own data/data.js has the Edit button", { skip }, () => {
  const html = dump("");
  ready(html);
  assert.ok(html.includes('id="btn-edit"'));
});

test("smoke: demo.html opens the demo project read-only", { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edms-demo-"));
  try {
    const r = spawnSync(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", "--user-data-dir=" + dir,
      "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(path.join(__dirname, "..", "demo.html")).href],
      { encoding: "utf8", timeout: 90000, windowsHide: true });
    const html = r.stdout || "";
    ready(html);
    assert.ok(html.includes("Sample Gas Plant Expansion"), "demo project loaded");
    assert.ok(html.includes("Read-only – viewing demo/demo-data.js"));
    assert.ok(!html.includes('id="btn-edit"'));
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* Chrome may still hold a file */ }
  }
});
