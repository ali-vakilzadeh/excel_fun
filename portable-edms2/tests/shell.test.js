// ui/shell.js: which tabs each role sees, and the role labels in the header.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "ui/dom.js", "ui/shell.js", "ui/register.js", "ui/transmittals.js", "ui/sheets.js",
  "ui/import-view.js", "ui/settings.js"];

function tabsFor(E, role, mdlImportedAt) {
  E.app = { state: { user: role ? { username: "u", role } : null, db: { settings: { mdlImportedAt: mdlImportedAt || null } } } };
  return plain(E.ui.shell.visibleTabs());
}

test("shell: tabs per role; Import only for the DCC and only until the MDL is imported", () => {
  const E = load(FILES);
  assert.deepStrictEqual(tabsFor(E, "dcc"), ["dashboard", "register", "transmittals", "sheets", "import", "settings"]);
  assert.deepStrictEqual(tabsFor(E, "dcc", "2026-12-01"), ["dashboard", "register", "transmittals", "sheets", "settings"]);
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
