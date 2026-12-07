// ui/dashboard.js: the 'My dashboard' sections per role (pure builders) and the landing tab.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js", "core/roles.js",
  "core/scope.js", "ui/dom.js", "ui/shell.js", "ui/register.js", "ui/doc-panel.js", "ui/transmittals.js", "ui/sheets.js",
  "ui/import-view.js", "ui/settings.js", "ui/dashboard.js", "ui/compose.js", "ui/additions.js"];

const ASOF = "2026-02-10";
const U = {
  vendor1: { id: "u6", username: "vendor1", role: "vendor", partyId: "p_V1", previousLoginAt: null },
  dcc: { id: "u1", username: "dcc1", role: "dcc", partyId: "p_CTRL" },
  viewer: { id: "u2", username: "viewer", role: "viewer", partyId: "" }
};

// Vendor 1 has one document in each place; vendor 2 has one waiting document that must never show.
//   V1-001 under review (A and B)        V1-002 with the controller
//   V1-003 revise (A CM, B RJ; forwarded 02-06)   V1-004 not issued since 01-01
//   V1-005 not issued since 02-01        V1-006 closed (A and B approved)
//   V1-007 with the controller after A's CM was forwarded on 01-16 (B never had it)
function fixture() {
  const E = load(FILES);
  const M = E.model, A = E.actions;
  const db = M.createEmptyDb("P");
  M.add(db, "parties", { id: "p_V1", name: "Alpha Vendor", kind: "originator", code: "V1" });
  M.add(db, "parties", { id: "p_V2", name: "QQV2 Vendor Two", kind: "originator", code: "QQV2CO" });
  const doc = (no, createdAt, ven) => M.add(db, "documents", { docNo: no, title: "Title " + no, targetFinal: "AFC", originatorId: ven || "p_V1", createdAt: createdAt || "2026-01-01" });
  const recv = (d, date) => A.receiveFromOriginator(db, { date, fromId: d.originatorId, items: [{ docId: d.id, rev: "A", purpose: "IFR" }] }).revisions[0];
  const send = (d, r, reviewers, date) => A.sendToReviewers(db, { reviewers, date, items: [{ docId: d.id, revId: r.id }] });
  const ret = (d, r, reviewer, result, date) => A.receiveFromReviewer(db, { reviewer, date, items: [{ docId: d.id, revId: r.id, result }] }).commentSheets[0];
  const fwd = (d, r, crsList, date) => {
    const tr = A.forwardToOriginator(db, { date, toId: d.originatorId, items: [{ docId: d.id, revId: r.id }] });
    crsList.forEach((c) => M.update(db, "commentSheets", c.id, { forwardedTrId: tr.id }));
    return tr;
  };

  const d1 = doc("V1-001"), d2 = doc("V1-002"), d3 = doc("V1-003"), d4 = doc("V1-004", "2026-01-01");
  const d5 = doc("V1-005", "2026-02-01"), d6 = doc("V1-006"), d7 = doc("V1-007");
  const v2 = doc("QQV2-001", "2025-06-01", "p_V2");

  const r1 = recv(d1, "2026-02-01"); send(d1, r1, ["A", "B"], "2026-02-03");
  recv(d2, "2026-02-02");
  const r3 = recv(d3, "2026-02-01"); send(d3, r3, ["A", "B"], "2026-02-03");
  const c3a = ret(d3, r3, "A", "CM", "2026-02-05"), c3b = ret(d3, r3, "B", "RJ", "2026-02-05");
  fwd(d3, r3, [c3a, c3b], "2026-02-06");
  const r6 = recv(d6, "2026-01-05"); send(d6, r6, ["A", "B"], "2026-01-06");
  ret(d6, r6, "A", "AP", "2026-01-08"); ret(d6, r6, "B", "AP", "2026-01-08");
  const r7 = recv(d7, "2026-01-10"); send(d7, r7, ["A"], "2026-01-12");
  const c7 = ret(d7, r7, "A", "CM", "2026-01-15"); fwd(d7, r7, [c7], "2026-01-16");

  M.add(db, "additionRequests", { number: "AR-0001", date: "2026-02-08", partyId: "p_V2", requestedBy: "vendor2",
    fields: { docNo: "QQV2-NEW-1", title: "QQV2 new doc" }, reason: "QQV2 reason", state: "pending", decision: null });
  M.add(db, "additionRequests", { number: "AR-0002", date: "2026-02-07", partyId: "p_V1", requestedBy: "vendor1",
    fields: { docNo: "V1-NEW-1", title: "V1 new doc" }, reason: "missing", state: "pending", decision: null });
  M.add(db, "additionRequests", { number: "AR-0003", date: "2026-02-09", partyId: "p_V1", requestedBy: "vendor1",
    fields: { docNo: "V1-NEW-2", title: "Another" }, reason: "x", state: "rejected", decision: { by: "dcc1", date: "2026-02-09", reason: "Not in scope" } });
  return { E, M, db, d1, d2, d3, d4, d5, d6, d7, v2, c3a, c3b, c7 };
}

function sec(list, id) {
  const s = list.find((x) => x.id === id);
  assert.ok(s, "section " + id + " in " + list.map((x) => x.id));
  return s;
}

test("vendor sections: the four sections in order", () => {
  const { E, db } = fixture();
  const v = E.scope.forUser(db, U.vendor1);
  const list = plain(E.ui.dashboard.sections(v, U.vendor1, ASOF));
  assert.deepStrictEqual(list.map((s) => s.id), ["ball", "crs", "submissions", "additions"]);
  assert.deepStrictEqual(list.map((s) => s.title), ["Ball in my court", "Comment sheets for me", "My submissions", "My addition requests"]);
  list.forEach((s) => assert.equal(s.count, s.rows.length, s.id));
});

test("vendor ball in my court: own documents with the originator (not issued and revise), most days waiting first", () => {
  const { E, db, d3, d4, d5 } = fixture();
  const v = E.scope.forUser(db, U.vendor1);
  const ball = plain(sec(E.ui.dashboard.sections(v, U.vendor1, ASOF), "ball"));
  assert.deepStrictEqual(ball.rows.map((r) => r.docNo), ["V1-004", "V1-005", "V1-003"]);
  assert.deepStrictEqual(ball.rows.map((r) => r.days), [40, 9, 5]);
  assert.deepStrictEqual(ball.rows.map((r) => r.docId), [d4.id, d5.id, d3.id]);
  assert.deepStrictEqual(ball.rows.map((r) => r.state), ["Awaiting originator", "Awaiting originator", "Revise" + E.ui.dashboard.DASH + "CM/RJ"]);
  assert.equal(ball.rows[0].title, "Title V1-004");
  assert.equal(ball.rows[2].since, "2026-02-05");
  // Under review, with the controller and closed documents are not with the vendor.
  ["V1-001", "V1-002", "V1-006", "V1-007"].forEach((no) => assert.ok(!ball.rows.some((r) => r.docNo === no), no));
});

test("vendor sections filter by the user's party even when the db holds everything", () => {
  const { E, db } = fixture();
  const full = plain(E.ui.dashboard.sections(db, U.vendor1, ASOF));
  const json = JSON.stringify(full);
  assert.equal(json.includes("QQV2"), false, "nothing of vendor 2: " + json);
  assert.deepStrictEqual(sec(full, "ball").rows.map((r) => r.docNo), ["V1-004", "V1-005", "V1-003"]);
});

test("vendor comment sheets: forwarded on or after the previous login's date are new; null marks all new", () => {
  const { E, db, c3a, c3b, c7 } = fixture();
  const v = E.scope.forUser(db, U.vendor1);
  const at = (prev) => plain(sec(E.ui.dashboard.sections(v, Object.assign({}, U.vendor1, { previousLoginAt: prev }), ASOF), "crs"));

  const s = at("2026-02-06 07:15:00.000Z");
  assert.deepStrictEqual(s.rows.map((r) => r.id).sort(), [c3a.id, c3b.id, c7.id].sort());
  const byId = Object.fromEntries(s.rows.map((r) => [r.id, r]));
  assert.equal(byId[c3a.id].isNew, true, "forwarded on the day of the previous login");
  assert.equal(byId[c3b.id].isNew, true);
  assert.equal(byId[c7.id].isNew, false, "forwarded before the previous login");
  assert.equal(s.newCount, 2);
  assert.deepStrictEqual(s.rows.map((r) => r.docNo), ["V1-003", "V1-003", "V1-007"], "newest forwarded first");
  assert.deepStrictEqual([byId[c3a.id].reviewer, byId[c3a.id].result, byId[c3a.id].rev, byId[c3a.id].forwardedOn], ["A", "CM", "A", "2026-02-06"]);
  assert.equal(byId[c3b.id].result, "RJ");

  const later = at("2026-02-07 09:00:00.000Z");
  assert.equal(later.newCount, 0);
  assert.ok(later.rows.every((r) => r.isNew === false));

  const first = at(null);
  assert.equal(first.newCount, 3);
  assert.ok(first.rows.every((r) => r.isNew === true));
});

test("vendor submissions and addition requests: own only, newest first, with state and reason", () => {
  const { E, db } = fixture();
  const v = E.scope.forUser(db, U.vendor1);
  const list = plain(E.ui.dashboard.sections(v, U.vendor1, ASOF));
  const subs = sec(list, "submissions");
  assert.equal(subs.count, 5, "one TR-IN per V1 receive");
  const dates = subs.rows.map((r) => r.date);
  assert.deepStrictEqual(dates, dates.slice().sort().reverse());
  assert.ok(subs.rows.every((r) => /^TR-IN-/.test(r.number) && r.docs === 1));
  assert.equal(subs.rows.find((r) => r.date === "2026-02-02").state, "With controller");

  const ar = sec(list, "additions");
  assert.deepStrictEqual(ar.rows.map((r) => [r.number, r.docNo, r.title, r.state, r.reason]), [
    ["AR-0003", "V1-NEW-2", "Another", "rejected", "Not in scope"],
    ["AR-0002", "V1-NEW-1", "V1 new doc", "pending", ""]
  ]);
});

test("dashboard tab: 'My dashboard', first; vendors land on it, the DCC and viewer stay on the register until WP6", () => {
  const { E } = fixture();
  const sh = E.ui.shell;
  const as = (user) => { E.app = { state: { user, db: { settings: { mdlImportedAt: "2026-01-01" } } } }; };
  as(U.vendor1);
  assert.deepStrictEqual(plain(sh.visibleTabs()), ["dashboard", "register"]);
  assert.equal(sh.tabLabel("dashboard"), "My dashboard");
  assert.equal(sh.defaultTab(), "dashboard");
  as(U.dcc);
  assert.equal(sh.defaultTab(), "register");
  as(U.viewer);
  assert.equal(sh.defaultTab(), "register");
  assert.deepStrictEqual(plain(E.ui.dashboard.sections(E.model.createEmptyDb("P"), U.dcc, ASOF)), []);
});
