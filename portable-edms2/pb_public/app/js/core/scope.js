// Scope: the part of the project a user may read. Pure; no DOM access; never mutates its input.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  // Fields of a transmittal a vendor may see when it only carries one of the vendor's documents.
  var TR_FIELDS = ["id", "number", "direction", "date", "fromId", "toId", "purpose", "items", "file", "notes"];

  function copy(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function pick(rec, keys) {
    var o = {};
    keys.forEach(function (k) { if (rec[k] !== undefined) o[k] = copy(rec[k]); });
    return o;
  }

  // forUser(db, user) -> a new db for this user; the input is never changed.
  // Readers of the whole project get a deep copy without runtime fields (any key starting '__').
  // A vendor (and any unknown role) gets a copy built only from what is known to be theirs or
  // needed: its own documents and their revisions; transmittals carrying one of them, trimmed to
  // those items (a reviewer's return only for items whose comments were forwarded, or a migrated
  // return), with file and notes hidden unless the vendor sent or received it (a migrated
  // transmittal keeps its notes), and counterparties other than the
  // controller, the reviewers and itself hidden; comment sheets on its documents once forwarded
  // (or made by the MDR migration);
  // reply sheets on its documents; its own addition requests; the settings the app knows, with
  // parties trimmed to itself, the controller and the reviewers.
  // Unknown top-level keys, settings keys and collections are dropped.
  function isReleased(c) { return !!c.forwardedTrId || c.migrated === true; }

  function forUser(db, user) {
    if (EDMS.roles.readsAll(user)) {
      var all = {};
      Object.keys(db).forEach(function (k) { if (k.indexOf("__") !== 0) all[k] = copy(db[k]); });
      return all;
    }

    var M = EDMS.model;
    var me = (user && user.partyId) || "";
    var src = db.settings || {};
    var revs = src.reviewers || {};
    var known = Object.create(null);
    (src.parties || []).forEach(function (p) { if (p.kind === "controller") known[p.id] = true; });
    Object.keys(revs).forEach(function (k) { if (revs[k] && revs[k].partyId) known[revs[k].partyId] = true; });
    if (me) known[me] = true;

    var settings = {};
    Object.keys(M.createEmptyDb("").settings).forEach(function (k) {
      if (k === "parties") settings.parties = (src.parties || []).filter(function (p) { return !!known[p.id]; }).map(copy);
      else if (src[k] !== undefined) settings[k] = copy(src[k]);
    });

    var own = Object.create(null);
    function mine(r) { return !!own[r.docId]; }
    function list(name) { return db[name] || []; }

    var RULES = {
      documents: function () {
        return list("documents").filter(function (d) { return !!me && d.originatorId === me; }).map(function (d) { own[d.id] = true; return copy(d); });
      },
      revisions: function () { return list("revisions").filter(mine).map(copy); },
      transmittals: function () {
        // A transmittal that came in from someone else (a reviewer's return) shows a document only
        // once the DCC has forwarded a comment sheet of that return on it (owner's ruling, WP8).
        // Records made by the MDR migration count as already circulated (advanced importer).
        var released = Object.create(null);
        list("commentSheets").forEach(function (c) {
          if (c.trId && isReleased(c) && mine(c)) released[c.trId + "|" + c.docId + "|" + c.revId] = true;
        });
        function shown(t, it) { return t.direction !== "in" || t.fromId === me || t.migrated === true || !!released[t.id + "|" + it.docId + "|" + it.revId]; }
        var out = [];
        list("transmittals").forEach(function (t) {
          var items = (t.items || []).filter(function (it) { return mine(it) && shown(t, it); })
            .map(function (it) { return { docId: it.docId, revId: it.revId }; });
          if (!items.length) return;
          var o = pick(t, TR_FIELDS);
          o.items = items;
          if (t.fromId !== me && t.toId !== me) { o.file = null; if (t.migrated !== true) o.notes = null; }
          if (o.fromId && !known[o.fromId]) o.fromId = null;
          if (o.toId && !known[o.toId]) o.toId = null;
          out.push(o);
        });
        return out;
      },
      commentSheets: function () { return list("commentSheets").filter(function (c) { return mine(c) && isReleased(c); }).map(copy); },
      replySheets: function () { return list("replySheets").filter(mine).map(copy); },
      additionRequests: function () { return list("additionRequests").filter(function (a) { return !!me && a.partyId === me; }).map(copy); }
    };

    var out = { schemaVersion: db.schemaVersion, settings: settings };
    M.DATA_COLLECTIONS.forEach(function (name) {   // documents first: the others depend on 'own'
      if (!RULES[name]) throw new Error("scope: no vendor rule for collection '" + name + "'");
      out[name] = RULES[name]();
    });
    return out;
  }

  EDMS.scope = { forUser: forUser };
})(typeof window !== "undefined" ? window : globalThis);
