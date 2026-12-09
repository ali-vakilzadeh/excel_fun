// The db in PocketBase: load the whole v1-shaped db, and persist one op's changes from the journal.
// Every call takes the app to use: inside a transaction that is the transaction's app, never $app.
const COLLS = ["documents", "revisions", "transmittals", "commentSheets", "replySheets", "additionRequests"];
const LABELS = {
  documents: "document", revisions: "revision", transmittals: "transmittal",
  commentSheets: "comment sheet", replySheets: "reply sheet", additionRequests: "addition request"
};

function core() { return require(__hooks + "/lib/core.js")(); }
function auth() { return require(__hooks + "/lib/auth.js"); }
function activity() { return require(__hooks + "/lib/activity.js"); }

// One text value from SQL (the first column, named j).
function queryText(app, sql) {
  const m = new DynamicModel({ j: "" });
  app.db().newQuery(sql).one(m);
  return m.j;
}

function metaOf(app) {
  const rec = auth().findMeta(app, "meta");
  const m = rec ? JSON.parse(rec.getString("data") || "{}") : {};
  return { version: m.version || 0, numberFloor: m.numberFloor || {}, schemaVersion: m.schemaVersion || 2 };
}

function version(app) { return metaOf(app).version; }

// The whole db, migrated, with the runtime fields __journal and __numberFloor. Rows load in
// insertion (rowid) order, which is the order the model appended them.
function loadDb(app) {
  const EDMS = core();
  const meta = metaOf(app);
  const settingsRec = auth().findMeta(app, "settings");
  const db = { schemaVersion: meta.schemaVersion, settings: JSON.parse(settingsRec.getString("data")) };
  COLLS.forEach((c) => {
    const list = JSON.parse(queryText(app, "SELECT json_group_array(json(data)) AS j FROM (SELECT data FROM " + c + " ORDER BY rowid)") || "[]");
    db[c] = list.filter((r) => r && typeof r === "object");
  });
  EDMS.model.migrate(db);
  db.__journal = [];
  db.__numberFloor = meta.numberFloor;
  return db;
}

function findByKey(app, coll, key) {
  try { return app.findFirstRecordByData(coll, "key", key); } catch (_) { return null; }
}

// What a person calls the record: D-001, D-001 Rev B, TR-OUT-0003.
function nameOf(coll, rec, docNo) {
  if (rec.number) return String(rec.number);
  if (coll === "documents") return String(rec.docNo || rec.id);
  if (coll === "revisions") return docNo + " Rev " + rec.rev;
  return String(rec.id);
}

// persist(app, db, settingsBeforeJson, user, ctx{today, quietStatus}) -> {version}. Writes the
// journal's upserts and removes with one activity row each, the settings, every affected
// document's lastState (with a 'status' row when a known state changed), the number floor and
// the version. quietStatus (the MDR migration): no activity rows at all (the caller logs one
// summary row), lastState still written, and records the op added are not looked up first.
function persist(app, db, settingsBefore, user, ctx) {
  const EDMS = core();
  let log = activity().log;
  const ch = EDMS.journal.changes(db, settingsBefore);
  const byId = Object.create(null);
  db.documents.forEach((d) => { byId[d.id] = d; });
  const who = { username: user.username, role: user.role };
  function docNoOf(coll, rec) {
    if (coll === "documents") return String(rec.docNo || "");
    if (rec.docId) return byId[rec.docId] ? String(byId[rec.docId].docNo) : "";
    if (coll === "transmittals" && (rec.items || []).length === 1 && byId[rec.items[0].docId]) return String(byId[rec.items[0].docId].docNo);
    if (coll === "additionRequests") return String((rec.fields && rec.fields.docNo) || "");
    return "";
  }
  function row(action, coll, key, docNo, verb, what, details) {
    return Object.assign({ action: action, coll: coll, key: key, docNo: docNo, details: details,
      summary: user.username + " " + verb + " " + LABELS[coll] + " " + what }, who);
  }

  const quiet = !!(ctx && ctx.quietStatus);
  if (quiet) log = function () {};
  // quiet: the records the op added go in with one INSERT per collection, in journal order
  // (loadDb reads in rowid order), as restore writes them.
  if (quiet) {
    const added = Object.create(null);
    ch.upserts.forEach((u) => { if (u.added) (added[u.coll] = added[u.coll] || []).push(u.rec); });
    Object.keys(added).forEach((c) => {
      app.db().newQuery("INSERT INTO " + c + " (id, [[key]], data) SELECT substr(lower(hex(randomblob(8))), 1, 15), " +
        "CAST(json_extract(j.value, '$.id') AS TEXT), json(j.value) FROM json_each({:rows}) AS j ORDER BY j.key")
        .bind({ rows: JSON.stringify(added[c]) }).execute();
    });
  }
  ch.upserts.forEach((u) => {
    if (quiet && u.added) return;
    let rec = findByKey(app, u.coll, u.rec.id);
    const isNew = !rec;
    if (isNew) {
      rec = new Record(app.findCollectionByNameOrId(u.coll));
      rec.set("key", u.rec.id);
    }
    rec.set("data", u.rec);
    app.save(rec);
    const docNo = docNoOf(u.coll, u.rec);
    log(app, row(isNew ? "create" : "update", u.coll, u.rec.id, docNo, isNew ? "created" : "updated", nameOf(u.coll, u.rec, docNo), { rec: u.rec }));
  });

  ch.removes.forEach((r) => {
    const rec = findByKey(app, r.coll, r.id);
    if (!rec) return;
    const old = JSON.parse(rec.getString("data") || "{}");
    app.delete(rec);
    const docNo = docNoOf(r.coll, old);
    log(app, row("delete", r.coll, r.id, docNo, "deleted", nameOf(r.coll, old, docNo), { rec: old }));
  });

  if (ch.settingsChanged) {
    const before = JSON.parse(settingsBefore);
    const keys = Object.keys(db.settings).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(db.settings[k]));
    auth().setMeta(app, "settings", db.settings);
    log(app, Object.assign({ action: "update", coll: "settings", key: "settings", summary: user.username + " changed the settings (" + keys.join(", ") + ")", details: { changed: keys } }, who));
  }

  // lastState: every affected document (all of them when settings changed). The changed labels
  // go in with one UPDATE and the status rows in bulk: a settings change can move every document.
  let states = Object.create(null);
  if (ch.docIds === "all") states = EDMS.status.all(db, ctx.today);
  else ch.docIds.forEach((id) => { if (byId[id]) states[id] = EDMS.status.of(db, id, ctx.today); });
  const ids = Object.keys(states);
  if (ids.length) {
    const current = JSON.parse(queryText(app, "SELECT json_group_object(key, lastState) AS j FROM documents") || "{}");
    const changed = {}, moves = [];
    ids.forEach((id) => {
      const label = states[id].stateLabel;
      const old = current[id] || "";
      if (old === label) return;
      changed[id] = label;
      if (!old) return;   // a new document: no change to report
      const docNo = String(byId[id].docNo);
      moves.push(Object.assign({ action: "status", coll: "documents", key: id, docNo: docNo,
        summary: docNo + ": " + old + " → " + label, details: { from: old, to: label } }, who));
    });
    if (Object.keys(changed).length) {
      app.db().newQuery("UPDATE documents SET lastState = j.value FROM json_each({:m}) AS j WHERE documents.key = j.key")
        .bind({ m: JSON.stringify(changed) }).execute();
    }
    if (!quiet) activity().logMany(app, moves);
  }

  // Numbers handed out stay used even if their record is deleted or a restore goes back.
  const meta = metaOf(app);
  const floor = Object.assign({}, meta.numberFloor);
  Object.keys(db.settings.numbering || {}).forEach((key) => {
    let p;
    try { p = EDMS.numbering.parsePattern(db.settings.numbering[key]); } catch (_) { return; }
    ch.upserts.forEach((u) => {
      const m = u.rec.number ? p.re.exec(String(u.rec.number).trim()) : null;
      const n = m ? parseInt(m[1], 10) : 0;
      if (n > (floor[key] || 0)) floor[key] = n;
    });
  });
  meta.version += 1;
  meta.numberFloor = floor;
  auth().setMeta(app, "meta", meta);
  return { version: meta.version };
}

// The whole db with version, today and user, as JSON text built by SQLite in one statement:
// one consistent state, and no record is parsed in the JS VM (27 MB for 10,000 documents took
// 7 s the slow way). Records are sent as stored: every write path stores migrated records.
function wholeDbText(app, user) {
  const EDMS = core();
  const coll = (c) => "'" + c + "', json((SELECT json_group_array(json(data)) FROM (SELECT data FROM " + c +
    " WHERE json_type(data) = 'object' ORDER BY rowid)))";
  const m = new DynamicModel({ j: "" });
  app.db().newQuery("SELECT json_object('db', json_object('schemaVersion', {:sv}, 'settings', json(s.data), " +
    COLLS.map(coll).join(", ") + "), 'version', coalesce(json_extract(m.data, '$.version'), 0), " +
    "'today', {:today}, 'user', json({:user})) AS j FROM edms_meta AS m, edms_meta AS s WHERE m.[[key]] = 'meta' AND s.[[key]] = 'settings'")
    .bind({ sv: EDMS.model.SCHEMA_VERSION, today: activity().today(), user: JSON.stringify(user) }).one(m);
  return m.j;
}

// The caller's v1-shaped db (spec 14) as JSON text: {db, version, today, user}. Read outside a
// transaction so readers never wait for a writer. A vendor's part is cut from the loaded db;
// the loads are separate statements, so when the version moved during the load (an op
// committed in between), read again, at most 3 times, to hand out one consistent state.
function readDbText(app, user) {
  const EDMS = core();
  if (EDMS.roles.readsAll(user) && metaOf(app).schemaVersion === EDMS.model.SCHEMA_VERSION) return wholeDbText(app, user);
  let db = null, v = version(app);
  for (let i = 0; i < 3; i++) {
    db = loadDb(app);
    const after = version(app);
    if (after === v) break;
    v = after;
  }
  return JSON.stringify({ db: EDMS.scope.forUser(db, user), version: v, today: activity().today(), user: user });
}

module.exports = { COLLS: COLLS, loadDb: loadDb, readDbText: readDbText, persist: persist, version: version, metaOf: metaOf, findByKey: findByKey };
