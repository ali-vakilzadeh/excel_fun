// POST /api/edms/op: {name, args}. Runs the named op on the db loaded inside one transaction,
// persists it from the journal and logs it there. A refused op writes nothing.
function libs() {
  return {
    EDMS: require(__hooks + "/lib/core.js")(),
    auth: require(__hooks + "/lib/auth.js"),
    store: require(__hooks + "/lib/store.js"),
    activity: require(__hooks + "/lib/activity.js")
  };
}

// {code, message} with the op error's status; IMPORT_ERRORS also carries the row list.
function sendError(e, err) {
  if (!err || !err.code || !err.status) return libs().auth.send(e, err);
  const body = { code: err.code, message: String(err.message) };
  if (Array.isArray(err.errors)) body.errors = err.errors;
  return e.json(err.status, body);
}

// The args as the activity row keeps them: large ones (an MDL) are summarised.
function argsForLog(args) {
  const text = JSON.stringify(args === undefined ? null : args);
  if (text.length <= 4000) return args === undefined ? null : args;
  const keys = args && typeof args === "object" ? Object.keys(args) : [];
  return { omitted: true, size: text.length, keys: keys, rows: Array.isArray(args && args.rows) ? args.rows.length : undefined };
}

// Runs one op for user in a transaction. Returns {result, version} or throws the op's error.
// The error is kept in a local: properties may not survive the trip through Go.
function runOp(app, user, name, args) {
  const L = libs();
  const today = L.activity.today();
  let failure = null, out = null;
  try {
    app.runInTransaction((tx) => {
      try {
        const db = L.store.loadDb(tx);
        const before = JSON.stringify(db.settings);
        const result = L.EDMS.ops.run(db, user, name, args, { today: today });
        const saved = L.store.persist(tx, db, before, user, { today: today });
        L.activity.log(tx, { username: user.username, role: user.role, action: "op",
          summary: user.username + " ran " + name, details: { name: name, args: argsForLog(args) } });
        out = { result: result === undefined ? null : result, version: saved.version };
      } catch (err) {
        failure = err;
        throw err;
      }
    });
  } catch (err) {
    throw failure || err;
  }
  return out;
}

function handle(e) {
  const L = libs();
  try {
    const user = L.auth.currentUser(e);
    // A JSON round trip turns Go slices and maps into plain JS arrays and objects.
    const body = JSON.parse(JSON.stringify(e.requestInfo().body || {}));
    const name = String(body.name || "");
    if (L.EDMS.ops.names().indexOf(name) < 0) throw L.auth.fail(404, "NOT_FOUND", "There is no operation '" + name + "'");
    if (!L.EDMS.ops.allowed(user, name)) throw L.auth.fail(403, "FORBIDDEN", "You are not allowed to do this");
    return e.json(200, runOp(e.app, user, name, body.args));
  } catch (err) {
    return sendError(e, err);
  }
}

module.exports = { handle: handle, runOp: runOp, sendError: sendError };
