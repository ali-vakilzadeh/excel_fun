// The activity log: one row per login, PIN change, op, record change, status change, snapshot, restore.
function pad(n) { return (n < 10 ? "0" : "") + n; }

// Local date-time of the host, ISO-like: 'YYYY-MM-DDTHH:MM:SS'.
function now() {
  const d = new Date();
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" +
    pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
}

// The host's local date 'YYYY-MM-DD': the server's 'today' for ops and status.
function today() { return now().slice(0, 10); }

// row: {username, role, action, coll?, key?, docNo?, summary, details?}. Use the transaction's app inside a transaction.
function log(app, row) {
  const rec = new Record(app.findCollectionByNameOrId("activity"));
  rec.set("at", row.at || now());
  rec.set("username", row.username || "");
  rec.set("role", row.role || "");
  rec.set("action", row.action);
  rec.set("coll", row.coll || "");
  rec.set("key", row.key || "");
  rec.set("docNo", row.docNo || "");
  rec.set("summary", String(row.summary || "").slice(0, 2000));
  rec.set("details", row.details === undefined ? null : row.details);
  app.save(rec);
  return rec;
}

const COLS = ["id", "at", "username", "role", "action", "coll", "key", "docNo", "summary", "details"];
const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

// Many rows at once, as multi-row INSERTs of 100: for the status rows of an op that moves every
// document (a settings change on a big project), where one app.save per row costs seconds.
function logMany(app, rows) {
  const at = now();
  for (let i = 0; i < rows.length; i += 100) {
    const params = {};
    const values = rows.slice(i, i + 100).map((row, j) => {
      const v = [$security.randomStringWithAlphabet(15, ID_CHARS), row.at || at, row.username || "", row.role || "",
        row.action, row.coll || "", row.key || "", row.docNo || "", String(row.summary || "").slice(0, 2000),
        row.details === undefined ? null : JSON.stringify(row.details)];
      return "(" + v.map((x, k) => { const n = "p" + j + "_" + k; params[n] = x; return "{:" + n + "}"; }).join(", ") + ")";
    });
    app.db().newQuery("INSERT INTO activity (" + COLS.map((c) => "[[" + c + "]]").join(", ") + ") VALUES " + values.join(", ")).bind(params).execute();
  }
}

// The latest status rows, newest first (rows of one second in the order they were written).
// limit: 1..200, anything else 50.
function recentStatus(app, limit) {
  const n = Math.floor(Number(limit));
  const take = n >= 1 ? Math.min(n, 200) : 50;
  const m = new DynamicModel({ j: "" });
  app.db().newQuery("SELECT json_group_array(json_object('r', r, 'id', id, 'at', at, 'username', username, 'role', role, " +
    "'docNo', docNo, 'key', [[key]], 'summary', summary, 'details', json(CASE WHEN details IS NULL OR details = '' THEN 'null' ELSE details END))) AS j " +
    "FROM (SELECT rowid AS r, * FROM activity WHERE action = 'status' ORDER BY at DESC, rowid DESC LIMIT {:n})").bind({ n: take }).one(m);
  const rows = JSON.parse(m.j || "[]");
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.r - a.r));
  rows.forEach((row) => { delete row.r; });
  return rows;
}

module.exports = { log: log, logMany: logMany, recentStatus: recentStatus, now: now, today: today };
