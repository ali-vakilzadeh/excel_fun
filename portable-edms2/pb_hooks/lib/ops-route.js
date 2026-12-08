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
// up (optional): the upload session of lib/files.js; its temp files get their final paths in
// the records before persist and are moved last, inside the transaction.
// The op's work inside the transaction tx (its app): load, run, persist, log. Returns {result,
// version}. Other routes call it to run an op on the user's behalf in their own transaction.
function runInTx(tx, user, name, args, today, up) {
  const L = libs();
  const files = up ? require(__hooks + "/lib/files.js") : null;
  if (up) files.undo(up);   // a retried callback starts again from the temp files
  const db = L.store.loadDb(tx);
  const before = JSON.stringify(db.settings);
  let result = L.EDMS.ops.run(db, user, name, args, { today: today });
  let logArgs = args;
  if (up) {
    files.place(up, L.EDMS, db);
    result = files.remap(up, result);
    logArgs = files.remap(up, args);
  }
  const saved = L.store.persist(tx, db, before, user, { today: today });
  L.activity.log(tx, { username: user.username, role: user.role, action: "op",
    summary: user.username + " ran " + name, details: { name: name, args: argsForLog(logArgs) } });
  if (up) files.move(up);
  return { result: result === undefined ? null : result, version: saved.version };
}

function runOp(app, user, name, args, up) {
  const L = libs();
  const files = up ? require(__hooks + "/lib/files.js") : null;
  const today = L.activity.today();
  let failure = null, out = null;
  try {
    app.runInTransaction((tx) => {
      try {
        out = runInTx(tx, user, name, args, today, up);
      } catch (err) {
        failure = err;
        throw err;
      }
    });
  } catch (err) {
    if (up) files.undo(up);
    throw failure || err;
  }
  return out;
}

// settings.maxUploadMb as stored (the model's default when unset).
function maxUploadMb(app, auth) {
  const rec = auth.findMeta(app, "settings");
  const s = rec ? JSON.parse(rec.getString("data") || "{}") : {};
  return typeof s.maxUploadMb === "number" && s.maxUploadMb > 0 ? s.maxUploadMb : 200;
}

// JSON {name, args}, or multipart: part 'op' = JSON {name, args} and file parts f1, f2, ...
// Only upload ops (submit, returnComments) take files, and only as {upload: 'fN'} parts.
function handle(e) {
  const L = libs();
  let up = null;
  try {
    const user = L.auth.currentUser(e);
    const info = e.requestInfo();
    const type = String(e.request.header.get("Content-Type") || "").toLowerCase();
    let body;
    if (type.indexOf("multipart/form-data") === 0) {
      try { body = JSON.parse(String((info.body || {}).op || "")); } catch (_) { throw L.auth.fail(400, "BAD_REQUEST", "The 'op' part must be JSON {name, args}"); }
    } else {
      // A JSON round trip turns Go slices and maps into plain JS arrays and objects.
      body = JSON.parse(JSON.stringify(info.body || {}));
    }
    body = body && typeof body === "object" ? body : {};
    const name = String(body.name || "");
    if (L.EDMS.ops.names().indexOf(name) < 0) throw L.auth.fail(404, "NOT_FOUND", "There is no operation '" + name + "'");
    if (!L.EDMS.ops.allowed(user, name)) throw L.auth.fail(403, "FORBIDDEN", "You are not allowed to do this");
    const files = require(__hooks + "/lib/files.js");
    if (L.EDMS.ops.needsUpload(name)) {
      up = files.begin(e, body.args === undefined ? {} : body.args, maxUploadMb(e.app, L.auth));
      return e.json(200, runOp(e.app, user, name, up.args, up));
    }
    if (files.refs(body.args).length) throw L.auth.fail(400, "BAD_FILE", "The operation " + name + " takes no uploaded files");
    return e.json(200, runOp(e.app, user, name, body.args));
  } catch (err) {
    return sendError(e, err);
  } finally {
    if (up) require(__hooks + "/lib/files.js").cleanup(up);
  }
}

module.exports = { handle: handle, runOp: runOp, runInTx: runInTx, sendError: sendError };
