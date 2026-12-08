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

// ---- user administration (the sys admin's routes) ------------------------------------------
const USERNAME_RE = /^[a-z0-9._-]{2,30}$/;
const ROLES = ["sysadmin", "dcc", "vendor", "agent", "client", "viewer"];
const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

// As GET /api/edms/users lists it: no previousLoginAt, never a PIN.
function adminJson(rec) {
  const u = userJson(rec);
  delete u.previousLoginAt;
  return u;
}

function listUsers(app) {
  return app.findRecordsByFilter("users", "id != ''", "username", 0, 0).map(adminJson);
}

// Trimmed and lower-cased; 2 to 30 of a-z 0-9 . _ -
function cleanUsername(v) {
  const u = String(v == null ? "" : v).trim().toLowerCase();
  if (!USERNAME_RE.test(u)) throw fail(400, "BAD_USERNAME", "A user name is 2 to 30 characters: a-z, 0-9, dot, underscore or hyphen");
  return u;
}

function cleanName(v) {
  const n = String(v == null ? "" : v).trim();
  if (!n) throw fail(400, "REQUIRED", "The display name is required");
  if (n.length > 100) throw fail(400, "BAD_VALUE", "The display name must be at most 100 characters");
  return n;
}

// The sys admin may set any 4 digits, 0000 included: the user must choose a new PIN anyway.
function cleanPin(v) {
  const p = String(v == null ? "" : v).trim();
  if (!PIN_RE.test(p)) throw fail(400, "BAD_PIN", "The PIN must be exactly 4 digits");
  return p;
}

function cleanRole(v) {
  const r = String(v == null ? "" : v);
  if (ROLES.indexOf(r) < 0) throw fail(400, "BAD_ROLE", "Unknown role '" + r + "'");
  return r;
}

// Unique ignoring case (names set through the superuser dashboard may hold capitals).
function checkUnique(app, username, selfId) {
  const m = new DynamicModel({ n: 0 });
  app.db().newQuery("SELECT COUNT(*) AS n FROM users WHERE lower(username) = {:u} AND id != {:id}")
    .bind({ u: username, id: selfId || "" }).one(m);
  if (m.n > 0) throw fail(400, "USERNAME_TAKEN", "The user name '" + username + "' is already taken");
}

function settingsOf(app) {
  const rec = findMeta(app, "settings");
  return rec ? JSON.parse(rec.getString("data") || "{}") : {};
}

// The party a role links to: a vendor picks an originator party; agent and client get the
// reviewers' parties, dcc the controller's; sys admin and viewer none.
function partyFor(settings, role, partyId) {
  const parties = settings.parties || [];
  const reviewers = settings.reviewers || {};
  if (role === "vendor") {
    const p = parties.filter((x) => x.id === partyId)[0];
    if (!p || p.kind !== "originator") throw fail(400, "BAD_PARTY", "A vendor needs a vendor company (an originator party)");
    return p.id;
  }
  if (role === "agent") return (reviewers.A && reviewers.A.partyId) || "";
  if (role === "client") return (reviewers.B && reviewers.B.partyId) || "";
  if (role === "dcc") { const c = parties.filter((x) => x.kind === "controller")[0]; return c ? c.id : ""; }
  return "";
}

function activeAdminsOtherThan(app, id) {
  return app.findRecordsByFilter("users", "role = 'sysadmin' && active = true && id != {:id}", "", 0, 0, { id: id }).length;
}

// Runs fn(tx) in a transaction. Our errors keep their status and code: properties of an error
// thrown through Go may not survive, so the error is kept in a local.
function inTransaction(app, fn) {
  let failure = null, out = null;
  try {
    app.runInTransaction((tx) => {
      failure = null;
      try { out = fn(tx); } catch (err) { failure = err; throw err; }
    });
  } catch (err) {
    throw failure || err;
  }
  return out;
}

function logUser(tx, admin, summary, details) {
  require(__hooks + "/lib/activity.js").log(tx, { username: admin.username, role: admin.role, action: "user",
    summary: admin.username + " " + summary, details: details });
}

// POST /api/edms/users {username, name, role, partyId, pin, party?}. party {name, code} makes a
// new vendor company first (settings.addParty on the sys admin's behalf), in the same transaction.
function createUser(app, admin, body) {
  const username = cleanUsername(body.username);
  const name = cleanName(body.name);
  const role = cleanRole(body.role);
  const pin = cleanPin(body.pin);
  const newParty = role === "vendor" && body.party && typeof body.party === "object" ? body.party : null;
  return inTransaction(app, (tx) => {
    checkUnique(tx, username, "");
    let partyId = String(body.partyId == null ? "" : body.partyId);
    let partyName = "";
    if (newParty) {
      const today = require(__hooks + "/lib/activity.js").today();
      const made = require(__hooks + "/lib/ops-route.js").runInTx(tx, admin, "settings.addParty",
        { args: [{ name: newParty.name, kind: "originator", code: newParty.code }] }, today);
      partyId = made.result.id;
      partyName = made.result.name;
    }
    partyId = partyFor(settingsOf(tx), role, partyId);
    const rec = new Record(tx.findCollectionByNameOrId("users"));
    rec.set("username", username);
    rec.set("email", "u" + $security.randomStringWithAlphabet(14, ID_CHARS) + "@edms.local");
    rec.set("name", name);
    rec.set("role", role);
    rec.set("partyId", partyId);
    rec.set("active", true);
    rec.set("mustChangePin", true);
    rec.set("verified", true);
    rec.setPassword(pin);
    tx.save(rec);
    logUser(tx, admin, "added user " + username + " (" + role + (partyId ? ", " + partyId : "") + ")" +
      (partyName ? " with the new party " + partyName : ""),
      { id: rec.id, username: username, role: role, partyId: partyId, newParty: !!newParty });
    return adminJson(rec);
  });
}

// PATCH /api/edms/users/{id} {username?, name?, role?, partyId?, active?, pin?}
function patchUser(app, admin, id, body) {
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
  return inTransaction(app, (tx) => {
    let rec;
    try { rec = tx.findRecordById("users", String(id || "")); } catch (_) { throw fail(404, "NOT_FOUND", "There is no such user"); }
    const was = { username: rec.getString("username"), role: rec.getString("role"), active: rec.getBool("active"), partyId: rec.getString("partyId") };
    const changes = [], fields = [];
    if (has("username")) {
      const u = cleanUsername(body.username);
      if (u !== was.username) {
        checkUnique(tx, u, rec.id);
        rec.set("username", u);
        changes.push("user name " + was.username + " to " + u);
        fields.push("username");
      }
    }
    if (has("name")) {
      const n = cleanName(body.name);
      if (n !== rec.getString("name")) { rec.set("name", n); changes.push("display name to " + n); fields.push("name"); }
    }
    const role = has("role") ? cleanRole(body.role) : was.role;
    const active = has("active") ? body.active === true : was.active;
    if (has("active") && typeof body.active !== "boolean") throw fail(400, "BAD_VALUE", "active must be true or false");
    if (was.role === "sysadmin" && was.active && (role !== "sysadmin" || !active) && activeAdminsOtherThan(tx, rec.id) === 0) {
      throw fail(400, "LAST_ADMIN", "At least one active sys admin must remain");
    }
    if (rec.id === admin.id && (role !== "sysadmin" || !active)) {
      throw fail(400, "SELF", "You cannot disable your own account or take away your own sys admin role");
    }
    if (role !== was.role) { rec.set("role", role); changes.push("role " + was.role + " to " + role); fields.push("role"); }
    if (has("role") || has("partyId")) {
      const p = partyFor(settingsOf(tx), role, has("partyId") ? String(body.partyId) : was.partyId);
      if (p !== was.partyId) { rec.set("partyId", p); changes.push("party " + (was.partyId || "none") + " to " + (p || "none")); fields.push("partyId"); }
    }
    if (active !== was.active) { rec.set("active", active); changes.push(active ? "enabled" : "disabled"); fields.push("active"); }
    if (has("pin")) {
      rec.setPassword(cleanPin(body.pin));
      rec.set("mustChangePin", true);
      changes.push("PIN reset");
      fields.push("pin");
    }
    if (!fields.length) return adminJson(rec);
    tx.save(rec);
    logUser(tx, admin, "changed user " + was.username + ": " + changes.join("; "), { id: rec.id, username: rec.getString("username"), fields: fields });
    return adminJson(rec);
  });
}

module.exports = {
  PIN_RE: PIN_RE,
  USERNAME_RE: USERNAME_RE,
  ROLES: ROLES,
  listUsers: listUsers,
  createUser: createUser,
  patchUser: patchUser,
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
  setMeta: setMeta,
  inTransaction: inTransaction
};
