// Daily snapshots of the project data and restore (spec 13). A snapshot is a JSON file in
// snapshots/: edms-YYYYMMDD.json (daily, newest 7 kept), before-restore-YYYYMMDD-HHMMSS.json
// (taken before each restore, newest 3 kept) or before-import-YYYYMMDD-HHMMSS.json (taken before
// the MDR migration, newest 3 kept). It holds settings and the data collections, never
// users, PINs, the activity log or files. The file starts with a small header (format, kind,
// takenAt, counts) so the list reads only the first bytes of each file.
const DAILY_RE = /^edms-([0-9]{8})[.]json$/;
const BEFORE_RE = /^before-restore-([0-9]{8}-[0-9]{6})(?:-([0-9]+))?[.]json$/;
const IMPORT_RE = /^before-import-([0-9]{8}-[0-9]{6})(?:-([0-9]+))?[.]json$/;
const KEEP = { daily: 7, "before-restore": 3, "before-import": 3 };
const HEAD_BYTES = 1024;
const FORMAT = "edms2-snapshot";

function libs() {
  return {
    EDMS: require(__hooks + "/lib/core.js")(),
    auth: require(__hooks + "/lib/auth.js"),
    store: require(__hooks + "/lib/store.js"),
    activity: require(__hooks + "/lib/activity.js"),
    paths: require(__hooks + "/lib/paths.js")
  };
}

// 'daily' | 'before-restore' | 'before-import' | '' (not a snapshot file name).
function kindOf(name) {
  if (DAILY_RE.test(name)) return "daily";
  if (BEFORE_RE.test(name)) return "before-restore";
  if (IMPORT_RE.test(name)) return "before-import";
  return "";
}

// Sorts names of one kind oldest first: by the date (and time) in the name, then the suffix.
function sortKey(name) {
  const d = DAILY_RE.exec(name);
  if (d) return d[1];
  const b = BEFORE_RE.exec(name) || IMPORT_RE.exec(name);
  return b ? b[1] + "-" + ("000" + (b[2] || "0")).slice(-4) : "";
}

function exists(p) {
  try { $os.stat(p); return true; } catch (_) { return false; }
}

// The snapshot files in the folder, by kind.
function names() {
  const dir = libs().paths.snapshots();
  let entries = [];
  try { entries = $os.readDir(dir); } catch (_) { return []; }
  return entries.map((e) => e.name()).filter((n) => kindOf(n) !== "");
}

function counts(app, colls) {
  const out = {};
  colls.forEach((c) => {
    const m = new DynamicModel({ n: 0 });
    app.db().newQuery("SELECT count(*) AS n FROM " + c).one(m);
    out[c] = m.n;
  });
  return out;
}

// The snapshot as JSON text built by SQLite: the records are never parsed in the JS VM.
function snapshotText(app, kind, takenAt) {
  const L = libs();
  const cnt = "json_object(" + L.store.COLLS.map((c) => "'" + c + "', (SELECT count(*) FROM " + c + ")").join(", ") + ")";
  const coll = (c) => "'" + c + "', json((SELECT json_group_array(json(data)) FROM (SELECT data FROM " + c +
    " WHERE json_type(data) = 'object' ORDER BY rowid)))";
  const m = new DynamicModel({ j: "" });
  app.db().newQuery("SELECT json_object('format', {:format}, 'kind', {:kind}, 'takenAt', {:at}, " +
    "'documentCount', (SELECT count(*) FROM documents), 'counts', json(" + cnt + "), 'schemaVersion', {:sv}, " +
    "'settings', json(s.data), " + L.store.COLLS.map(coll).join(", ") + ") AS j " +
    "FROM edms_meta AS s WHERE s.[[key]] = 'settings'")
    .bind({ format: FORMAT, kind: kind, at: takenAt, sv: L.store.metaOf(app).schemaVersion }).one(m);
  return m.j;
}

// Deletes the oldest files of each kind beyond KEEP.
function prune() {
  const dir = libs().paths.snapshots();
  Object.keys(KEEP).forEach((kind) => {
    const list = names().filter((n) => kindOf(n) === kind).sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
    list.slice(0, Math.max(0, list.length - KEEP[kind])).forEach((n) => {
      try { $os.remove(dir + "/" + n); } catch (_) { /* gone already */ }
    });
  });
}

// take(app, kind, user?) -> {name, taken}. A daily snapshot is skipped when today's file exists.
// Writes a temp file and renames it, then logs a 'snapshot' row and prunes.
function take(app, kind, user) {
  const L = libs();
  const dir = L.paths.snapshots();
  const at = L.activity.now();
  const stamp = at.slice(0, 10).replace(/-/g, "");
  let name;
  if (kind === "daily") {
    name = "edms-" + stamp + ".json";
  } else if (kind === "before-restore" || kind === "before-import") {
    const base = kind + "-" + stamp + "-" + at.slice(11).replace(/:/g, "");
    name = base + ".json";
    for (let i = 2; exists(dir + "/" + name); i++) name = base + "-" + i + ".json";
  } else {
    throw L.auth.fail(400, "BAD_SNAPSHOT", "Unknown snapshot kind '" + kind + "'");
  }
  if (kind === "daily" && exists(dir + "/" + name)) {
    prune();
    return { name: name, taken: false };
  }
  $os.mkdirAll(dir, 0o755);
  const text = snapshotText(app, kind, at);
  const tmp = dir + "/" + name + ".tmp";
  $os.writeFile(tmp, text, 0o644);
  $os.rename(tmp, dir + "/" + name);
  const head = headOf(text);
  const who = user || { username: "system", role: "" };
  L.activity.log(app, { username: who.username, role: who.role, action: "snapshot",
    summary: (kind === "daily" ? "Daily snapshot " : kind === "before-import" ? "Snapshot before the MDR migration " : "Snapshot before restore ") + name + " taken (" + head.documents + " documents)",
    details: { name: name, kind: kind, documents: head.documents, counts: head.counts } });
  prune();
  return { name: name, taken: true };
}

// {takenAt, documents, counts} from the start of a snapshot's text.
function headOf(text) {
  const s = String(text || "");
  const at = /"takenAt":"([^"]*)"/.exec(s);
  const docs = /"documentCount":([0-9]+)/.exec(s);
  const cnt = /"counts":([{][^}]*[}])/.exec(s);
  let c = null;
  try { c = cnt ? JSON.parse(cnt[1]) : null; } catch (_) { c = null; }
  return { takenAt: at ? at[1] : "", documents: docs ? parseInt(docs[1], 10) : null, counts: c };
}

function readHead(dir, name) {
  const f = $os.openInRoot(dir, name);
  try { return headOf(toString(f, HEAD_BYTES)); } finally { f.close(); }
}

// [{name, takenAt, documents, kind}], newest first. A file without a readable header is listed
// with the date in its name and no count.
function list() {
  const dir = libs().paths.snapshots();
  return names().map((n) => {
    let h = { takenAt: "", documents: null };
    try { h = readHead(dir, n); } catch (_) { /* unreadable: name only */ }
    const k = sortKey(n);
    const fromName = k.slice(0, 4) + "-" + k.slice(4, 6) + "-" + k.slice(6, 8) +
      (k.length > 8 ? "T" + k.slice(9, 11) + ":" + k.slice(11, 13) + ":" + k.slice(13, 15) : "T00:00:00");
    return { name: n, takenAt: h.takenAt || fromName, documents: h.documents, kind: kindOf(n) };
  }).sort((a, b) => (a.takenAt < b.takenAt ? 1 : a.takenAt > b.takenAt ? -1 : (sortKey(a.name) < sortKey(b.name) ? 1 : -1)));
}

// The restored db, migrated, after the file's shape was checked. Nothing is written yet.
function readSnapshot(name) {
  const L = libs();
  if (!kindOf(String(name || ""))) throw L.auth.fail(400, "BAD_SNAPSHOT", "'" + name + "' is not a snapshot name");
  const p = L.paths.snapshots() + "/" + name;
  if (!exists(p)) throw L.auth.fail(404, "NOT_FOUND", "There is no snapshot " + name);
  let data;
  try { data = JSON.parse(toString($os.readFile(p))); } catch (_) { throw L.auth.fail(400, "BAD_SNAPSHOT", "Snapshot " + name + " is not valid JSON"); }
  const bad = !data || typeof data !== "object" || data.format !== FORMAT || !data.settings || typeof data.settings !== "object" ||
    Array.isArray(data.settings) || L.store.COLLS.some((c) => !Array.isArray(data[c]));
  if (bad) throw L.auth.fail(400, "BAD_SNAPSHOT", "Snapshot " + name + " is not a PortableEDMS 2 snapshot");
  const db = { schemaVersion: data.schemaVersion, settings: data.settings };
  L.store.COLLS.forEach((c) => {
    db[c] = data[c].filter((r) => r && typeof r === "object" && r.id != null && String(r.id) !== "");
  });
  try { L.EDMS.model.migrate(db); } catch (err) { throw L.auth.fail(400, "BAD_SNAPSHOT", String(err.message || err)); }
  return db;
}

// The highest counter per numbering key in db's numbered records (the keys of db.settings.numbering).
function highestNumbers(EDMS, db) {
  const out = {};
  const nums = [];
  ["transmittals", "commentSheets", "replySheets", "additionRequests"].forEach((c) => {
    db[c].forEach((r) => { if (r.number) nums.push(String(r.number).trim()); });
  });
  Object.keys(db.settings.numbering || {}).forEach((key) => {
    let p;
    try { p = EDMS.numbering.parsePattern(db.settings.numbering[key]); } catch (_) { return; }
    nums.forEach((n) => {
      const m = p.re.exec(n);
      const v = m ? parseInt(m[1], 10) : 0;
      if (v > (out[key] || 0)) out[key] = v;
    });
  });
  return out;
}

// restore(app, admin, name) -> {name, beforeRestore, before, after, version}. Takes a
// before-restore snapshot, then in one transaction replaces the data collections and the
// settings, sets every lastState (no status rows), raises the number floor and the version, and
// writes one 'restore' activity row. Users, PINs and the activity log are not touched.
function restore(app, admin, name) {
  const L = libs();
  const db = readSnapshot(name);
  const today = L.activity.today();
  const states = L.EDMS.status.all(db, today);
  const labels = {};
  Object.keys(states).forEach((id) => { labels[id] = states[id].stateLabel; });
  const high = highestNumbers(L.EDMS, db);
  const beforeRestore = take(app, "before-restore", admin).name;
  return L.auth.inTransaction(app, (tx) => {
    const before = counts(tx, L.store.COLLS);
    L.store.COLLS.forEach((c) => {
      tx.db().newQuery("DELETE FROM " + c).execute();
      if (!db[c].length) return;
      tx.db().newQuery("INSERT INTO " + c + " (id, [[key]], data) SELECT substr(lower(hex(randomblob(8))), 1, 15), " +
        "CAST(json_extract(j.value, '$.id') AS TEXT), json(j.value) FROM json_each({:rows}) AS j ORDER BY j.key")
        .bind({ rows: JSON.stringify(db[c]) }).execute();
    });
    if (db.documents.length) {
      tx.db().newQuery("UPDATE documents SET lastState = j.value FROM json_each({:m}) AS j WHERE documents.[[key]] = j.key")
        .bind({ m: JSON.stringify(labels) }).execute();
    }
    L.auth.setMeta(tx, "settings", db.settings);
    const meta = L.store.metaOf(tx);
    const floor = Object.assign({}, meta.numberFloor);
    Object.keys(high).forEach((k) => { if (high[k] > (floor[k] || 0)) floor[k] = high[k]; });
    meta.numberFloor = floor;
    meta.version += 1;
    meta.schemaVersion = L.EDMS.model.SCHEMA_VERSION;
    L.auth.setMeta(tx, "meta", meta);
    const after = counts(tx, L.store.COLLS);
    L.activity.log(tx, { username: admin.username, role: admin.role, action: "restore",
      summary: admin.username + " restored snapshot " + name + " (the data before it is in " + beforeRestore + ")",
      details: { name: name, beforeRestore: beforeRestore, before: before, after: after } });
    return { name: name, beforeRestore: beforeRestore, before: before, after: after, version: meta.version };
  });
}

module.exports = { take: take, list: list, restore: restore, prune: prune, kindOf: kindOf, headOf: headOf };
