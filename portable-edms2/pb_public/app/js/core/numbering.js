// Automatic numbers from settings.numbering patterns such as 'TR-OUT-{0000}'. No DOM access.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  function err(code, msg) { var e = new Error(msg); e.code = code; return e; }
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  // Numbers of all numbered records. Patterns normally differ per key; scanning every
  // numbered collection also avoids clashes when two keys share one pattern.
  function allNumbers(db) {
    var out = [];
    ["transmittals", "commentSheets", "replySheets", "additionRequests"].forEach(function (c) {
      (db[c] || []).forEach(function (r) { if (r.number) out.push(String(r.number)); });
    });
    return out;
  }

  function parsePattern(pattern) {
    var m = /\{(0+)\}/.exec(pattern || "");
    if (!m) throw err("BAD_PATTERN", "Numbering pattern '" + pattern + "' has no {0000} counter");
    var pre = pattern.slice(0, m.index), post = pattern.slice(m.index + m[0].length);
    return {
      width: m[1].length, pre: pre, post: post,
      re: new RegExp("^" + escapeRe(pre) + "(\\d+)" + escapeRe(post) + "$", "i")
    };
  }

  function format(p, n) {
    var s = String(n);
    while (s.length < p.width) s = "0" + s;
    return p.pre + s + p.post;
  }

  // nextNumber(db, 'trIn'|'trOut'|'crs'|'rpl'|'ar', reserved?) -> 1 + highest matching counter,
  // and never at or below db.__numberFloor[key] (numbers of deleted records stay used; the server
  // sets the floor). 'reserved' lists numbers handed out but not yet written (inside one action).
  function nextNumber(db, key, reserved) {
    var pattern = db.settings.numbering[key];
    if (!pattern) throw err("BAD_KEY", "No numbering pattern for '" + key + "'");
    var p = parsePattern(pattern);
    var floor = db.__numberFloor && db.__numberFloor[key];
    var max = typeof floor === "number" && floor > 0 ? Math.floor(floor) : 0;
    allNumbers(db).concat(reserved || []).forEach(function (num) {
      var m = p.re.exec(String(num).trim());
      if (m) { var n = parseInt(m[1], 10); if (n > max) max = n; }
    });
    return format(p, max + 1);
  }

  EDMS.numbering = { nextNumber: nextNumber, parsePattern: parsePattern };
})(typeof window !== "undefined" ? window : globalThis);
