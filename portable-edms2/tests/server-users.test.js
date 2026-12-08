// User administration routes: GET/POST /api/edms/users, PATCH /api/edms/users/{id} (sys admin only).
"use strict";
const assert = require("node:assert");
const { describe, before, after } = require("node:test");
const { startServer, serverTest, hasExe } = require("./helpers/server");

async function activityRows(s, filter) {
  const su = await s.superuserToken();
  const q = "/api/collections/activity/records?perPage=500&sort=-at,-id" + (filter ? "&filter=" + encodeURIComponent(filter) : "");
  const r = await s.api("GET", q, undefined, su);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items;
}

describe("server users", () => {
  let s, admin;
  before(async () => {
    if (!hasExe()) return;
    s = await startServer();
    admin = await s.login("admin1", "0000");
  });
  after(async () => { if (s) await s.stop(); });

  async function users() {
    const r = await s.api("GET", "/api/edms/users", undefined, admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  }
  async function idOf(username) {
    const u = (await users()).filter((x) => x.username === username)[0];
    assert.ok(u, "no user " + username);
    return u.id;
  }
  const patch = async (username, body) => s.api("PATCH", "/api/edms/users/" + (await idOf(username)), body, admin);

  serverTest("GET /api/edms/users lists every account with its fields and no PIN", async () => {
    const list = await users();
    assert.equal(list.length, 12);
    const v3 = list.filter((u) => u.username === "vendor3")[0];
    assert.deepStrictEqual(Object.keys(v3).sort(), ["active", "id", "lastLoginAt", "mustChangePin", "name", "partyId", "role", "username"]);
    assert.equal(v3.role, "vendor");
    assert.equal(v3.partyId, "p_V3");
    assert.equal(v3.active, true);
    assert.equal(v3.mustChangePin, true);
  });

  serverTest("the routes are the sys admin's: 401 without a login, 403 for the DCC", async () => {
    assert.equal((await s.api("GET", "/api/edms/users")).status, 401);
    const dcc = await s.login("dcc1", "0000");
    const id = await idOf("vendor1");
    assert.equal((await s.api("GET", "/api/edms/users", undefined, dcc)).status, 403);
    assert.equal((await s.api("POST", "/api/edms/users", { username: "x1", name: "X", role: "viewer", partyId: "", pin: "1234" }, dcc)).status, 403);
    assert.equal((await s.api("PATCH", "/api/edms/users/" + id, { name: "Hacked" }, dcc)).status, 403);
    assert.equal((await users()).filter((u) => u.username === "vendor1")[0].name, "Vendor 1");
  });

  serverTest("renaming vendor3 to acme: acme logs in, vendor3 no longer does; vendor3 can be reused", async () => {
    const r = await patch("vendor3", { username: " Acme " });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.username, "acme");
    const t = await s.login("acme", "0000");
    const me = await s.api("GET", "/api/edms/me", undefined, t);
    assert.equal(me.body.partyId, "p_V3");
    await assert.rejects(s.login("vendor3", "0000"), (e) => e.response.status === 400);
    const add = await s.api("POST", "/api/edms/users", { username: "vendor3", name: "Vendor 3 again", role: "viewer", partyId: "", pin: "2580" }, admin);
    assert.equal(add.status, 200, JSON.stringify(add.body));
    await s.login("vendor3", "2580");
  });

  serverTest("user names: the pattern and case-insensitive uniqueness are checked; keeping one's own name is fine", async () => {
    for (const bad of ["a", "has space", "x".repeat(31), "semi;colon", ""]) {
      const r = await patch("vendor4", { username: bad });
      assert.equal(r.status, 400, bad);
      assert.equal(r.body.code, "BAD_USERNAME", bad);
    }
    const dup = await patch("vendor4", { username: "DCC1" });
    assert.equal(dup.status, 400);
    assert.equal(dup.body.code, "USERNAME_TAKEN");
    const same = await patch("vendor4", { username: "vendor4", name: "Vendor Four" });
    assert.equal(same.status, 200, JSON.stringify(same.body));
    assert.equal(same.body.name, "Vendor Four");
  });

  serverTest("a PIN set by the sys admin works and makes the user choose a new one", async () => {
    const t0 = await s.login("vendor2", "0000");
    const ch = await s.api("POST", "/api/edms/pin", { old: "0000", pin: "1357" }, t0);
    assert.equal(ch.status, 200);
    const before = (await users()).filter((u) => u.username === "vendor2")[0];
    assert.equal(before.mustChangePin, false);
    const r = await patch("vendor2", { pin: "4821" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.mustChangePin, true);
    await assert.rejects(s.login("vendor2", "1357"), (e) => e.response.status === 400);
    const t = await s.login("vendor2", "4821");
    assert.equal((await s.api("GET", "/api/edms/me", undefined, t)).body.mustChangePin, true);
    const bad = await patch("vendor2", { pin: "12a4" });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "BAD_PIN");
  });

  serverTest("adding vendor6 with a new party in one step: the party exists and vendor6 can log in", async () => {
    const r = await s.api("POST", "/api/edms/users",
      { username: "vendor6", name: "Vendor 6", role: "vendor", party: { name: "Vendor Six Ltd", code: "V6" }, pin: "7395" }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.role, "vendor");
    assert.equal(r.body.mustChangePin, true);
    const t = await s.login("vendor6", "7395");
    const db = await s.api("GET", "/api/edms/db", undefined, admin);
    const p = db.body.db.settings.parties.filter((x) => x.id === r.body.partyId)[0];
    assert.ok(p, "the new party is in the settings");
    assert.equal(p.name, "Vendor Six Ltd");
    assert.equal(p.kind, "originator");
    assert.equal(p.code, "V6");
    const me = await s.api("GET", "/api/edms/me", undefined, t);
    assert.equal(me.body.partyId, p.id);
  });

  serverTest("a refused new user leaves no new party behind", async () => {
    const before = (await s.api("GET", "/api/edms/db", undefined, admin)).body.db.settings.parties.length;
    const r = await s.api("POST", "/api/edms/users",
      { username: "dcc2", name: "Dup", role: "vendor", party: { name: "Orphan Ltd", code: "ORPH" }, pin: "1111" }, admin);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "USERNAME_TAKEN");
    const parties = (await s.api("GET", "/api/edms/db", undefined, admin)).body.db.settings.parties;
    assert.equal(parties.length, before);
    assert.ok(!parties.some((p) => p.name === "Orphan Ltd"));
  });

  serverTest("parties follow the role: vendor needs an originator party, agent/client get the reviewers', dcc the controller's", async () => {
    const add = (body) => s.api("POST", "/api/edms/users", Object.assign({ name: "N", pin: "2468" }, body), admin);
    let r = await add({ username: "v7", role: "vendor", partyId: "p_A" });
    assert.equal(r.status, 400, "a reviewer's party is not a vendor company");
    assert.equal(r.body.code, "BAD_PARTY");
    r = await add({ username: "v7", role: "vendor", partyId: "" });
    assert.equal(r.body.code, "BAD_PARTY");
    r = await add({ username: "v7", role: "vendor", partyId: "p_V5" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await add({ username: "agent2", role: "agent", partyId: "p_V1" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.partyId, "p_A");
    r = await add({ username: "client2", role: "client" });
    assert.equal(r.body.partyId, "p_B");
    r = await add({ username: "dcc3", role: "dcc" });
    assert.equal(r.body.partyId, "p_CTRL");
    r = await add({ username: "viewer2", role: "viewer", partyId: "p_V1" });
    assert.equal(r.body.partyId, "");
    r = await add({ username: "boss", role: "owner" });
    assert.equal(r.body.code, "BAD_ROLE");
    const moved = await patch("v7", { role: "viewer" });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.partyId, "", "a role change re-applies the party rule");
  });

  serverTest("the last active sys admin stays; an admin cannot disable or demote themself", async () => {
    let r = await patch("admin1", { active: false });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "SELF");
    r = await patch("admin1", { role: "viewer" });
    assert.equal(r.body.code, "SELF");
    r = await patch("admin2", { active: false });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await assert.rejects(s.login("admin2", "0000"), (e) => e.response.status === 403);
    r = await patch("admin1", { active: false });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "LAST_ADMIN");
    r = await patch("admin2", { active: true });
    assert.equal(r.status, 200);
    await s.login("admin2", "0000");
  });

  serverTest("every change writes a 'user' activity row, and no row holds a PIN", async () => {
    const rows = await activityRows(s, "action='user'");
    assert.ok(rows.length >= 8, "rows: " + rows.length);
    assert.ok(rows.every((r) => r.username === "admin1" && r.role === "sysadmin"));
    assert.ok(rows.some((r) => /acme/.test(r.summary)));
    assert.ok(rows.some((r) => /PIN/.test(r.summary) && /vendor2/.test(r.summary)));
    const all = JSON.stringify(await activityRows(s, ""));
    for (const pin of ["4821", "7395", "2580", "2468", "1111"]) assert.ok(all.indexOf(pin) < 0, "PIN " + pin + " is in the activity log");
  });
});
