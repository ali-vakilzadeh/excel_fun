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

test("version: EDMS.appVersion is 1.1 Zoha, and text is major.minor", () => {
  const E = load(["core/version.js", ...FILES]);
  assert.deepStrictEqual(plain(E.appVersion), { major: 1, minor: 1, codename: "Zoha", text: "1.1" });
  assert.equal(E.appVersion.text, E.appVersion.major + "." + E.appVersion.minor);
});

test("shell: every role gets an About button before Log out; aboutText names Zoha, the version and the project", () => {
  const E = load(["core/version.js", ...FILES]);
  for (const role of ["dcc", "vendor", "agent", "client", "viewer", "sysadmin"]) {
    const ids = plain(E.ui.shell.headerButtons({ user: { username: "u", role } })).map((b) => b.id);
    const about = ids.indexOf("btn-about");
    assert.ok(about >= 0, role + " has About");
    assert.equal(about, ids.indexOf("btn-logout") - 1, role + ": About sits just before Log out");
    assert.equal(plain(E.ui.shell.headerButtons({ user: { username: "u", role } }))[about].label, "About");
  }
  assert.deepStrictEqual(plain(E.ui.shell.headerButtons({ user: null })), [], "no buttons before login");
  assert.deepStrictEqual(plain(E.ui.shell.aboutText(E.appVersion, "Gas Plant 2")),
    ["PortableEDMS Zoha - version 1.1", "Project: Gas Plant 2"]);
  assert.deepStrictEqual(plain(E.ui.shell.aboutText(E.appVersion, "")),
    ["PortableEDMS Zoha - version 1.1", "Project: Untitled project"]);
});
