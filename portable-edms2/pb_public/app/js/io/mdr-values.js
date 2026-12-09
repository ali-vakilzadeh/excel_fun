// MDR migration: reading one cell of a hand-made MDR (trim, Excel noise, dates, multi-line
// cells, result ranking, purpose from the revision code). Pure; no DOM access.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var util = EDMS.util;

  var NOISE = /^(#N\/A|#VALUE!|#REF!|#DIV\/0!|#NAME\?|#NULL!|#NUM!|TRUE|FALSE)$/i;
  var DASH = /^(-+|N\/A|N\\A)$/i;
  var MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  var SERIAL_MIN = 20000, SERIAL_MAX = 80000;

  function str(v) { return v == null ? "" : String(v); }
  function tidy(s) { return str(s).replace(/[ \t ]+/g, " ").trim(); }

  // clean(text) -> {text, blank, dash, misfit}: outer whitespace (tabs too) trimmed, inner runs
  // of spaces and tabs made one space; line breaks are kept (see lines()).
  function clean(v) {
    var t = str(v).split(/\r\n|\r|\n/).map(tidy).join("\n").replace(/^\n+|\n+$/g, "");
    return { text: t, blank: t === "", dash: DASH.test(t), misfit: NOISE.test(t) };
  }

  // lines(text) -> the cell's non-blank lines, each cleaned.
  function lines(v) {
    return str(v).split(/\r\n|\r|\n/).map(tidy).filter(function (s) { return s !== ""; });
  }

  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function isoOf(y, m, d) {
    var s = y + "-" + pad(m) + "-" + pad(d);
    return util.isIsoDate(s) && parseInt(s.slice(8), 10) === d ? s : null;
  }
  function year4(y) { return y.length === 2 ? 2000 + parseInt(y, 10) : parseInt(y, 10); }

  var RE_ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
  var RE_MON = /^(\d{1,2})[-\s\/.]([A-Za-z]{3,9})\.?(?:[-\s\/.,]+(\d{4}|\d{2}))?$/;
  var RE_NUM = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4}|\d{2})$/;
  var RE_SERIAL = /^\d{5}(\.\d+)?$/;

  // dateOrder(texts[]) -> 'dmy' | 'mdy': month-first only when some value's second part is
  // above 12 and none has its first part above 12.
  function dateOrder(texts) {
    var dmy = false, mdy = false;
    (texts || []).forEach(function (t) {
      var m = RE_NUM.exec(clean(t).text);
      if (!m) return;
      if (parseInt(m[1], 10) > 12) dmy = true;
      if (parseInt(m[2], 10) > 12) mdy = true;
    });
    return mdy && !dmy ? "mdy" : "dmy";
  }

  function monthOf(name) {
    var i = MONTHS.indexOf(name.slice(0, 3).toLowerCase());
    return i < 0 ? 0 : i + 1;
  }

  // parseDate(text, order, refIso) -> {iso, guessedYear, misfit}. Blank and '-' / 'N/A' give
  // {iso:null, misfit:false}. A day and month without a year take refIso's year, or the next
  // year when that falls before refIso; without refIso that is a misfit.
  function parseDate(v, order, refIso) {
    var c = clean(v), t = c.text, m;
    var none = { iso: null, guessedYear: false, misfit: false };
    if (c.blank || c.dash) return none;
    var bad = { iso: null, guessedYear: false, misfit: true };
    if ((m = RE_ISO.exec(t))) {
      var a = isoOf(parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10));
      return a ? { iso: a, guessedYear: false, misfit: false } : bad;
    }
    if ((m = RE_MON.exec(t))) {
      var mon = monthOf(m[2]), day = parseInt(m[1], 10);
      if (!mon) return bad;
      if (m[3]) {
        var b = isoOf(year4(m[3]), mon, day);
        return b ? { iso: b, guessedYear: false, misfit: false } : bad;
      }
      if (!refIso || !util.isIsoDate(refIso)) return bad;
      var y = parseInt(refIso.slice(0, 4), 10);
      var guess = isoOf(y, mon, day);
      if (guess && guess < refIso) guess = isoOf(y + 1, mon, day);
      return guess ? { iso: guess, guessedYear: true, misfit: false } : bad;
    }
    if ((m = RE_NUM.exec(t))) {
      var p1 = parseInt(m[1], 10), p2 = parseInt(m[2], 10);
      var d = order === "mdy" ? isoOf(year4(m[3]), p1, p2) : isoOf(year4(m[3]), p2, p1);
      return d ? { iso: d, guessedYear: false, misfit: false } : bad;
    }
    if (RE_SERIAL.test(t)) {
      var n = Math.floor(parseFloat(t));
      if (n < SERIAL_MIN || n > SERIAL_MAX) return bad;
      var ms = Date.UTC(1899, 11, 30) + n * 86400000;
      return { iso: new Date(ms).toISOString().slice(0, 10), guessedYear: false, misfit: false };
    }
    return bad;
  }

  // worst(codes[], rank[]) -> the code ranked first (worst); codes not in the rank come after.
  function worst(codes, rank) {
    var best = null, bestAt = Infinity;
    (codes || []).forEach(function (c) {
      if (c == null || c === "") return;
      var i = (rank || []).indexOf(c);
      if (i < 0) i = 1e6;
      if (i < bestAt) { best = c; bestAt = i; }
    });
    return best;
  }

  function star(v) { var s = str(v); return s.indexOf("**") === 0 ? s : "**" + s; }

  // purposeForRev(rev, purposeList) -> D<digits> IFR, C<digits> IFA, <digits> AFC; '' when the
  // code is anything else or the purpose is not in the project's list.
  function purposeForRev(rev, list) {
    var r = tidy(rev), p = "";
    if (/^D\d+$/i.test(r)) p = "IFR";
    else if (/^C\d+$/i.test(r)) p = "IFA";
    else if (/^\d+$/.test(r)) p = "AFC";
    return p && (list || []).indexOf(p) >= 0 ? p : "";
  }

  // isLetterNo(text): the first line looks like a letter number: letter-led parts joined by
  // '-', '_' or '/', at least three parts, with a digit (LT-HC-26-105).
  function isLetterNo(v) {
    var first = lines(v)[0] || "";
    return /^[A-Za-z][A-Za-z0-9]*([-_\/][A-Za-z0-9]+){2,}$/.test(first) && /\d/.test(first);
  }

  // noteLine(label, text) -> 'Label: value' (lines joined with ' / '), '** Label: "original"'
  // for Excel noise and '-' / 'N/A', or '' for a blank cell.
  function noteLine(label, v) {
    var c = clean(v);
    if (c.blank) return "";
    if (c.misfit || c.dash) return "** " + label + ': "' + c.text + '"';
    return label + ": " + lines(c.text).join(" / ");
  }

  EDMS.mdrValues = {
    clean: clean, lines: lines, dateOrder: dateOrder, parseDate: parseDate, worst: worst,
    star: star, purposeForRev: purposeForRev, isLetterNo: isLetterNo, noteLine: noteLine
  };
})(typeof window !== "undefined" ? window : globalThis);
