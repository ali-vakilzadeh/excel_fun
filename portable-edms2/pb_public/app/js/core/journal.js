// Change journal: folds the entries the model pushed to db.__journal during one request into the
// records to write and delete, and the documents whose status may have changed. No DOM access.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  // changes(db, settingsBeforeJson) -> {upserts:[{coll, rec, added}], removes:[{coll, id}], settingsChanged, docIds}
  // Per record: add+update = upsert, add+remove = nothing, update+remove = remove. Upserts carry the
  // live record; an added record that is gone again (a rolled-back batch) is skipped. docIds lists
  // every document a kept change concerns (before and after), or 'all' when settings changed.
  function changes(db, settingsBeforeJson) {
    var M = EDMS.model;
    var byKey = Object.create(null), order = [];
    (db.__journal || []).forEach(function (e) {
      var key = e.coll + "|" + e.id;
      var s = byKey[key];
      if (!s) { s = byKey[key] = { coll: e.coll, id: e.id, added: e.op === "add", removed: false, docIds: [] }; order.push(key); }
      if (e.op === "remove") s.removed = true;
      else if (e.op === "add") s.removed = false;
      (e.docIds || []).forEach(function (d) { if (s.docIds.indexOf(d) < 0) s.docIds.push(d); });
    });

    // Maps, not scans: an MDR migration journals thousands of records.
    var upserts = [], removes = [], docIds = [], seenDoc = Object.create(null), byId = Object.create(null);
    function addDocs(list) { list.forEach(function (d) { if (!seenDoc[d]) { seenDoc[d] = true; docIds.push(d); } }); }
    function live(coll, id) {
      var m = byId[coll];
      if (!m) {
        m = byId[coll] = Object.create(null);
        (db[coll] || []).forEach(function (r) { m[r.id] = r; });
      }
      return m[id];
    }
    order.forEach(function (key) {
      var s = byKey[key];
      var rec = s.removed ? undefined : live(s.coll, s.id);
      if (rec) {
        upserts.push({ coll: s.coll, rec: rec, added: s.added });
        addDocs(s.docIds); addDocs(M.docIdsOf(s.coll, rec));
      } else if (!s.added) {
        removes.push({ coll: s.coll, id: s.id });
        addDocs(s.docIds);
      }
    });

    var settingsChanged = settingsBeforeJson != null && JSON.stringify(db.settings) !== settingsBeforeJson;
    return { upserts: upserts, removes: removes, settingsChanged: settingsChanged, docIds: settingsChanged ? "all" : docIds };
  }

  EDMS.journal = { changes: changes };
})(typeof window !== "undefined" ? window : globalThis);
