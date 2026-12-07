// Derived status engine: replays a document's dated records up to 'asOf'. Never stored.
// No DOM access (loads in Node).
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var util = EDMS.util;

  var REVIEWERS = ["A", "B"];
  var DASH = " – ", DOT = " · ";
  // Same-date tie order for lastEvent (a later rank is the later event).
  var EVENT_RANK = { REV: 0, TR_IN: 1, RPL: 2, CRS: 3, TR_OUT: 4 };

  function context(db) {
    var s = db.settings;
    var approves = Object.create(null);
    (s.lists.reviewResult || []).forEach(function (r) { if (r && r.code) approves[r.code] = r.approves === true; });
    var partyToReviewer = Object.create(null);
    REVIEWERS.forEach(function (x) { if (s.reviewers[x] && s.reviewers[x].partyId) partyToReviewer[s.reviewers[x].partyId] = x; });
    return {
      approves: function (code) { return approves[code] === true; },
      partyToReviewer: partyToReviewer,
      enabled: REVIEWERS.filter(function (x) { return s.reviewers[x] && s.reviewers[x].enabled; })
    };
  }

  // Per-document lists of records dated <= asOf. onlyDocId limits the scan to one document.
  function buildIndex(db, asOf, onlyDocId) {
    var ix = { revs: Object.create(null), crs: Object.create(null), rpl: Object.create(null), tr: Object.create(null) };
    function push(map, docId, v) { (map[docId] = map[docId] || []).push(v); }
    function ok(rec, docId) { return rec.date && rec.date <= asOf && (!onlyDocId || docId === onlyDocId); }
    db.revisions.forEach(function (r) { if (ok(r, r.docId)) push(ix.revs, r.docId, r); });
    db.commentSheets.forEach(function (c) { if (ok(c, c.docId)) push(ix.crs, c.docId, c); });
    db.replySheets.forEach(function (c) { if (ok(c, c.docId)) push(ix.rpl, c.docId, c); });
    db.transmittals.forEach(function (t) {
      (t.items || []).forEach(function (it) { if (ok(t, it.docId)) push(ix.tr, it.docId, { tr: t, revId: it.revId }); });
    });
    return ix;
  }

  function computeDoc(doc, asOf, ix, ctx) {
    var revs = (ix.revs[doc.id] || []).slice().sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : util.naturalCompare(a.rev, b.rev);
    });
    var order = Object.create(null);
    revs.forEach(function (r, i) { order[r.id] = i; });
    var latestRev = revs.length ? revs[revs.length - 1] : null;
    var crsList = ix.crs[doc.id] || [], rplList = ix.rpl[doc.id] || [], trList = ix.tr[doc.id] || [];

    // Events for the replay: comment sheets and outgoing TR items to a reviewer.
    var events = [];
    crsList.forEach(function (c) {
      if (order[c.revId] !== undefined && REVIEWERS.indexOf(c.reviewer) >= 0) {
        events.push({ date: c.date, crs: c, x: c.reviewer, order: order[c.revId] });
      }
    });
    trList.forEach(function (t) {
      var x = ctx.partyToReviewer[t.tr.toId];
      if (t.tr.direction === "out" && x && order[t.revId] !== undefined) {
        events.push({ date: t.tr.date, sent: t, x: x, order: order[t.revId] });
      }
    });
    events.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });

    var st = {};
    REVIEWERS.forEach(function (x) {
      st[x] = { result: null, resultOrder: -1, resultDate: null, resultRev: null, maxAnswered: -1, maxSent: -1, sends: [] };
    });
    // A reviewer never reviews its own party's documents: it counts as not enabled for this one.
    var own = doc.originatorId ? ctx.partyToReviewer[doc.originatorId] : undefined;
    var R = own ? ctx.enabled.filter(function (x) { return x !== own; }) : ctx.enabled;
    function allApprove() {
      return R.length > 0 && R.every(function (x) { return st[x].result !== null && ctx.approves(st[x].result); });
    }
    // Pending: sent a revision later (in revision order) than the latest one the reviewer answered.
    function isPending(x) { return st[x].maxSent > st[x].maxAnswered; }

    var isIfi = doc.targetFinal === "IFI";
    var closed = false, finalDate = null;
    for (var i = 0; i < events.length;) {
      var date = events[i].date;
      for (; i < events.length && events[i].date === date; i++) {
        var e = events[i], s = st[e.x];
        if (e.crs) {
          if (e.order > s.maxAnswered) s.maxAnswered = e.order;
          if (s.resultDate !== date || e.order >= s.resultOrder) {
            s.result = e.crs.result; s.resultOrder = e.order; s.resultDate = date;
            s.resultRev = revs[e.order].rev;
          }
        } else {
          if (e.order > s.maxSent) s.maxSent = e.order;
          s.sends.push(e);
        }
      }
      if (isIfi) continue;
      var approve = allApprove();
      if (!closed && approve && !R.some(isPending)) { closed = true; finalDate = date; }
      else if (closed && !approve) { closed = false; finalDate = null; }
    }
    if (isIfi && latestRev) { closed = true; finalDate = revs[0].date; }

    var reviewers = {};
    REVIEWERS.forEach(function (x) {
      var s = st[x], pending = x !== own && isPending(x), sentDate = null, sentTrNumber = null;
      if (pending) {
        s.sends.forEach(function (e) {
          if (e.order <= s.maxAnswered) return;
          var t = e.sent.tr;
          if (sentDate === null || t.date > sentDate || (t.date === sentDate && util.naturalCompare(t.number, sentTrNumber) > 0)) {
            sentDate = t.date; sentTrNumber = t.number;
          }
        });
      }
      reviewers[x] = {
        enabled: R.indexOf(x) >= 0, result: s.result, resultRev: s.resultRev, resultDate: s.resultDate,
        pending: pending, sentDate: sentDate, sentTrNumber: sentTrNumber
      };
    });
    var pendingR = R.filter(function (x) { return reviewers[x].pending; });

    var state, stateLabel, ball, sinceDate, reissuedRev = null;
    if (closed) {
      state = "CLOSED"; ball = ""; sinceDate = finalDate;
      stateLabel = "Closed" + (doc.targetFinal ? DASH + doc.targetFinal : "");
      if (latestRev && latestRev.date > finalDate) {
        reissuedRev = latestRev.rev;
        stateLabel += DOT + "re-issued Rev " + latestRev.rev;
        if (pendingR.length) stateLabel += " (under review)";
      }
    } else if (!latestRev) {
      state = "AWAIT_ORIG"; ball = "Originator"; stateLabel = "Awaiting originator";
      sinceDate = util.isIsoDate(doc.createdAt) ? (doc.createdAt > asOf ? asOf : doc.createdAt) : null;
    } else if (pendingR.length) {
      state = "UNDER_REVIEW"; ball = pendingR.join("+"); stateLabel = "Under review";
      sinceDate = pendingR.map(function (x) { return reviewers[x].sentDate; }).sort()[0];
    } else {
      var needing = R.filter(function (x) { return !(st[x].result !== null && ctx.approves(st[x].result)); });
      // An answer to the latest revision proves it was sent, even if no TR out was recorded.
      var latestOrder = revs.length - 1;
      var sentLatest = function (x) {
        return st[x].maxAnswered >= latestOrder || st[x].sends.some(function (e) { return e.sent.revId === latestRev.id; });
      };
      if (!needing.length || !needing.every(sentLatest)) {
        state = "WITH_CTRL"; ball = "Controller"; stateLabel = "With controller"; sinceDate = latestRev.date;
      } else {
        var codes = [];
        needing.forEach(function (x) { if (st[x].result && codes.indexOf(st[x].result) < 0) codes.push(st[x].result); });
        state = "REVISE"; ball = "Originator"; stateLabel = "Revise" + DASH + codes.join("/");
        sinceDate = R.map(function (x) { return st[x].resultDate; }).filter(Boolean).sort().pop() || latestRev.date;
      }
    }

    // Latest dated record touching this document.
    var lastEvent = null, lastKey = null;
    function consider(type, number, date) {
      var key = [date, EVENT_RANK[type]];
      if (!lastKey || key[0] > lastKey[0] || (key[0] === lastKey[0] && key[1] >= lastKey[1])) {
        lastKey = key; lastEvent = { type: type, number: number, date: date };
      }
    }
    revs.forEach(function (r) { consider("REV", r.rev, r.date); });
    trList.forEach(function (t) { consider(t.tr.direction === "out" ? "TR_OUT" : "TR_IN", t.tr.number, t.tr.date); });
    crsList.forEach(function (c) { consider("CRS", c.number, c.date); });
    rplList.forEach(function (c) { consider("RPL", c.number, c.date); });

    return {
      docId: doc.id,
      asOf: asOf,
      latestRev: latestRev,
      latestPurpose: latestRev ? latestRev.purpose : null,
      reviewers: reviewers,
      state: state,
      stateLabel: stateLabel,
      ball: ball,
      sinceDate: sinceDate || null,
      daysWaiting: sinceDate && !closed ? util.daysBetween(sinceDate, asOf) : null,
      closed: closed,
      finalStatus: closed ? (doc.targetFinal || null) : null,
      finalDate: closed ? finalDate : null,
      reissuedRev: reissuedRev,
      lastEvent: lastEvent
    };
  }

  function of(db, docId, asOf) {
    asOf = asOf || util.today();
    var doc = null;
    for (var i = 0; i < db.documents.length; i++) if (db.documents[i].id === docId) { doc = db.documents[i]; break; }
    if (!doc) return null;
    return computeDoc(doc, asOf, buildIndex(db, asOf, docId), context(db));
  }

  function all(db, asOf) {
    asOf = asOf || util.today();
    var ix = buildIndex(db, asOf, null), ctx = context(db), out = {};
    db.documents.forEach(function (d) { out[d.id] = computeDoc(d, asOf, ix, ctx); });
    return out;
  }

  EDMS.status = { of: of, all: all };
})(typeof window !== "undefined" ? window : globalThis);
