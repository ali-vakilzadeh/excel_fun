// Starts the real PocketBase server (bin/pocketbase.exe) on a temporary folder for one test,
// with the repo's pb_hooks, pb_migrations and pb_public. Never touches portable-edms2/pb_data.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const { test, after } = require("node:test");

const BASE = path.join(__dirname, "..", "..");
const EXE = path.join(BASE, "bin", "pocketbase.exe");
const HOOKS = path.join(BASE, "pb_hooks");
const MIGRATIONS = path.join(BASE, "pb_migrations");
const PUBLIC = path.join(BASE, "pb_public");
const SU_EMAIL = "admin@edms.test";
const SU_PASS = "Test12345!";
// The full suite starts many servers and Chromes at once: a cold start can take well over 10 s.
const START_TIMEOUT_MS = 60000;

// Every child still running, and every server not yet stopped. A test that fails before its
// stop() would otherwise leave pocketbase.exe running and the test process waiting for it.
const running = new Set();
const open = new Set();
process.on("exit", () => { for (const c of running) { try { c.kill(); } catch (_) { /* gone */ } } });
after(async () => { await Promise.all(Array.from(open).map((s) => s.stop())); });

function hasExe() { return fs.existsSync(EXE); }

// node:test wrapper: skips without the exe, fails instead when EDMS_REQUIRE_SERVER=1.
function serverTest(name, fn) {
  if (hasExe()) return test(name, fn);
  if (process.env.EDMS_REQUIRE_SERVER === "1") {
    return test(name, () => { throw new Error("bin/pocketbase.exe is missing: run powershell -File portable-edms2/tools/get-pocketbase.ps1"); });
  }
  return test(name, { skip: "bin/pocketbase.exe is missing (run tools/get-pocketbase.ps1)" }, fn);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}

function run(args, env) {
  return new Promise((resolve, reject) => {
    execFile(EXE, args, { env, windowsHide: true, timeout: 30000 }, (err, stdout, stderr) => {
      if (err) { err.message += "\n" + stdout + stderr; reject(err); } else resolve(stdout + stderr);
    });
  });
}

// --automigrate=false: a test that changes a collection through the API must not write a
// migration file into the repo's pb_migrations.
function dirArgs(pbData) {
  return ["--dir=" + pbData, "--hooksDir=" + HOOKS, "--migrationsDir=" + MIGRATIONS, "--automigrate=false"];
}

async function parse(res) {
  const text = await res.text();
  let body = text;
  try { body = text ? JSON.parse(text) : null; } catch (_) { /* not JSON */ }
  return { status: res.status, body, headers: res.headers };
}

// opts.env: extra environment variables for the server.
async function startServer(opts) {
  opts = opts || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "edms2-"));
  const pbData = path.join(root, "pb_data");
  const env = Object.assign({}, process.env, { EDMS_ROOT: root }, opts.env || {});
  await run(["superuser", "upsert", SU_EMAIL, SU_PASS].concat(dirArgs(pbData)), env);

  let child = null;
  let out = "";
  let url = "";

  async function launch() {
    const port = await freePort();
    url = "http://127.0.0.1:" + port;
    child = spawn(EXE, ["serve", "--http=127.0.0.1:" + port, "--publicDir=" + PUBLIC, "--dev=false"].concat(dirArgs(pbData)),
      { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    running.add(child);
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.exitPromise = exited;
    exited.then(() => running.delete(child));
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const started = Date.now(), deadline = started + START_TIMEOUT_MS;
    let dead = false;
    exited.then(() => { dead = true; });
    while (Date.now() < deadline && !dead) {
      try {
        const r = await fetch(url + "/api/health");
        if (r.status === 200) { await r.text(); s.url = url; return; }
      } catch (_) { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    await halt();
    throw new Error("PocketBase did not start within " + START_TIMEOUT_MS + " ms (waited " + (Date.now() - started) + " ms):\n" + out);
  }

  async function halt() {
    if (!child) return;
    const c = child;
    child = null;
    if (c.exitCode === null && c.signalCode === null) c.kill();
    await c.exitPromise;
  }

  async function api(method, p, body, token) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = token;
    const res = await fetch(url + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return parse(res);
  }

  async function authWith(coll, identity, password) {
    const r = await api("POST", "/api/collections/" + coll + "/auth-with-password", { identity, password });
    if (r.status !== 200) {
      const err = new Error("login failed for " + identity + ": " + r.status + " " + JSON.stringify(r.body));
      err.response = r;
      throw err;
    }
    return r.body.token;
  }

  const s = {
    url: "",
    root,
    api,
    login: (username, pin) => authWith("users", username, pin),
    superuserToken: () => authWith("_superusers", SU_EMAIL, SU_PASS),
    // files: {partName: {filename, bytes}}
    async upload(p, opJson, files, token) {
      const fd = new FormData();
      fd.append("op", JSON.stringify(opJson));
      for (const [part, f] of Object.entries(files || {})) fd.append(part, new Blob([f.bytes]), f.filename);
      const headers = token ? { Authorization: token } : {};
      return parse(await fetch(url + p, { method: "POST", headers, body: fd }));
    },
    output: () => out,
    // Stops and starts the server on the same data folder (for "survives a restart" tests);
    // between(pbDataDir), if given, runs while the server is stopped.
    async restart(between) { await halt(); if (between) await between(pbData); await launch(); },
    async stop() {
      open.delete(s);
      await halt();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  };
  open.add(s);
  await launch();
  return s;
}

module.exports = { startServer, serverTest, hasExe, EXE, SU_EMAIL, SU_PASS };
