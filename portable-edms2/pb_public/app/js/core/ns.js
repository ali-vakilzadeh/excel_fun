// EDMS namespace: event bus and small utilities. No DOM access (loads in Node).
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  // ---- event bus -------------------------------------------------------
  var handlers = {};
  EDMS.bus = {
    on: function (event, fn) {
      (handlers[event] = handlers[event] || []).push(fn);
      return function off() {
        var list = handlers[event] || [];
        var i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      };
    },
    emit: function (event, payload) {
      var list = (handlers[event] || []).slice();
      for (var i = 0; i < list.length; i++) list[i](payload);
    }
  };

  // ---- utilities -------------------------------------------------------
  var uidCounter = 0;
  var ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  // Milliseconds at UTC midnight for a valid 'YYYY-MM-DD', otherwise NaN.
  function isoToUtc(s) {
    var m = typeof s === "string" ? ISO_RE.exec(s) : null;
    if (!m) return NaN;
    var y = +m[1], mo = +m[2], d = +m[3];
    var t = Date.UTC(y, mo - 1, d);
    var dt = new Date(t);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return NaN;
    return t;
  }

  var collator = (typeof Intl !== "undefined" && Intl.Collator)
    ? new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
    : null;

  EDMS.util = {
    // prefix + '_' + base36 time + base36 session counter + random; unique within a session.
    uid: function (prefix) {
      uidCounter += 1;
      return prefix + "_" + Date.now().toString(36) + uidCounter.toString(36) +
        Math.random().toString(36).slice(2, 6);
    },

    // Local calendar date as 'YYYY-MM-DD'.
    today: function () {
      var d = new Date();
      return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    },

    isIsoDate: function (s) { return !isNaN(isoToUtc(s)); },

    // Whole days from a to b (b - a), on UTC dates so DST never shifts the count.
    daysBetween: function (a, b) {
      var ta = isoToUtc(a), tb = isoToUtc(b);
      if (isNaN(ta) || isNaN(tb)) return NaN;
      return Math.round((tb - ta) / 86400000);
    },

    // Numeric-aware, case-insensitive compare returning -1|0|1.
    naturalCompare: function (a, b) {
      var sa = a == null ? "" : String(a), sb = b == null ? "" : String(b);
      if (collator) return Math.sign(collator.compare(sa, sb));
      sa = sa.toLowerCase(); sb = sb.toLowerCase();
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    }
  };
})(typeof window !== "undefined" ? window : globalThis);
