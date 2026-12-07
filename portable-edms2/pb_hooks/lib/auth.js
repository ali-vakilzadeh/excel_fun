// Users: who is calling (currentUser, requireRole), first-start seeding, login logging, PIN rules.
const PIN_RE = /^[0-9]{4}$/;

const SEED_USERS = [
  ["admin1", "Sys admin 1", "sysadmin", ""],
  ["admin2", "Sys admin 2", "sysadmin", ""],
  ["dcc1", "DCC controller 1", "dcc", "p_CTRL"],
  ["dcc2", "DCC controller 2", "dcc", "p_CTRL"],
  ["vendor1", "Vendor 1", "vendor", "p_V1"],
  ["vendor2", "Vendor 2", "vendor", "p_V2"],
  ["vendor3", "Vendor 3", "vendor", "p_V3"],
  ["vendor4", "Vendor 4", "vendor", "p_V4"],
  ["vendor5", "Vendor 5", "vendor", "p_V5"],
  ["agent", "Review agent", "agent", "p_A"],
  ["client", "Client", "client", "p_B"],
  ["viewer", "General viewer", "viewer", ""]
];
// The user's list: 2 sys admins, 2 DCC, 5 vendors, 1 agent, 1 client, 1 viewer = 12 accounts
// (the spec's "13" was a counting slip, ruled in WP0).

// An error the routes turn into {code, message} with the given HTTP status.
function fail(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

// Sends err as {code, message}. Errors without a status are unexpected: 500.
function send(e, err) {
  const status = err && err.status ? err.status : 500;
  const message = err && err.message ? String(err.message) : String(err);
  return e.json(status, { code: (err && err.code) || (status === 500 ? "SERVER_ERROR" : "ERROR"), message: message });
}

function userJson(rec) {
  return {
    id: rec.id,
    username: rec.getString("username"),
    name: rec.getString("name"),
    role: rec.getString("role"),
    partyId: rec.getString("partyId"),
    active: rec.getBool("active"),
    mustChangePin: rec.getBool("mustChangePin"),
    lastLoginAt: rec.getString("lastLoginAt") || null,
    previousLoginAt: rec.getString("previousLoginAt") || null
  };
}

// The logged-in app user. Throws 401 without a users token, 403 when the account is disabled.
function currentUserRecord(e) {
  const rec = e.auth;
  if (!rec || rec.collection().name !== "users") throw fail(401, "AUTH", "Please log in again");
  if (!rec.getBool("active")) throw fail(403, "DISABLED", "Your account is disabled");
  return rec;
}

function currentUser(e) { return userJson(currentUserRecord(e)); }

function requireRole(e, roles) {
  const u = currentUser(e);
  if (roles.indexOf(u.role) < 0) throw fail(403, "FORBIDDEN", "Your role may not do this");
  return u;
}

function findMeta(app, key) {
  try { return app.findFirstRecordByData("edms_meta", "key", key); } catch (_) { return null; }
}

function setMeta(app, key, data) {
  let rec = findMeta(app, key);
  if (!rec) {
    rec = new Record(app.findCollectionByNameOrId("edms_meta"));
    rec.set("key", key);
  }
  rec.set("data", data);
  app.save(rec);
}

// First start only: settings, meta and the seeded accounts. Does nothing once 'settings' exists.
function seedIfEmpty(app) {
  if (findMeta(app, "settings")) return false;
  const EDMS = require(__hooks + "/lib/core.js")();
  const settings = EDMS.model.createEmptyDb("New project").settings;
  const codes = { p_CTRL: "CTRL", p_A: "A", p_B: "B" };
  settings.parties.forEach((p) => { p.code = codes[p.id] || p.id; });
  for (let i = 1; i <= 5; i++) {
    settings.parties.push({ id: "p_V" + i, name: "Vendor " + i, kind: "originator", code: "V" + i });
  }
  app.runInTransaction((tx) => {
    setMeta(tx, "settings", settings);
    setMeta(tx, "meta", { version: 0, numberFloor: {}, schemaVersion: 2 });
    const users = tx.findCollectionByNameOrId("users");
    SEED_USERS.forEach((u) => {
      const rec = new Record(users);
      rec.set("username", u[0]);
      rec.set("email", u[0] + "@edms.local");
      rec.set("name", u[1]);
      rec.set("role", u[2]);
      rec.set("partyId", u[3]);
      rec.set("active", true);
      rec.set("mustChangePin", true);
      rec.set("verified", true);
      rec.setPassword("0000");
      tx.save(rec);
    });
  });
  return true;
}

function findUser(app, username) {
  try { return app.findFirstRecordByData("users", "username", String(username || "")); } catch (_) { return null; }
}

module.exports = {
  PIN_RE: PIN_RE,
  SEED_USERS: SEED_USERS,
  fail: fail,
  send: send,
  userJson: userJson,
  currentUser: currentUser,
  currentUserRecord: currentUserRecord,
  requireRole: requireRole,
  seedIfEmpty: seedIfEmpty,
  findUser: findUser,
  findMeta: findMeta,
  setMeta: setMeta
};
