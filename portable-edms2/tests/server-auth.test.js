"use strict";
const assert = require("node:assert");
const { describe, before, after } = require("node:test");
const { startServer, serverTest, hasExe } = require("./helpers/server");

async function activityRows(s, filter) {
  const su = await s.superuserToken();
  const r = await s.api("GET", "/api/collections/activity/records?perPage=200&sort=-at,-id&filter=" + encodeURIComponent(filter), undefined, su);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.items;
}

async function setUser(s, username, patch) {
  const su = await s.superuserToken();
  const list = await s.api("GET", "/api/collections/users/records?filter=" + encodeURIComponent("username='" + username + "'"), undefined, su);
  assert.equal(list.body.items.length, 1);
  const r = await s.api("PATCH", "/api/collections/users/records/" + list.body.items[0].id, patch, su);
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

describe("server auth", () => {
  let s;
  before(async () => { if (hasExe()) s = await startServer(); });
  after(async () => { if (s) await s.stop(); });

  serverTest("login-names lists the 12 seeded active users with display names", async () => {
    const r = await s.api("GET", "/api/edms/login-names");
    assert.equal(r.status, 200);
    assert.deepStrictEqual(r.body.map((u) => u.username).sort(),
      ["admin1", "admin2", "agent", "client", "dcc1", "dcc2", "vendor1", "vendor2", "vendor3", "vendor4", "vendor5", "viewer"]);
    assert.ok(r.body.every((u) => u.name && u.name.length > 0));
    assert.ok(r.body.every((u) => Object.keys(u).sort().join() === "name,username"), "only names are listed");
  });

  serverTest("seeded roles and parties", async () => {
    const want = { admin1: ["sysadmin", ""], vendor3: ["vendor", "p_V3"], agent: ["agent", "p_A"], client: ["client", "p_B"], dcc2: ["dcc", "p_CTRL"], viewer: ["viewer", ""] };
    for (const [u, [role, partyId]] of Object.entries(want)) {
      const t = await s.login(u, "0000");
      const me = await s.api("GET", "/api/edms/me", undefined, t);
      assert.equal(me.status, 200);
      assert.equal(me.body.username, u);
      assert.equal(me.body.role, role, u);
      assert.equal(me.body.partyId, partyId, u);
      assert.equal(me.body.active, true);
    }
  });

  serverTest("login with PIN 0000 works and the app asks for a new PIN", async () => {
    const t = await s.login("dcc1", "0000");
    const me = await s.api("GET", "/api/edms/me", undefined, t);
    assert.equal(me.body.mustChangePin, true);
    assert.ok(me.body.lastLoginAt, "lastLoginAt is set");
    const rows = await activityRows(s, "action='login' && username='dcc1'");
    assert.ok(rows.length >= 1);
  });

  serverTest("a wrong PIN is refused and logged as login_failed", async () => {
    await assert.rejects(s.login("dcc1", "9999"), (e) => e.response.status === 400);
    const rows = await activityRows(s, "action='login_failed' && username='dcc1'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].role, "dcc");
  });

  serverTest("PIN rules: not 0000, digits only, exactly 4; a good PIN replaces the old one", async () => {
    const t = await s.login("vendor1", "0000");
    for (const pin of ["0000", "abcd", "12345", "123", ""]) {
      const r = await s.api("POST", "/api/edms/pin", { old: "0000", pin }, t);
      assert.equal(r.status, 400, "pin " + JSON.stringify(pin));
      assert.equal(r.body.code, "BAD_PIN");
    }
    const wrongOld = await s.api("POST", "/api/edms/pin", { old: "1111", pin: "4821" }, t);
    assert.equal(wrongOld.status, 400);
    const ok = await s.api("POST", "/api/edms/pin", { old: "0000", pin: "4821" }, t);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.ok, true);
    const me = await s.api("GET", "/api/edms/me", undefined, ok.body.token);
    assert.equal(me.status, 200);
    assert.equal(me.body.mustChangePin, false);
    await s.login("vendor1", "4821");
    await assert.rejects(s.login("vendor1", "0000"));
    const rows = await activityRows(s, "action='pin' && username='vendor1'");
    assert.equal(rows.length, 1);
  });

  serverTest("the generic record API is closed to app users", async () => {
    const t = await s.login("dcc2", "0000");
    for (const coll of ["documents", "users", "activity", "edms_meta", "transmittals", "additionRequests"]) {
      const r = await s.api("GET", "/api/collections/" + coll + "/records", undefined, t);
      assert.ok(r.status === 403 || r.status === 404, coll + " answered " + r.status);
    }
    const c = await s.api("POST", "/api/collections/documents/records", { key: "doc_x", data: {} }, t);
    assert.ok(c.status === 403 || c.status === 404 || c.status === 400, "create answered " + c.status);
    const anon = await s.api("GET", "/api/collections/users/records");
    assert.ok(anon.status === 403 || anon.status === 404, "anonymous users list answered " + anon.status);
  });

  serverTest("a disabled user cannot log in, and an existing token gets 403 'Your account is disabled'", async () => {
    const t = await s.login("vendor2", "0000");
    await setUser(s, "vendor2", { active: false });
    await assert.rejects(s.login("vendor2", "0000"), (e) => e.response.status === 403);
    const me = await s.api("GET", "/api/edms/me", undefined, t);
    assert.equal(me.status, 403);
    assert.equal(me.body.message, "Your account is disabled");
    const names = await s.api("GET", "/api/edms/login-names");
    assert.ok(!names.body.some((u) => u.username === "vendor2"), "disabled users are not listed");
    await setUser(s, "vendor2", { active: true });
  });

  serverTest("no token: 401 'Please log in again'", async () => {
    const r = await s.api("GET", "/api/edms/me");
    assert.equal(r.status, 401);
    assert.equal(r.body.message, "Please log in again");
    const p = await s.api("POST", "/api/edms/pin", { old: "0000", pin: "1234" });
    assert.equal(p.status, 401);
  });

  serverTest("logout is logged", async () => {
    const t = await s.login("viewer", "0000");
    const r = await s.api("POST", "/api/edms/logout", {}, t);
    assert.equal(r.status, 200);
    const rows = await activityRows(s, "action='logout' && username='viewer'");
    assert.equal(rows.length, 1);
  });

  serverTest("settings and meta are seeded once and survive a restart", async () => {
    async function meta() {
      const su = await s.superuserToken();
      const r = await s.api("GET", "/api/collections/edms_meta/records?perPage=50", undefined, su);
      assert.equal(r.status, 200);
      const by = {};
      r.body.items.forEach((x) => { by[x.key] = x.data; });
      return { count: r.body.items.length, by };
    }
    const m = await meta();
    assert.equal(m.count, 2);
    const st = m.by.settings;
    assert.equal(st.projectName, "New project");
    const codes = {};
    st.parties.forEach((p) => { codes[p.id] = p.code; });
    assert.deepStrictEqual(codes, { p_A: "A", p_B: "B", p_CTRL: "CTRL", p_V1: "V1", p_V2: "V2", p_V3: "V3", p_V4: "V4", p_V5: "V5" });
    assert.ok(st.parties.filter((p) => /^p_V/.test(p.id)).every((p) => p.kind === "originator"));
    assert.deepStrictEqual(m.by.meta, { version: 0, numberFloor: {}, schemaVersion: 2 });

    await s.restart();
    const m2 = await meta();
    assert.equal(m2.count, 2);
    const names = await s.api("GET", "/api/edms/login-names");
    assert.equal(names.body.length, 12, "users are not seeded twice");
  });
});
