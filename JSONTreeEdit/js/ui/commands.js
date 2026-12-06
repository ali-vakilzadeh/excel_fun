/* js/ui/commands.js — New document, insert containers, validate + jump to error */
(function (global) {
  "use strict";

  var JTE = global.JTE = global.JTE || {};

  var UNSAFE = { __proto__: true, constructor: true, prototype: true };

  function isContainer(v) { return v !== null && typeof v === "object"; }
  function has(obj, k) { return Object.prototype.hasOwnProperty.call(obj, k); }

  // ---------- New document ----------

  var NEW_ROOTS = {
    object: function () { return {}; },
    array:  function () { return []; }
  };

  /** Replace the current document with an empty one. kind: "object" | "array". */
  function newDocument(kind) {
    var make = NEW_ROOTS[kind] || NEW_ROOTS.object;
    if (JTE.State.loaded && JTE.State.dirty &&
        !global.confirm("Discard unsaved changes and start a new document?")) {
      return false;
    }
    JTE.State.loadDocument(make(), "untitled.json");
    return true;
  }

  // ---------- Insert ----------

  var KINDS = {
    key:    { label: "key",    base: "newKey" },
    object: { label: "object", base: "newObject" },
    array:  { label: "array",  base: "newArray" },
    table:  { label: "table",  base: "newTable" }
  };

  /**
   * The container that new nodes go into: the selected node when it is an
   * object/array, otherwise the selected node's parent.
   */
  function insertTarget() {
    var sel = JTE.State.getSelection();
    var res = JTE.Path.getByPath(JTE.State.root, sel);
    if (res.found && isContainer(res.value)) return { path: sel, node: res.value };
    if (!sel.length) return null; // root is a scalar
    var parentPath = sel.slice(0, -1);
    var parent = JTE.Path.getByPath(JTE.State.root, parentPath);
    return parent.found && isContainer(parent.value) ? { path: parentPath, node: parent.value } : null;
  }

  function uniqueName(obj, base) {
    var name = base, i = 1;
    while (has(obj, name)) name = base + i++;
    return name;
  }

  /** Ask for comma-separated column names. Returns an array or null on cancel/invalid. */
  function askColumns() {
    var raw = global.prompt("Column names for the new table (comma-separated):", "id, name, value");
    if (raw === null) return null;
    var seen = Object.create(null);
    var cols = raw.split(",").map(function (s) { return s.trim(); }).filter(function (s) {
      if (!s || seen[s]) return false;
      seen[s] = true;
      return true;
    });
    if (!cols.length) { JTE.Toast.error("A table needs at least one column."); return null; }
    var bad = cols.filter(function (c) { return UNSAFE[c]; });
    if (bad.length) { JTE.Toast.error("Column name not allowed: " + bad.join(", ")); return null; }
    return cols;
  }

  function makeValue(kind) {
    if (kind === "object") return {};
    if (kind === "array") return [];
    if (kind === "table") {
      var cols = askColumns();
      if (!cols) return undefined;
      // One blank row: an empty array is not detected as a table.
      var row = {};
      cols.forEach(function (c) { row[c] = ""; });
      return [row];
    }
    return "";
  }

  /**
   * Insert a new key / object / array / table into the selected container
   * (or the selected value's parent) and select it.
   */
  function insert(kind) {
    var spec = KINDS[kind];
    if (!spec) return false;
    if (!JTE.State.loaded) { JTE.Toast.info("Create or load a document first."); return false; }

    var target = insertTarget();
    if (!target) {
      JTE.Toast.warn("The document root is a single value. Use New to start an object or array.");
      return false;
    }

    var key = null;
    if (!Array.isArray(target.node)) {
      var name = global.prompt(
        "Name of the new " + spec.label + " in " + JTE.Path.toString(target.path) + ":",
        uniqueName(target.node, spec.base)
      );
      if (name === null) return false;
      name = name.trim();
      if (!name) { JTE.Toast.error("Name cannot be empty."); return false; }
      if (UNSAFE[name]) { JTE.Toast.error("Name not allowed: " + name); return false; }
      if (has(target.node, name)) { JTE.Toast.error("Key \"" + name + "\" already exists here."); return false; }
      key = name;
    }

    var value = makeValue(kind);
    if (value === undefined) return false;

    var res = JTE.Path.insertByPath(JTE.State.root, target.path, key, value);
    if (!res.ok) { JTE.Toast.error("Could not insert: " + res.reason); return false; }

    JTE.State.notifyChange(target.path, { replace: true });
    JTE.State.setSelection(res.path);
    return true;
  }

  // ---------- Validate ----------

  var FLASH_MS = 2500;

  function flash(el) {
    if (!el) return;
    el.classList.remove("jte-error-flash");
    void el.offsetWidth; // restart the animation if it is already running
    el.classList.add("jte-error-flash");
    setTimeout(function () { el.classList.remove("jte-error-flash"); }, FLASH_MS);
    if (el.scrollIntoView) el.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  /** Field the user typed into that could not be committed (bad number, duplicate key). */
  function findInvalidField() {
    var pane = document.getElementById("detail-pane");
    return pane ? pane.querySelector(".jte-input-invalid") : null;
  }

  /** Select the issue's container and highlight the offending entry in the right pane. */
  function goToIssue(issue) {
    var target = issue.path;
    // Unsafe keys cannot be traversed; walk up until the path resolves.
    while (target.length && !JTE.State.pathResolves(target)) target = target.slice(0, -1);
    JTE.State.setSelection(target);

    var pane = document.getElementById("detail-pane");
    var rowEl = null;
    if (pane && issue.key !== null && issue.key !== undefined) {
      var rows = pane.querySelectorAll("[data-key]");
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].dataset.key === String(issue.key)) { rowEl = rows[i]; break; }
      }
    }
    flash(rowEl || pane);
  }

  /**
   * Validate the document. On failure, navigate to the first problem.
   * Returns { ok, count, message }.
   */
  function validate() {
    if (!JTE.State.loaded) return { ok: false, count: 0, message: "No document loaded." };

    var invalid = findInvalidField();
    if (invalid) {
      flash(invalid.closest("tr") || invalid);
      invalid.focus();
      var fieldMsg = invalid.title && invalid.title !== invalid.value
        ? invalid.title
        : "This field has a value that could not be applied.";
      JTE.Toast.error("Validation failed: " + fieldMsg, 6000);
      return { ok: false, count: 1, message: fieldMsg };
    }

    var res = JTE.Validator.inspect(JTE.State.root);
    if (res.ok) {
      JTE.Toast.success("Document is valid JSON.");
      return { ok: true, count: 0, message: "" };
    }

    var issues = res.issues || [];
    var first = issues[0];
    var msg = first ? first.message : res.problems.join(" ");
    if (first) goToIssue(first);
    var more = issues.length > 1 ? " (" + (issues.length - 1) + " more)" : "";
    JTE.Toast.error("Validation failed: " + msg + more, 8000);
    return { ok: false, count: Math.max(issues.length, 1), message: msg };
  }

  JTE.Commands = {
    newDocument: newDocument,
    insert: insert,
    insertTarget: insertTarget,
    validate: validate
  };
})(window);
