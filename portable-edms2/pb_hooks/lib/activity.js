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

const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const ROW_KEYS = ["id", "at", "username", "role", "action", "coll", "key", "docNo", "summary", "details"];

// The log for the viewer: q {from?, to? (YYYY-MM-DD, inclusive), username? (part of it, any
// case), action?, page? (1..), perPage? (1..500, default 50)} -> {items, page, perPage, totalItems},
// newest first. Values go in as bound parameters only.
function search(app, q) {
  const fail = require(__hooks + "/lib/auth.js").fail;
  const str = (k) => String(q[k] == null ? "" : q[k]).trim();
  const from = str("from"), to = str("to"), username = str("username"), action = str("action");
  if ((from && !DATE_RE.test(from)) || (to && !DATE_RE.test(to))) throw fail(400, "BAD_REQUEST", "Dates must be YYYY-MM-DD");
  const page = Math.max(1, Math.floor(Number(str("page"))) || 1);
  const per = Math.floor(Number(str("perPage")));
  const perPage = per >= 1 ? Math.min(per, 500) : 50;
  const where = [], exprs = [], params = {};
  if (from) { where.push("at >= {:from}"); params.from = from + "T00:00:00"; exprs.push($dbx.exp("at >= {:from}", { from: params.from })); }
  if (to) { where.push("at <= {:to}"); params.to = to + "T23:59:59"; exprs.push($dbx.exp("at <= {:to}", { to: params.to })); }
  if (username) { where.push("username ~ {:username}"); params.username = username; exprs.push($dbx.like("username", username)); }
  if (action) { where.push("action = {:action}"); params.action = action; exprs.push($dbx.hashExp({ action: action })); }
  const recs = app.findRecordsByFilter("activity", where.join(" && "), "-at,-@rowid", perPage, (page - 1) * perPage, params);
  const items = recs.map((r) => {
    const o = {};
    ROW_KEYS.forEach((k) => { o[k] = k === "details" ? JSON.parse(JSON.stringify(r.get("details") || null)) : r.getString(k); });
    return o;
  });
  return { items: items, page: page, perPage: perPage, totalItems: app.countRecords("activity", ...exprs) };
}

module.exports = { log: log, logMany: logMany, recentStatus: recentStatus, search: search, now: now, today: today };
