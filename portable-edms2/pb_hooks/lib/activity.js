// The activity log: one row per login, PIN change, op, record change, status change, snapshot, restore.
function pad(n) { return (n < 10 ? "0" : "") + n; }

// Local date-time of the host, ISO-like: 'YYYY-MM-DDTHH:MM:SS'.
function now() {
  const d = new Date();
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" +
    pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
}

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

module.exports = { log: log, now: now };
