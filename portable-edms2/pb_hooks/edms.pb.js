/// <reference path="../pb_data/types.d.ts" />
// PortableEDMS 2 routes and hooks. Handlers run in pooled VMs and cannot see this file's
// top-level variables: each handler require()s what it needs.

routerAdd("GET", "/api/edms/ping", (e) => {
  const paths = require(`${__hooks}/lib/paths.js`);
  return e.json(200, { ok: true, root: paths.root() });
});

// Login logging. The password check itself happens in e.next().
onRecordAuthWithPasswordRequest((e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  const activity = require(`${__hooks}/lib/activity.js`);
  const rec = e.record || auth.findUser(e.app, e.identity);
  const who = rec ? rec.getString("username") : String(e.identity || "");
  const role = rec ? rec.getString("role") : "";
  if (rec && !rec.getBool("active")) {
    activity.log(e.app, { username: who, role: role, action: "login_failed", summary: who + " tried to log in: account disabled" });
    throw new ForbiddenError("Your account is disabled");
  }
  try {
    e.next();
  } catch (err) {
    activity.log(e.app, { username: who, role: role, action: "login_failed", summary: who + " entered a wrong PIN or user name" });
    throw err;
  }
  const at = activity.now();
  rec.set("previousLoginAt", rec.getString("lastLoginAt"));
  rec.set("lastLoginAt", at);
  e.app.save(rec);
  activity.log(e.app, { username: who, role: role, action: "login", summary: who + " logged in", at: at });
}, "users");

routerAdd("GET", "/api/edms/login-names", (e) => {
  const recs = e.app.findRecordsByFilter("users", "active = true", "username", 0, 0);
  return e.json(200, recs.map((r) => ({ username: r.getString("username"), name: r.getString("name") })));
});

routerAdd("GET", "/api/edms/me", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    return e.json(200, auth.currentUser(e));
  } catch (err) {
    return auth.send(e, err);
  }
});

// Change my PIN: {old, pin}. Returns a new token (changing the PIN ends the old sessions).
routerAdd("POST", "/api/edms/pin", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  const activity = require(`${__hooks}/lib/activity.js`);
  try {
    const rec = auth.currentUserRecord(e);
    const body = e.requestInfo().body || {};
    const oldPin = String(body.old == null ? "" : body.old);
    const pin = String(body.pin == null ? "" : body.pin);
    if (!rec.validatePassword(oldPin)) throw auth.fail(400, "BAD_PIN", "The current PIN is wrong");
    if (!auth.PIN_RE.test(pin)) throw auth.fail(400, "BAD_PIN", "The new PIN must be exactly 4 digits");
    if (pin === "0000") throw auth.fail(400, "BAD_PIN", "Choose a PIN other than 0000");
    rec.setPassword(pin);
    rec.set("mustChangePin", false);
    e.app.save(rec);
    activity.log(e.app, { username: rec.getString("username"), role: rec.getString("role"), action: "pin", summary: rec.getString("username") + " changed their PIN" });
    return e.json(200, { ok: true, token: rec.newAuthToken() });
  } catch (err) {
    return auth.send(e, err);
  }
});

routerAdd("POST", "/api/edms/logout", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  const activity = require(`${__hooks}/lib/activity.js`);
  try {
    const u = auth.currentUser(e);
    activity.log(e.app, { username: u.username, role: u.role, action: "logout", summary: u.username + " logged out" });
    return e.json(200, { ok: true });
  } catch (err) {
    return auth.send(e, err);
  }
});

// Every write: a named op, role-checked, run and persisted in one transaction.
// JSON {name, args}, or multipart with the op as part 'op' and checked file parts (submit,
// returnComments). The body limit is lifted here; settings.maxUploadMb is checked per file.
routerAdd("POST", "/api/edms/op", (e) => require(`${__hooks}/lib/ops-route.js`).handle(e),
  $apis.bodyLimit(2048 * 1024 * 1024));

// User administration (the sys admin's): list, add, change. No route returns or logs a PIN.
routerAdd("GET", "/api/edms/users", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    auth.requireRole(e, ["sysadmin"]);
    return e.json(200, auth.listUsers(e.app));
  } catch (err) {
    return auth.send(e, err);
  }
});

routerAdd("POST", "/api/edms/users", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    const admin = auth.requireRole(e, ["sysadmin"]);
    const body = JSON.parse(JSON.stringify(e.requestInfo().body || {}));
    return e.json(200, auth.createUser(e.app, admin, body && typeof body === "object" ? body : {}));
  } catch (err) {
    return auth.send(e, err);
  }
});

routerAdd("PATCH", "/api/edms/users/{id}", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    const admin = auth.requireRole(e, ["sysadmin"]);
    const body = JSON.parse(JSON.stringify(e.requestInfo().body || {}));
    return e.json(200, auth.patchUser(e.app, admin, e.request.pathValue("id"), body && typeof body === "object" ? body : {}));
  } catch (err) {
    return auth.send(e, err);
  }
});

// A short-lived token for opening files in the browser (a link cannot carry the auth header).
routerAdd("POST", "/api/edms/file-token", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    const rec = auth.currentUserRecord(e);
    return e.json(200, { token: rec.newFileToken() });
  } catch (err) {
    return auth.send(e, err);
  }
});

// GET ?path=<path under dcc-files>&token=<file token>: a file linked from a record the user may see.
routerAdd("GET", "/api/edms/file", (e) => require(`${__hooks}/lib/files.js`).serve(e));

// The data version, for dashboards polling for changes.
routerAdd("GET", "/api/edms/version", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    auth.currentUser(e);
    return e.json(200, { version: require(`${__hooks}/lib/store.js`).version(e.app) });
  } catch (err) {
    return auth.send(e, err);
  }
});

// The caller's db: everything, or a vendor's own part (spec 14).
routerAdd("GET", "/api/edms/db", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    const user = auth.currentUser(e);
    const text = require(`${__hooks}/lib/store.js`).readDbText(e.app, user);
    e.response.header().set("Content-Type", "application/json");
    return e.string(200, text);
  } catch (err) {
    return auth.send(e, err);
  }
});

// "Last status changes": ?limit=50 (at most 200), newest first. Vendors read none (spec 12).
routerAdd("GET", "/api/edms/status-changes", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    const user = auth.currentUser(e);
    if (user.role === "vendor") throw auth.fail(403, "FORBIDDEN", "You are not allowed to do this");
    const limit = (e.requestInfo().query || {})["limit"];
    return e.json(200, { rows: require(`${__hooks}/lib/activity.js`).recentStatus(e.app, limit) });
  } catch (err) {
    return auth.send(e, err);
  }
});

// Daily snapshots (spec 13): at 23:00 host time, and on start when today has none. A failed
// snapshot is logged to the console and never stops the server.
$app.cron().setTimezone(new Timezone("Local"));
cronAdd("edms-snapshot", "0 23 * * *", () => {
  try { require(`${__hooks}/lib/snapshots.js`).take($app, "daily"); } catch (err) { console.log("EDMS daily snapshot failed: " + err); }
});

$app.onServe().bindFunc((e) => {
  try { require(`${__hooks}/lib/snapshots.js`).take(e.app, "daily"); } catch (err) { console.log("EDMS start snapshot failed: " + err); }
  return e.next();
});

// The daily job now (superuser only; for tests and support): {name, taken}.
routerAdd("POST", "/api/edms/snapshot-now", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    return e.json(200, require(`${__hooks}/lib/snapshots.js`).take(e.app, "daily"));
  } catch (err) {
    return auth.send(e, err);
  }
}, $apis.requireSuperuserAuth());

// The snapshots, newest first: [{name, takenAt, documents, kind}] (sys admin).
routerAdd("GET", "/api/edms/snapshots", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    auth.requireRole(e, ["sysadmin"]);
    return e.json(200, require(`${__hooks}/lib/snapshots.js`).list());
  } catch (err) {
    return auth.send(e, err);
  }
});

// Restore {name} (sys admin): the project data goes back to the snapshot; users, PINs and the log stay.
routerAdd("POST", "/api/edms/restore", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    const admin = auth.requireRole(e, ["sysadmin"]);
    const body = JSON.parse(JSON.stringify(e.requestInfo().body || {}));
    const name = body && typeof body === "object" ? String(body.name == null ? "" : body.name) : "";
    return e.json(200, require(`${__hooks}/lib/snapshots.js`).restore(e.app, admin, name));
  } catch (err) {
    return auth.send(e, err);
  }
});

// The activity log (sys admin and DCC): ?from&to&username&action&page&perPage (perPage <= 500).
routerAdd("GET", "/api/edms/activity", (e) => {
  const auth = require(`${__hooks}/lib/auth.js`);
  try {
    auth.requireRole(e, ["sysadmin", "dcc"]);
    const q = JSON.parse(JSON.stringify(e.requestInfo().query || {}));
    return e.json(200, require(`${__hooks}/lib/activity.js`).search(e.app, q));
  } catch (err) {
    return auth.send(e, err);
  }
});
