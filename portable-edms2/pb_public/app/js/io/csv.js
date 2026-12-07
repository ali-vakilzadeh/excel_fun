// CSV codec: decode bytes, sniff delimiter, RFC 4180 parse and stringify. No DOM access.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  function err(code, msg) { var e = new Error(msg); e.code = code; return e; }
  function stripBom(s) { return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s; }

  function decoder(label, fatal) {
    try { return new g.TextDecoder(label, fatal ? { fatal: true } : undefined); }
    catch (e) { throw err("BAD_ENCODING", "Unknown text encoding '" + label + "'"); }
  }

  // bytes: Uint8Array. encoding 'auto' detects BOMs, then tries strict UTF-8,
  // then falls back to windows-1252 (Excel's "CSV (Comma delimited)" on Western Windows).
  function decode(bytes, encoding) {
    var b = bytes;
    var enc = (encoding || "auto").toLowerCase();
    if (enc !== "auto") return stripBom(decoder(enc).decode(b));
    if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return stripBom(decoder("utf-8").decode(b));
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return stripBom(decoder("utf-16le").decode(b));
    if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return stripBom(decoder("utf-16be").decode(b));
    try {
      return stripBom(decoder("utf-8", true).decode(b));
    } catch (e) {
      if (e && e.code === "BAD_ENCODING") throw e;
      return decoder("windows-1252").decode(b);
    }
  }

  var CANDIDATES = [",", ";", "\t"];

  // Count unquoted occurrences of each candidate in the first 5 records; the delimiter whose
  // count is non-zero in the header and equal in the most records wins (ties: higher count).
  function sniffDelimiter(text) {
    text = stripBom(text || "");
    var lines = [], counts = {}, inQ = false, i, ch;
    function newLine() { var c = {}; CANDIDATES.forEach(function (d) { c[d] = 0; }); return c; }
    counts = newLine();
    for (i = 0; i < text.length && lines.length < 5; i++) {
      ch = text[i];
      if (ch === '"') inQ = !inQ;
      else if (!inQ && (ch === "\n" || ch === "\r")) {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        lines.push(counts); counts = newLine();
      } else if (!inQ && counts[ch] !== undefined) counts[ch]++;
    }
    if (lines.length < 5 && !inQ) lines.push(counts);
    var best = ",", bestScore = -1, bestCount = 0;
    CANDIDATES.forEach(function (d) {
      var head = lines[0] ? lines[0][d] : 0;
      if (!head) return;
      var score = lines.filter(function (l) { return l[d] === head; }).length;
      if (score > bestScore || (score === bestScore && head > bestCount)) {
        best = d; bestScore = score; bestCount = head;
      }
    });
    return best;
  }

  // RFC 4180 parser: quoted fields, "" escapes, delimiters and CR/LF inside quotes,
  // CRLF / LF / CR record ends. A trailing empty line is dropped.
  function parse(text, delimiter) {
    text = stripBom(text || "");
    var d = delimiter || ",";
    var rows = [], row = [], field = "", inQ = false, i = 0, n = text.length, ch;
    while (i < n) {
      ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"' && field === "") { inQ = true; i++; continue; }
      if (ch === d) { row.push(field); field = ""; i++; continue; }
      if (ch === "\r" || ch === "\n") {
        row.push(field); rows.push(row); row = []; field = "";
        i += (ch === "\r" && text[i + 1] === "\n") ? 2 : 1;
        continue;
      }
      field += ch; i++;
    }
    if (field !== "" || row.length || inQ) { row.push(field); rows.push(row); }
    return rows;
  }

  function cell(v, d) {
    var s = v == null ? "" : String(v);
    if (s.indexOf(d) >= 0 || /["\r\n]/.test(s) || /^\s|\s$/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  // rows -> CSV text with CRLF line ends; BOM by default so Excel reads UTF-8.
  function stringify(rows, opts) {
    opts = opts || {};
    var d = opts.delimiter || ",";
    var out = rows.map(function (r) { return r.map(function (v) { return cell(v, d); }).join(d); }).join("\r\n");
    if (rows.length) out += "\r\n";
    return (opts.bom === false ? "" : String.fromCharCode(0xFEFF)) + out;
  }

  EDMS.csv = { decode: decode, sniffDelimiter: sniffDelimiter, parse: parse, stringify: stringify };
})(typeof window !== "undefined" ? window : globalThis);
