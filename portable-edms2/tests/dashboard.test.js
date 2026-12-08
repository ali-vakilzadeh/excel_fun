// ui/dashboard.js: the 'My dashboard' sections per role (pure builders) and the landing tab.
const { test } = require("node:test");
const assert = require("node:assert");
const { load, plain } = require("./helpers/load");

const FILES = ["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js", "core/roles.js",
  "core/scope.js", "core/progress.js", "ui/dom.js", "ui/shell.js", "ui/register.js", "ui/doc-panel.js", "ui/transmittals.js", "ui/sheets.js",
  "ui/import-view.js", "ui/settings.js", "ui/progress-view.js", "ui/dashboard.js", "ui/compose.js", "ui/additions.js", "core/ops.js"];

const ASOF = "2026-02-10";
const U = {
  vendor1: { id: "u6", username: "vendor1", role: "vendor", partyId: "p_V1", previousLoginAt: null },
  dcc: { id: "u1", username: "dcc1", role: "dcc", partyId: "p_CTRL" },
  viewer: { id: "u2", username: "viewer", role: "viewer", partyId: "" },
  agent: { id: "u3", username: "agent1", role: "agent", partyId: "p_A", previousLoginAt: null },
  client: { id: "u4", username: "client1", role: "client", partyId: "p_B", previousLoginAt: null }
};

// Vendor 1 has one document in each place; vendor 2 has one waiting document that must never show.
//   V1-001 under review (A and B)        V1-002 with the controller
//   V1-003 revise (A CM, B RJ; forwarded 02-06)   V1-004 not issued since 01-01
//   V1-005 not issued since 02-01        V1-006 closed (A and B approved)
//   V1-007 with the controller after A's CM was forwarded on 01-16 (B never had it)
//   V1-008 under review with A only (sent 02-08)
// The review agent (p_A) originates A-001 (sent to A and B on 02-04: only B reviews it) and
// A-002 (not issued since 01-20).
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
  const c6a = ret(d6, r6, "A", "AP", "2026-01-08"), c6b = ret(d6, r6, "B", "AP", "2026-01-08");
  const r7 = recv(d7, "2026-01-10"); send(d7, r7, ["A"], "2026-01-12");
  const c7 = ret(d7, r7, "A", "CM", "2026-01-15"); fwd(d7, r7, [c7], "2026-01-16");
  const d8 = doc("V1-008"), r8 = recv(d8, "2026-02-07"); send(d8, r8, ["A"], "2026-02-08");
  const a1 = doc("A-001", "2026-01-01", "p_A"), ra1 = recv(a1, "2026-02-02"); send(a1, ra1, ["A", "B"], "2026-02-04");
  const a2 = doc("A-002", "2026-01-20", "p_A");

  M.add(db, "additionRequests", { number: "AR-0001", date: "2026-02-08", partyId: "p_V2", requestedBy: "vendor2",
    fields: { docNo: "QQV2-NEW-1", title: "QQV2 new doc" }, reason: "QQV2 reason", state: "pending", decision: null });
  M.add(db, "additionRequests", { number: "AR-0002", date: "2026-02-07", partyId: "p_V1", requestedBy: "vendor1",
    fields: { docNo: "V1-NEW-1", title: "V1 new doc" }, reason: "missing", state: "pending", decision: null });
  M.add(db, "additionRequests", { number: "AR-0003", date: "2026-02-09", partyId: "p_V1", requestedBy: "vendor1",
    fields: { docNo: "V1-NEW-2", title: "Another" }, reason: "x", state: "rejected", decision: { by: "dcc1", date: "2026-02-09", reason: "Not in scope" } });
  M.add(db, "additionRequests", { number: "AR-0004", date: "2026-02-09", partyId: "p_A", requestedBy: "agent1",
    fields: { docNo: "A-NEW-1", title: "Agent doc" }, reason: "y", state: "pending", decision: null });
  return { E, M, db, d1, d2, d3, d4, d5, d6, d7, d8, v2, a1, a2, c3a, c3b, c6a, c6b, c7 };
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
  assert.equal(json.includes("A-00"), false, "nothing of the agent's own documents: " + json);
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
  assert.equal(subs.count, 6, "one TR-IN per V1 receive");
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

test("dashboard tab: 'My dashboard', first; vendors, reviewers and the DCC land on it", () => {
  const { E } = fixture();
  const sh = E.ui.shell;
  const as = (user) => { E.app = { state: { user, db: { settings: { mdlImportedAt: "2026-01-01" } } } }; };
  as(U.vendor1);
  assert.deepStrictEqual(plain(sh.visibleTabs()), ["dashboard", "register"]);
  assert.equal(sh.tabLabel("dashboard"), "My dashboard");
  assert.equal(sh.defaultTab(), "dashboard");
  as(U.agent);
  assert.equal(sh.defaultTab(), "dashboard");
  as(U.client);
  assert.equal(sh.defaultTab(), "dashboard");
  as(U.dcc);
  assert.equal(sh.defaultTab(), "dashboard");
});

test("client: ball in my court lists the documents pending with B only, most days waiting first; recently returned are B's sheets", () => {
  const { E, db, d1, a1, c3b, c6b } = fixture();
  const list = plain(E.ui.dashboard.sections(db, U.client, ASOF));
  assert.deepStrictEqual(list.map((s) => [s.id, s.title]), [["review", "Ball in my court"], ["returned", "Recently returned"]]);
  const ball = sec(list, "review");
  // V1-001 (A and B, 02-03) and A-001 (02-04); V1-008 is with A only; V1-007 never went to B.
  assert.deepStrictEqual(ball.rows.map((r) => [r.docNo, r.rev, r.sentDate, r.days]), [["V1-001", "A", "2026-02-03", 7], ["A-001", "A", "2026-02-04", 6]]);
  assert.deepStrictEqual(ball.rows.map((r) => r.docId), [d1.id, a1.id]);
  assert.deepStrictEqual(ball.rows.map((r) => r.originator), ["Alpha Vendor", "Review agent"]);
  assert.ok(ball.rows.every((r) => r.revId && /^TR-OUT-/.test(r.trNumber)), JSON.stringify(ball.rows));
  const back = sec(list, "returned");
  assert.deepStrictEqual(back.rows.map((r) => r.id), [c3b.id, c6b.id], "newest first");
  assert.deepStrictEqual(back.rows.map((r) => [r.docNo, r.rev, r.result, r.date, r.forwardedOn]), [["V1-003", "A", "RJ", "2026-02-05", "2026-02-06"], ["V1-006", "A", "AP", "2026-01-08", null]]);
});

test("agent: reviews vendor documents pending with A (not its own), and has a 'My own documents' group like a vendor's", () => {
  const { E, db, c3a, c7, c6a } = fixture();
  const list = plain(E.ui.dashboard.sections(db, U.agent, ASOF));
  assert.deepStrictEqual(list.map((s) => [s.id, s.group]), [
    ["review", "My reviews"], ["returned", "My reviews"],
    ["ball", "My own documents"], ["crs", "My own documents"], ["submissions", "My own documents"], ["additions", "My own documents"]
  ]);
  assert.deepStrictEqual(sec(list, "review").rows.map((r) => [r.docNo, r.days]), [["V1-001", 7], ["V1-008", 2]]);
  assert.ok(!JSON.stringify(sec(list, "review")).includes("A-001"), "its own document is not reviewed by it");
  assert.deepStrictEqual(sec(list, "returned").rows.map((r) => r.id), [c3a.id, c7.id, c6a.id]);
  // The own-document sections hold the agent's documents only.
  assert.deepStrictEqual(sec(list, "ball").rows.map((r) => r.docNo), ["A-002"]);
  assert.deepStrictEqual(sec(list, "submissions").rows.map((r) => r.docNos), [["A-001"]]);
  assert.deepStrictEqual(sec(list, "additions").rows.map((r) => r.number), ["AR-0004"]);
  assert.deepStrictEqual(sec(list, "crs").rows, []);
});

test("reviewer: recently returned keeps the last 20 sheets; a reviewer user not linked to a slot has no review sections", () => {
  const { E, M, db, c3b } = fixture();
  for (let i = 1; i <= 25; i++) {
    M.add(db, "commentSheets", { number: "CRS-9" + String(i).padStart(3, "0"), docId: c3b.docId, revId: c3b.revId, reviewer: "B", date: "2025-12-" + String(i).padStart(2, "0"), result: "CM", file: null, forwardedTrId: null });
  }
  const back = plain(sec(E.ui.dashboard.sections(db, U.client, ASOF), "returned"));
  assert.equal(back.count, 20);
  assert.equal(back.rows.length, 20);
  assert.equal(back.rows[0].date, "2026-02-05");
  const stray = Object.assign({}, U.client, { partyId: "p_V2" });
  assert.deepStrictEqual(plain(E.ui.dashboard.sections(db, stray, ASOF)), []);
});

// ---- DCC (WP6) -----------------------------------------------------------------------------
// In the fixture: V1-002 came in on 02-02 and waits for the controller; V1-007 waits for it
// after A answered (B never had it); A's AP on V1-006 (c6a) and B's (c6b) were never forwarded.
const DCC_IDS = ["vendors", "agentCrs", "clientCrs", "requests"];

test("dcc sections: From vendors, From review agent, From client, Addition requests, in order", () => {
  const { E, db } = fixture();
  const list = plain(E.ui.dashboard.sections(db, U.dcc, ASOF));
  assert.deepStrictEqual(list.map((s) => [s.id, s.title]), [["vendors", "From vendors"], ["agentCrs", "From review agent"],
    ["clientCrs", "From client"], ["requests", "Addition requests"]]);
  assert.deepStrictEqual(list.map((s) => s.id), DCC_IDS);
});

test("dcc From vendors: incoming TRs with a document waiting for the controller, newest first, dropped once forwarded", () => {
  const { E, db, d2, d7 } = fixture();
  let s = sec(plain(E.ui.dashboard.sections(db, U.dcc, ASOF)), "vendors");
  assert.deepStrictEqual(s.rows.map((r) => r.items.map((it) => it.docNo)), [["V1-002"], ["V1-007"]]);
  const r2 = s.rows[0];
  assert.deepStrictEqual([r2.date, r2.days, r2.from, /^TR-IN-/.test(r2.number)], ["2026-02-02", 8, "Alpha Vendor", true]);
  // Both reviewers for V1-002; only B for V1-007 (A already had it).
  assert.deepStrictEqual(r2.items[0].reviewers, ["A", "B"]);
  assert.deepStrictEqual(s.rows[1].items[0].reviewers, ["B"]);
  E.ops.run(db, U.dcc, "forwardToReviewers", { reviewers: ["A", "B"], items: [{ docId: d2.id, revId: r2.items[0].revId }] }, { today: ASOF });
  s = sec(plain(E.ui.dashboard.sections(db, U.dcc, ASOF)), "vendors");
  assert.deepStrictEqual(s.rows.map((r) => r.items[0].docNo), ["V1-007"]);
  assert.equal(d7.docNo, "V1-007");
});

test("dcc forwarding: defaults exclude A for an agent-originated document; the plan splits by reviewer set and the ops accept it", () => {
  const { E, M, db, a2, d2 } = fixture();
  // One transmittal from the review agent could only carry its own documents; put an agent
  // document and a vendor document in the same plan as the DCC may tick both rows.
  const ra2 = E.actions.receiveFromOriginator(db, { date: "2026-02-09", fromId: "p_A", items: [{ docId: a2.id, rev: "A", purpose: "IFR" }] });
  const s = sec(plain(E.ui.dashboard.sections(db, U.dcc, ASOF)), "vendors");
  const agentRow = s.rows.find((r) => r.items[0].docNo === "A-002");
  assert.ok(agentRow, JSON.stringify(s.rows));
  assert.equal(agentRow.from, M.partyName(db, "p_A"));
  assert.deepStrictEqual(agentRow.items[0].reviewers, ["B"]);
  const v2row = s.rows.find((r) => r.items[0].docNo === "V1-002");
  const D = E.ui.dashboard;
  let plan = plain(D.forwardPlan(agentRow.items.concat(v2row.items), ["A", "B"]));
  assert.deepStrictEqual(plan, [
    { reviewers: ["B"], items: [{ docId: a2.id, revId: ra2.revisions[0].id }] },
    { reviewers: ["A", "B"], items: [{ docId: d2.id, revId: v2row.items[0].revId }] }
  ]);
  // Only A chosen: the agent's own document is left out.
  assert.deepStrictEqual(plain(D.forwardPlan(agentRow.items.concat(v2row.items), ["A"])),
    [{ reviewers: ["A"], items: [{ docId: d2.id, revId: v2row.items[0].revId }] }]);
  plan.forEach((p) => E.ops.run(db, U.dcc, "forwardToReviewers", p, { today: ASOF }));
  assert.equal(E.status.of(db, a2.id, ASOF).ball, "B");
  assert.equal(E.status.of(db, d2.id, ASOF).ball, "A+B");
  assert.equal(sec(plain(D.sections(db, U.dcc, ASOF)), "vendors").rows.filter((r) => /^(A-002|V1-002)$/.test(r.items[0].docNo)).length, 0);
});

test("dcc From review agent / From client: unforwarded sheets of that reviewer only, newest first, forwardComments takes them", () => {
  const { E, db, c6a, c6b, d8 } = fixture();
  const r8 = E.status.of(db, d8.id, ASOF).latestRev;
  const c8 = E.actions.receiveFromReviewer(db, { reviewer: "A", date: "2026-02-09", items: [{ docId: d8.id, revId: r8.id, result: "CM" }] }).commentSheets[0];
  let list = plain(E.ui.dashboard.sections(db, U.dcc, ASOF));
  const a = sec(list, "agentCrs"), b = sec(list, "clientCrs");
  assert.deepStrictEqual(a.rows.map((r) => r.id), [c8.id, c6a.id]);
  assert.deepStrictEqual(b.rows.map((r) => r.id), [c6b.id]);
  assert.deepStrictEqual([a.rows[0].docNo, a.rows[0].rev, a.rows[0].result, a.rows[0].date, a.rows[0].days, a.rows[0].originator],
    ["V1-008", "A", "CM", "2026-02-09", 1, "Alpha Vendor"]);
  E.ops.run(db, U.dcc, "forwardComments", { crsIds: [c8.id] }, { today: ASOF });
  list = plain(E.ui.dashboard.sections(db, U.dcc, ASOF));
  assert.deepStrictEqual(sec(list, "agentCrs").rows.map((r) => r.id), [c6a.id]);
});

test("dcc Addition requests: pending ones of every party, newest first, with the requester", () => {
  const { E, db } = fixture();
  const s = sec(plain(E.ui.dashboard.sections(db, U.dcc, ASOF)), "requests");
  assert.deepStrictEqual(s.rows.map((r) => r.number), ["AR-0004", "AR-0001", "AR-0002"]);
  assert.deepStrictEqual([s.rows[1].from, s.rows[1].docNo, s.rows[1].title, s.rows[1].days, s.rows[1].reason],
    ["QQV2 Vendor Two", "QQV2-NEW-1", "QQV2 new doc", 2, "QQV2 reason"]);
});

test("progress panels: the viewer lands on its dashboard (status changes, summary, progress, monthly line); other roles add summary and progress; the system admin has none", () => {
  const { E } = fixture();
  const D = E.ui.dashboard, sh = E.ui.shell;
  assert.deepStrictEqual(plain(D.panels(U.viewer)), ["statusChanges", "summary", "progress", "monthly"]);
  ["dcc", "vendor1", "agent", "client"].forEach((k) => assert.deepStrictEqual(plain(D.panels(U[k])), ["summary", "progress"], k));
  const admin = { id: "u9", username: "admin", role: "sysadmin", partyId: "" };
  assert.deepStrictEqual(plain(D.panels(admin)), []);
  assert.equal(D.hasDashboard(U.viewer), true);
  assert.equal(D.hasDashboard(admin), false);
  E.app = { state: { user: U.viewer, db: { settings: { mdlImportedAt: "2026-01-01" } } } };
  assert.equal(sh.defaultTab(), "dashboard");
});

test("status changes: fetched once per user and db version, never for vendors; a reply redraws only while the panel is still shown", async () => {
  const { E } = fixture();
  const D = E.ui.dashboard;
  const asked = [];
  E.http = { request: (p) => { asked.push(p); return Promise.resolve({ rows: [{ at: "2026-02-01 09:00:00Z", docNo: "V1-001", username: "dcc1", details: { from: "a", to: "b" } }] }); } };
  let shown = true, redraws = 0;
  const container = { querySelector: (sel) => (shown && sel === "[data-section=statusChanges]" ? {} : null) };
  const st = { user: U.viewer, version: 7 };
  await D.loadChanges(container, st, () => redraws++);
  assert.deepStrictEqual(asked, ["/api/edms/status-changes?limit=50"]);
  assert.equal(redraws, 1);
  assert.equal(D.changes().rows.length, 1);
  await D.loadChanges(container, st, () => redraws++);
  assert.equal(asked.length, 1, "same user and version: no second read");
  shown = false;
  await D.loadChanges(container, { user: U.viewer, version: 8 }, () => redraws++);
  assert.equal(asked.length, 2);
  assert.equal(redraws, 1, "another tab is shown: no redraw over it");
  await D.loadChanges(container, { user: U.vendor1, version: 9 }, () => redraws++);
  assert.equal(asked.length, 2, "never for a vendor");
});
