"use strict";
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");
const { startServer, serverTest } = require("./helpers/server");

serverTest("harness: starts on a free port, answers ping, root is the temp folder, stops cleanly", async () => {
  const s = await startServer();
  const r = await s.api("GET", "/api/edms/ping");
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(path.resolve(r.body.root), path.resolve(s.root));
  await s.stop();
  await assert.rejects(fetch(s.url + "/api/health"));
  assert.equal(fs.existsSync(s.root), false, "the temporary folder is removed");
});

serverTest("harness: two servers run side by side", async () => {
  const [a, b] = await Promise.all([startServer(), startServer()]);
  try {
    assert.notEqual(a.url, b.url);
    const [ra, rb] = await Promise.all([a.api("GET", "/api/edms/ping"), b.api("GET", "/api/edms/ping")]);
    assert.equal(ra.body.ok, true);
    assert.equal(rb.body.ok, true);
    assert.notEqual(path.resolve(ra.body.root), path.resolve(rb.body.root));
  } finally {
    await Promise.all([a.stop(), b.stop()]);
  }
});

serverTest("harness: the maintenance superuser is created before serve, so no installer page is opened", async () => {
  const s = await startServer();
  try {
    const t = await s.superuserToken();
    assert.ok(t && t.length > 20);
    assert.doesNotMatch(s.output(), /pbinstal/);
  } finally {
    await s.stop();
  }
});
