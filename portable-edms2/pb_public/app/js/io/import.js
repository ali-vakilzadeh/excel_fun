// MDL import: suggest a column mapping, preview, and apply (upsert by document number).
// No DOM access.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var model = EDMS.model, util = EDMS.util;

  var BUILTINS = ["docNo", "title", "originator", "docClass", "targetFinal", "manHours"];
  var ALIASES = {
    docNo: ["Doc No", "Document No", "Document Number", "DocNo"],
    title: ["Title"],
    originator: ["Originator", "Vendor"],
    docClass: ["Class", "Doc Class"],
    targetFinal: ["Final Status", "Target"],
    manHours: ["Man-hours", "Man Hours", "MH", "Manhours"]
  };

  function key(s) { return String(s == null ? "" : s).toLowerCase().replace(/\s+/g, ""); }
  function cellText(v) { return String(v == null ? "" : v).trim(); }
  function findCi(list, value) {
    var k = value.toUpperCase();
    for (var i = 0; i < list.length; i++) if (String(list[i]).toUpperCase() === k) return list[i];
    return null;
  }

  // headers -> {header: targetKey}; targetKey is a builtin, 'cfNN', 'new' or 'skip'.
  function suggestMapping(db, headers) {
    var out = {}, used = {};
    var fields = db.settings.customFields;
    headers.forEach(function (h) {
      var k = key(h), target = null;
      if (!k) target = "skip";
      for (var b = 0; !target && b < BUILTINS.length; b++) {
        if (ALIASES[BUILTINS[b]].some(function (a) { return key(a) === k; })) target = BUILTINS[b];
      }
      for (var f = 0; !target && f < fields.length; f++) if (key(fields[f].label) === k) target = fields[f].id;
      if (!target) target = "new";
      if (target !== "new" && target !== "skip" && used[target]) target = "skip";
      used[target] = true;
      out[h] = target;
    });
    return out;
  }

  function checkCustom(field, value) {
    if (field.type === "date" && !util.isIsoDate(value)) return field.label + " '" + value + "' is not a YYYY-MM-DD date";
    if (field.type === "number" && !isFinite(Number(value))) return field.label + " '" + value + "' is not a number";
    if (field.type === "list" && field.options && field.options.length && findCi(field.options, value) === null) {
      return field.label + " '" + value + "' is not one of: " + field.options.join(", ");
    }
    return null;
  }

  // With createParties false an originator must name (or code) an originator party or reviewer A's
  // party; returns that party's id or null.
  function knownOriginator(db, value) {
    var k = key(value), agent = db.settings.reviewers.A.partyId;
    var p = db.settings.parties.filter(function (x) {
      return (x.kind === "originator" || x.id === agent) && (key(x.name) === k || (x.code && key(x.code) === k));
    })[0];
    return p ? p.id : null;
  }

  // Works out everything an import would do without touching db.
  // opts.createParties (default true): false turns unknown or blank originators into row errors.
  function plan(db, table, mapping, opts) {
    var s = db.settings;
    var createParties = !(opts && opts.createParties === false);
    var summary = { creates: 0, updates: 0, newFields: [], newParties: [], errors: [] };
    var headers = (table && table[0]) || [];
    var cols = {};              // builtin -> column index
    var customCols = [];        // [{col, ref}] ref = existing field or {label} for a new one
    var fatal = [];
    var newByKey = {};

    headers.forEach(function (h, col) {
      var t = mapping[h];
      if (!t || t === "skip") return;
      if (BUILTINS.indexOf(t) >= 0) {
        if (cols[t] !== undefined) fatal.push("Two columns are mapped to '" + t + "'");
        cols[t] = col;
      } else if (t === "new") {
        var label = cellText(h);
        if (!label) { fatal.push("Column " + (col + 1) + " has no header, so no field can be created for it"); return; }
        var existing = s.customFields.find(function (f) { return key(f.label) === key(label); });
        if (existing) { customCols.push({ col: col, ref: existing }); return; }
        if (!newByKey[key(label)]) {
          newByKey[key(label)] = { label: label, type: "text", options: [] };
          summary.newFields.push(label);
        }
        customCols.push({ col: col, ref: newByKey[key(label)] });
      } else {
        var field = s.customFields.find(function (f) { return f.id === t; });
        if (!field) fatal.push("Column '" + h + "' is mapped to unknown field '" + t + "'");
        else customCols.push({ col: col, ref: field });
      }
    });
    if (cols.docNo === undefined) fatal.push("No column is mapped to Doc No");
    if (s.customFields.length + summary.newFields.length > model.MAX_CUSTOM_FIELDS) {
      fatal.push("Import would create " + summary.newFields.length + " new custom fields; " +
        s.customFields.length + " exist and the limit is " + model.MAX_CUSTOM_FIELDS);
    }
    if (fatal.length) {
      summary.errors.push({ row: 1, msg: fatal.join("; ") });
      return { summary: summary, ops: null, fatal: true };
    }

    var byNo = Object.create(null);
    db.documents.forEach(function (d) { byNo[model.normDocNo(d.docNo)] = d; });
    var partyByName = Object.create(null);
    s.parties.forEach(function (p) { partyByName[key(p.name)] = p; });
    var newPartyKeys = Object.create(null);
    var seenRow = Object.create(null);
    var ops = [];

    for (var r = 1; r < table.length; r++) {
      var cells = table[r] || [];
      if (cells.every(function (c) { return cellText(c) === ""; })) continue;
      var get = function (b) { return cols[b] === undefined ? "" : cellText(cells[cols[b]]); };
      var msgs = [];
      var docNo = get("docNo");
      var norm = model.normDocNo(docNo);
      if (!docNo) msgs.push("Doc No is empty");
      else if (seenRow[norm]) msgs.push("Doc No '" + docNo + "' is repeated (row " + seenRow[norm] + ")");
      else seenRow[norm] = r + 1;

      var targetFinal = get("targetFinal");
      if (targetFinal) {
        var tf = findCi(s.lists.finalStatus, targetFinal);
        if (tf === null) msgs.push("Final status '" + targetFinal + "' is not in the list (" + s.lists.finalStatus.join(", ") + ")");
        else targetFinal = tf;
      }
      var docClass = get("docClass").toUpperCase();
      if (docClass && docClass !== "VD" && docClass !== "DD") msgs.push("Class '" + get("docClass") + "' must be VD or DD");

      var mhText = get("manHours"), manHours = null;
      if (mhText) {
        manHours = Number(mhText);
        if (!isFinite(manHours) || manHours < 0) msgs.push("Man-hours '" + mhText + "' must be a number of 0 or more");
      }

      var originator = get("originator"), originatorId = null;
      if (!createParties) {
        if (!originator) msgs.push("Originator is empty");
        else if (!(originatorId = knownOriginator(db, originator))) msgs.push("Originator '" + originator + "' is not a vendor party or the review agent");
      }

      var custom = [];
      customCols.forEach(function (c) {
        var v = cellText(cells[c.col]);
        if (!v) return;
        if (c.ref.id) {
          var bad = checkCustom(c.ref, v);
          if (bad) { msgs.push(bad); return; }
          if (c.ref.type === "list" && c.ref.options && c.ref.options.length) v = findCi(c.ref.options, v);
        }
        custom.push({ ref: c.ref, value: v });
      });

      if (msgs.length) { summary.errors.push({ row: r + 1, msg: msgs.join("; ") }); continue; }

      if (createParties && originator && !partyByName[key(originator)] && !newPartyKeys[key(originator)]) {
        newPartyKeys[key(originator)] = true;
        summary.newParties.push(originator);
      }
      var existing = byNo[norm] || null;
      if (existing) summary.updates++; else summary.creates++;
      ops.push({
        existing: existing, docNo: docNo, title: get("title"), originator: originator, originatorId: originatorId,
        docClass: docClass, targetFinal: targetFinal, manHours: manHours, custom: custom
      });
    }
    return { summary: summary, ops: ops, fatal: false };
  }

  function preview(db, table, mapping, opts) {
    return plan(db, table, mapping, opts).summary;
  }

  // Applies the plan. Blank cells never overwrite existing values; rows with errors are skipped.
  // opts as for plan.
  function apply(db, table, mapping, opts) {
    var p = plan(db, table, mapping, opts);
    if (p.fatal) return p.summary;
    model.batch(db, function () {
      var fieldIds = new Map();
      db.settings.customFields.forEach(function (f) { fieldIds.set(f, f.id); });
      p.ops.forEach(function (op) {
        op.custom.forEach(function (c) {
          if (!fieldIds.has(c.ref)) fieldIds.set(c.ref, model.addCustomField(db, c.ref).id);
        });
      });
      var partyIds = Object.create(null);
      db.settings.parties.forEach(function (x) { if (!partyIds[key(x.name)]) partyIds[key(x.name)] = x.id; });
      p.summary.newParties.forEach(function (name) {
        partyIds[key(name)] = model.add(db, "parties", { name: name, kind: "originator" }).id;
      });
      p.ops.forEach(function (op) {
        var rec = {};
        if (op.title) rec.title = op.title;
        if (op.originatorId) rec.originatorId = op.originatorId;
        else if (op.originator) rec.originatorId = partyIds[key(op.originator)];
        if (op.docClass) rec.docClass = op.docClass;
        if (op.targetFinal) rec.targetFinal = op.targetFinal;
        if (op.manHours !== null) rec.manHours = op.manHours;
        var custom = {};
        op.custom.forEach(function (c) { custom[fieldIds.get(c.ref)] = c.value; });
        if (op.existing) {
          rec.custom = custom;
          model.update(db, "documents", op.existing.id, rec);
        } else {
          rec.docNo = op.docNo;
          rec.custom = custom;
          model.add(db, "documents", rec);
        }
      });
    });
    return p.summary;
  }

  EDMS.importer = { suggestMapping: suggestMapping, preview: preview, apply: apply };
})(typeof window !== "undefined" ? window : globalThis);
