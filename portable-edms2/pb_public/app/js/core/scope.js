// Scope: the part of the project a user may read. Pure; no DOM access; never mutates its input.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  // forUser(db, user) -> a copy of db without runtime fields (__journal, __numberFloor).
  // Readers of the whole project get everything. A vendor (and any unknown role) gets only:
  // its own documents and their revisions; transmittals carrying one of them, trimmed to those items,
  // with file and notes hidden unless the vendor sent or received it, and counterparties other than
  // the controller, the reviewers and itself hidden; comment sheets on its documents once forwarded;
  // reply sheets on its documents; its own addition requests; the parties it needs to know.
  function forUser(db, user) {
    var out = JSON.parse(JSON.stringify(db));
    delete out.__journal;
    delete out.__numberFloor;
    if (EDMS.roles.readsAll(user)) return out;

    var me = (user && user.partyId) || "";
    var s = out.settings || {};
    var revs = s.reviewers || {};
    var known = Object.create(null);
    (s.parties || []).forEach(function (p) { if (p.kind === "controller") known[p.id] = true; });
    Object.keys(revs).forEach(function (k) { if (revs[k] && revs[k].partyId) known[revs[k].partyId] = true; });
    if (me) known[me] = true;

    var own = Object.create(null);
    out.documents = (out.documents || []).filter(function (d) { return !!me && d.originatorId === me; });
    out.documents.forEach(function (d) { own[d.id] = true; });
    function mine(r) { return !!own[r.docId]; }

    out.revisions = (out.revisions || []).filter(mine);
    out.transmittals = (out.transmittals || []).filter(function (t) {
      t.items = (t.items || []).filter(mine);
      if (!t.items.length) return false;
      if (t.fromId !== me && t.toId !== me) { t.file = null; t.notes = null; }
      if (t.fromId && !known[t.fromId]) t.fromId = null;
      if (t.toId && !known[t.toId]) t.toId = null;
      return true;
    });
    out.commentSheets = (out.commentSheets || []).filter(function (c) { return mine(c) && !!c.forwardedTrId; });
    out.replySheets = (out.replySheets || []).filter(mine);
    out.additionRequests = (out.additionRequests || []).filter(function (a) { return !!me && a.partyId === me; });
    s.parties = (s.parties || []).filter(function (p) { return !!known[p.id]; });
    return out;
  }

  EDMS.scope = { forUser: forUser };
})(typeof window !== "undefined" ? window : globalThis);
