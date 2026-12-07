// Roles: the six user roles and what each may read. Pure; no DOM access.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};

  var ROLES = ["sysadmin", "dcc", "vendor", "agent", "client", "viewer"];

  // reviewerKey(db, user) -> 'A' | 'B' | null: the reviewer slot whose party is the user's party.
  // Only agents and clients review.
  function reviewerKey(db, user) {
    if (!user || (user.role !== "agent" && user.role !== "client") || !user.partyId) return null;
    var revs = (db && db.settings && db.settings.reviewers) || {};
    var keys = ["A", "B"];
    for (var i = 0; i < keys.length; i++) {
      if (revs[keys[i]] && revs[keys[i]].partyId === user.partyId) return keys[i];
    }
    return null;
  }

  // Vendors and the review agent originate documents.
  function isOriginatorRole(user) { return !!user && (user.role === "vendor" || user.role === "agent"); }

  // Every known role but vendor reads the whole project; an unknown role reads as a vendor (least privilege).
  function readsAll(user) { return !!user && ROLES.indexOf(user.role) >= 0 && user.role !== "vendor"; }

  EDMS.roles = { ROLES: ROLES, reviewerKey: reviewerKey, isOriginatorRole: isOriginatorRole, readsAll: readsAll };
})(typeof window !== "undefined" ? window : globalThis);
