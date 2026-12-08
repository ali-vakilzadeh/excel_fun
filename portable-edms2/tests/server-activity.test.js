// The activity log viewer: GET /api/edms/activity (sys admin and DCC) with filters and paging,
// and the CSV export of its rows (exporter.activityCsv).
"use strict";
const assert = require("node:assert");
const { describe, before, after, test } = require("node:test");
const { startServer, serverTest, hasExe } = require("./helpers/server");
const { load } = require("./helpers/load");

describe("server activity", () => {
  let s, admin, dcc;
  before(async () => {
    if (!hasExe()) return;
    s = await startServer();
    // A failed login, two logins, one op.
    await assert.rejects(s.login("dcc1", "9999"));
    admin = await s.login("admin1", "0000");
    dcc = await s.login("dcc1", "0000");
    const r = await s.api("POST", "/api/edms/op", { name: "addDocument", args: { docNo: "A-001", title: "One, with a comma", originatorId: "p_V1", targetFinal: "AFC" } }, dcc);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
  after(async () => { if (s) await s.stop(); });

  async function get(query, token) {
    const r = await s.api("GET", "/api/edms/activity" + (query ? "?" + query : ""), undefined, token || admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  }

  serverTest("filter by action: one failed login, with the name tried", async () => {
    const r = await get("action=login_failed");
    assert.equal(r.totalItems, 1);
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].username, "dcc1");
    assert.equal(r.items[0].action, "login_failed");
    assert.deepStrictEqual(Object.keys(r.items[0]).sort(), ["action", "at", "coll", "details", "docNo", "id", "key", "role", "summary", "username"]);
  });

  serverTest("the count agrees with the rows for user names with _ or % in them; details are objects", async () => {
    for (const u of ["_", "%", "c_1", "dcc1", "a%1", "zz_"]) {
      const r = await get("perPage=500&username=" + encodeURIComponent(u));
      assert.equal(r.totalItems, r.items.length, u + ": " + r.totalItems + " counted, " + r.items.length + " listed");
    }
    // Literal: no user name here has _ or % in it.
    assert.equal((await get("username=" + encodeURIComponent("%"))).totalItems, 0);
    assert.equal((await get("username=" + encodeURIComponent("c_1"))).totalItems, 0);
    const all = (await get("perPage=500")).items;
    assert.ok(all.every((x) => x.details === null || (typeof x.details === "object" && !Array.isArray(x.details))), JSON.stringify(all.map((x) => x.details)));
    assert.ok(all.some((x) => x.details && Object.keys(x.details).length > 0), "some row carries details");
  });

  serverTest("filter by user name (part of it, any case) and by date", async () => {
    const r = await get("username=" + encodeURIComponent("DCC"));
    assert.ok(r.totalItems >= 4, JSON.stringify(r.items.map((x) => x.action)));
    assert.ok(r.items.every((x) => x.username === "dcc1"));
    assert.ok(r.items.some((x) => x.action === "op") && r.items.some((x) => x.action === "create"));
    const today = r.items[0].at.slice(0, 10);
    assert.equal((await get("from=" + today + "&to=" + today)).totalItems, (await get("")).totalItems);
    assert.equal((await get("to=2000-01-01")).totalItems, 0);
    assert.equal((await get("from=2999-01-01")).totalItems, 0);
    // A value with filter syntax in it is only a value.
    assert.equal((await get("username=" + encodeURIComponent("x' || action != '"))).totalItems, 0);
  });

  serverTest("paging: newest first, perPage up to 500, pages do not overlap", async () => {
    const all = await get("perPage=500");
    assert.ok(all.totalItems >= 6, String(all.totalItems));
    assert.equal(all.items.length, all.totalItems);
    for (let i = 1; i < all.items.length; i++) assert.ok(all.items[i - 1].at >= all.items[i].at, "newest first");
    const p1 = await get("perPage=2&page=1"), p2 = await get("perPage=2&page=2");
    assert.equal(p1.page, 1);
    assert.equal(p2.page, 2);
    assert.equal(p1.totalItems, all.totalItems);
    assert.deepStrictEqual(p1.items.concat(p2.items).map((x) => x.id), all.items.slice(0, 4).map((x) => x.id));
    assert.equal((await get("perPage=9999")).items.length, all.totalItems);
    const bad = await s.api("GET", "/api/edms/activity?from=yesterday", undefined, admin);
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
  });

  serverTest("the DCC reads it; a vendor, a viewer and no login do not", async () => {
    assert.ok((await get("", dcc)).totalItems > 0);
    assert.equal((await s.api("GET", "/api/edms/activity", undefined, await s.login("vendor1", "0000"))).status, 403);
    assert.equal((await s.api("GET", "/api/edms/activity", undefined, await s.login("viewer", "0000"))).status, 403);
    assert.equal((await s.api("GET", "/api/edms/activity")).status, 401);
  });
});

test("exporter.activityCsv: BOM, CRLF, a header, a summary with a comma quoted", () => {
  const E = load(["core/ns.js", "core/model.js", "core/numbering.js", "core/actions.js", "core/status.js", "core/query.js", "core/progress.js", "io/csv.js", "io/export.js"]);
  const text = E.exporter.activityCsv([
    { at: "2026-12-08T10:00:00", username: "dcc1", role: "dcc", action: "op", docNo: "A-001", summary: "dcc1 created document A-001, with a comma" },
    { at: "2026-12-08T10:01:00", username: "x", role: "", action: "login_failed", docNo: "", summary: "=1+1" }
  ]);
  assert.equal(text.charCodeAt(0), 0xFEFF);
  const lines = text.slice(1).split(String.fromCharCode(13, 10));
  assert.equal(lines[0], "When,User,Role,Action,Doc No,Summary");
  assert.equal(lines[1], '2026-12-08 10:00:00,dcc1,dcc,op,A-001,"dcc1 created document A-001, with a comma"');
  assert.equal(lines[2], "2026-12-08 10:01:00,x,,login_failed,,'=1+1");
  assert.equal(lines[3], "");
});
