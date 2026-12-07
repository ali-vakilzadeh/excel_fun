// data.js format: 'window.EDMS_DATA = ' + JSON + ';\n'. Readers load it with a <script> tag;
// the editor reads and writes it as text. fromDataJs parses, it never evaluates.
// No DOM access (loads in Node).
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  var PREFIX = "window.EDMS_DATA = ";
  // Whitespace, the assignment, the JSON, one ';', then only whitespace.
  var SHAPE = /^\s*window\.EDMS_DATA\s*=\s*([\s\S]*?)\s*;\s*$/;

  function badFile(message) {
    var e = new Error(message);
    e.code = "BAD_FILE";
    return e;
  }

  function toDataJs(db) {
    return PREFIX + JSON.stringify(db, null, 1) + ";\n";
  }

  // Returns the parsed object. Does not migrate: callers run EDMS.model.migrate(), whose
  // SCHEMA_TOO_NEW error must stay distinct from BAD_FILE.
  function fromDataJs(text) {
    if (typeof text !== "string") throw badFile("data.js content is not text");
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // byte order mark
    var m = SHAPE.exec(text);
    if (!m) throw badFile("This is not a PortableEDMS data file (expected 'window.EDMS_DATA = {...};')");
    var db;
    try { db = JSON.parse(m[1]); } catch (e) { throw badFile("data.js is damaged: " + e.message); }
    if (!db || typeof db !== "object" || Array.isArray(db)) throw badFile("data.js does not hold a database object");
    return db;
  }

  EDMS.serialize = { toDataJs: toDataJs, fromDataJs: fromDataJs, PREFIX: PREFIX };
})(typeof window !== "undefined" ? window : globalThis);
