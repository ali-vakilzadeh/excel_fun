// ui/shell.js: which tabs each role sees, and the role labels in the header.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "ui/dom.js", "ui/shell.js", "ui/register.js", "ui/transmittals.js", "ui/sheets.js",
  "ui/import-view.js", "ui/settings.js"];

function tabsFor(E, role, mdlImportedAt, extra) {
  const db = Object.assign({ settings: { mdlImportedAt: mdlImportedAt || null, mdrImportedAt: null }, revisions: [], transmittals: [] }, extra);
  E.app = { state: { user: role ? { username: "u", role } : null, db } };
  return plain(E.ui.shell.visibleTabs());
}

test("shell: tabs per role; Import only for the DCC and only while an import mode is left", () => {
  const E = load(FILES);
  const ALL = ["dashboard", "register", "transmittals", "sheets", "import", "settings"];
  const NO_IMPORT = ["dashboard", "register", "transmittals", "sheets", "settings"];
  assert.deepStrictEqual(tabsFor(E, "dcc"), ALL);
  assert.deepStrictEqual(tabsFor(E, "dcc", "2026-12-01"), ALL, "MDL imported, no history yet: the MDR migration is still offered");
  assert.deepStrictEqual(tabsFor(E, "dcc", "2026-12-01", { revisions: [{ id: "r1" }] }), NO_IMPORT);
  assert.deepStrictEqual(tabsFor(E, "dcc", "2026-12-01", { transmittals: [{ id: "t1" }] }), NO_IMPORT);
  for (const r of ["agent", "client", "viewer", "sysadmin"]) {
    assert.deepStrictEqual(tabsFor(E, r), ["dashboard", "register", "transmittals", "sheets"], r);
  }
  assert.deepStrictEqual(tabsFor(E, "vendor"), ["dashboard", "register"]);
  assert.deepStrictEqual(tabsFor(E, null), [], "no tabs before login");
});

test("shell: role labels for the header", () => {
  const E = load(FILES);
  assert.equal(E.ui.shell.roleLabel("dcc"), "Document controller");
  assert.equal(E.ui.shell.roleLabel("sysadmin"), "Sys admin");
  assert.equal(E.ui.shell.roleLabel("agent"), "Review agent");
});
