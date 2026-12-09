// Admin tab: the pure helpers (progress map form, user name and PIN checks, party choices).
// The routes are tested in server-users.test.js; rendering in the browser (e2e-dcc.test.js).
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "ui/dom.js", "ui/admin.js"];

function world() {
  const E = load(FILES);
  const db = E.model.createEmptyDb("P");
  E.model.add(db, "parties", { name: "Vendor 1", kind: "originator", code: "V1" });
  return { E, db, A: E.ui.admin };
}

test("admin.progressRows: not issued, the issue purposes, the final statuses, then AB-FB, with their %", () => {
  const { db, A } = world();
  const rows = plain(A.progressRows(db));
  const codes = rows.map((r) => r.code);
  assert.equal(codes[0], "NOT_ISSUED");
  assert.equal(codes[codes.length - 1], "AB_FB");
  db.settings.lists.issuePurpose.forEach((c) => assert.ok(codes.indexOf(c) > 0, c));
  db.settings.lists.finalStatus.forEach((c) => assert.ok(codes.indexOf(c) > 0, c));
  assert.equal(new Set(codes).size, codes.length, "no stage twice");
  assert.equal(rows.filter((r) => r.code === "IFR")[0].pct, 30);
  assert.ok(rows.every((r) => typeof r.label === "string" && r.label.length > 0));
});

test("admin.parseProgress: whole numbers 0 to 100; 101, 'x', blanks and fractions get a message", () => {
  const { A } = world();
  const ok = plain(A.parseProgress({ IFR: " 35 ", AB_FB: "100", NOT_ISSUED: "0" }));
  assert.deepStrictEqual(ok, { map: { IFR: 35, AB_FB: 100, NOT_ISSUED: 0 }, errors: {} });
  const bad = plain(A.parseProgress({ IFR: "101", IFA: "x", IFI: "", AFD: "12.5", AFC: "-1", AFP: "50" }));
  assert.deepStrictEqual(Object.keys(bad.errors).sort(), ["AFC", "AFD", "IFA", "IFI", "IFR"]);
  assert.ok(Object.values(bad.errors).every((m) => /0 to 100/.test(m)));
  assert.deepStrictEqual(bad.map, { AFP: 50 });
});

test("admin.checkUsername: trimmed and lower-cased, 2 to 30 of a-z 0-9 . _ -", () => {
  const { A } = world();
  assert.equal(A.checkUsername("  Acme.Ltd_2 "), "acme.ltd_2");
  for (const bad of ["a", "", "has space", "x".repeat(31), "semi;colon", "émile"]) {
    let e = null; try { A.checkUsername(bad); } catch (x) { e = x; }
    assert.ok(e, bad);
    assert.equal(e.code, "BAD_USERNAME", bad);
  }
});

test("admin.checkPin: exactly 4 digits", () => {
  const { A } = world();
  assert.equal(A.checkPin(" 0420 "), "0420");
  for (const bad of ["123", "12345", "12a4", ""]) assert.throws(() => A.checkPin(bad), (e) => e.code === "BAD_PIN", bad);
});

test("admin.partyChoices: vendors pick an originator company (not a reviewer's); other roles get theirs or none", () => {
  const { db, A } = world();
  const vend = plain(A.partyChoices(db, "vendor"));
  assert.ok(vend.length >= 1);
  assert.ok(vend.every((p) => p.kind === "originator"));
  assert.ok(!vend.some((p) => p.id === db.settings.reviewers.A.partyId || p.id === db.settings.reviewers.B.partyId));
  assert.deepStrictEqual(plain(A.partyChoices(db, "agent")).map((p) => p.id), [db.settings.reviewers.A.partyId]);
  assert.deepStrictEqual(plain(A.partyChoices(db, "client")).map((p) => p.id), [db.settings.reviewers.B.partyId]);
  assert.deepStrictEqual(plain(A.partyChoices(db, "dcc")).map((p) => p.kind), ["controller"]);
  assert.deepStrictEqual(plain(A.partyChoices(db, "viewer")), []);
  assert.deepStrictEqual(plain(A.partyChoices(db, "sysadmin")), []);
});

test("admin.restoreWarning names the snapshot's date and what is kept; snapshotLabel names the kind", () => {
  const { A } = world();
  assert.equal(A.restoreWarning({ name: "edms-20261207.json", takenAt: "2026-12-07T23:00:04", kind: "daily" }),
    "Everything entered after 2026-12-07 23:00 will be lost. Users, PINs and the activity log are kept.");
  assert.equal(A.snapshotLabel({ kind: "daily" }), "Daily");
  assert.equal(A.snapshotLabel({ kind: "before-restore" }), "Before a restore");
  assert.equal(A.snapshotLabel({ kind: "before-import" }), "Before the MDR migration");
});

test("admin.activityQuery: trimmed filters in a fixed order, blanks left out, values encoded, then page and perPage", () => {
  const { A } = world();
  assert.equal(A.activityQuery({ username: " dcc ", action: "", from: "2026-12-01", to: "" }, 2, 50),
    "from=2026-12-01&username=dcc&page=2&perPage=50");
  assert.equal(A.activityQuery({ username: "a&b c", action: "login_failed", from: "", to: "2026-12-08" }, 1, 500),
    "to=2026-12-08&username=a%26b%20c&action=login_failed&page=1&perPage=500");
  assert.equal(A.activityQuery({}, 1, 50), "page=1&perPage=50");
});
