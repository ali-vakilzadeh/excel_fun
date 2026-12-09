// Every op persists exactly through the change journal: a fake record store (collections by id plus
// the settings JSON) that applies only journal.changes() must rebuild the same db the op left in memory,
// and every document whose status changed must be in docIds (the server refreshes lastState from it).
const { test } = require("node:test");
const assert = require("node:assert");
const { plain } = require("./helpers/load");
const { U, TODAY, CTX, F, fixture, submitArgs, mdrArgs, clearHistory } = require("./helpers/ops-fixture");

const COLLS = ["documents", "revisions", "transmittals", "commentSheets", "replySheets", "additionRequests"];
const copy = (x) => JSON.parse(JSON.stringify(x));

function toStore(db) {
  const s = { settings: JSON.stringify(db.settings), colls: {} };
  COLLS.forEach((c) => { s.colls[c] = {}; db[c].forEach((r) => { s.colls[c][r.id] = copy(r); }); });
  return s;
}
function applyChanges(store, ch, db) {
  ch.upserts.forEach((u) => { store.colls[u.coll][u.rec.id] = copy(u.rec); });
  ch.removes.forEach((r) => { delete store.colls[r.coll][r.id]; });
  if (ch.settingsChanged) store.settings = JSON.stringify(db.settings);
}
// Record order is not the store's concern (the server reads by key): compare sorted by id.
function byId(a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }
function rebuild(store, schemaVersion) {
  const db = { schemaVersion, settings: JSON.parse(store.settings) };
  COLLS.forEach((c) => { db[c] = Object.values(store.colls[c]).sort(byId); });
  return db;
}
function memory(db) {
  const out = {};
  Object.keys(db).forEach((k) => { if (k.slice(0, 2) !== "__") out[k] = copy(db[k]); });
  COLLS.forEach((c) => out[c].sort(byId));
  return out;
}
function statuses(E, db) {
  const m = {};
  db.documents.forEach((d) => { m[d.id] = JSON.stringify(E.status.of(db, d.id, TODAY)); });
  return m;
}

const rev = (db, docId) => db.revisions.filter((r) => r.docId === docId).pop();
const set = (user, name, args) => ({ user, name: "settings." + name, args: { args } });

// One or more cases per op: {setup(fx)?, user, args}. setup runs before the journal starts.
const CASES = {
  submit: [
    (fx) => ({ user: U.vendor1, args: submitArgs(fx.d.cm.id) }),
    (fx) => ({
      setup: () => fx.O.run(fx.db, U.dcc, "forwardComments", { crsIds: [fx.crsCmA.id] }, CTX),
      user: U.vendor1,
      args: { items: [{ docId: fx.d.cm.id, rev: "B", purpose: "IFA", files: [F("b.pdf")], reply: { answersCrsIds: [fx.crsCmA.id], file: F("rpl.pdf") } }], file: F("cover.pdf") }
    })
  ],
  requestAddition: [(fx) => ({ user: U.vendor1, args: { fields: { docNo: "V1-ADD", title: "Pump", manHours: 3 }, reason: "missing" } })],
  returnComments: [
    (fx) => ({ user: U.agent, args: { items: [{ docId: fx.d.rev.id, revId: fx.rRev.id, result: "CM", file: F("crs.pdf"), note: "p.3" }] } }),
    (fx) => ({ user: U.client, args: { items: [{ docId: fx.d.rev.id, revId: fx.rRev.id, result: "AP" }] } })
  ],
  forwardToReviewers: [(fx) => ({ user: U.dcc, args: { items: [{ docId: fx.d.ctrl.id, revId: rev(fx.db, fx.d.ctrl.id).id }], reviewers: ["A", "B"] } })],
  forwardComments: [(fx) => ({ user: U.dcc, args: { crsIds: fx.db.commentSheets.filter((c) => c.docId === fx.d.cm.id).map((c) => c.id) } })],
  decideAddition: [
    (fx) => ({
      setup: () => { fx.ar = fx.O.run(fx.db, U.vendor1, "requestAddition", { fields: { docNo: "V1-ADD", title: "Pump" }, reason: "r" }, CTX); },
      user: U.dcc, args: { get id() { return fx.ar.id; }, approve: true }
    }),
    (fx) => ({
      setup: () => { fx.ar = fx.O.run(fx.db, U.vendor1, "requestAddition", { fields: { docNo: "V1-ADD", title: "Pump" }, reason: "r" }, CTX); },
      user: U.dcc, args: { get id() { return fx.ar.id; }, approve: false, reason: "in the MDL already" }
    })
  ],
  addDocument: [(fx) => ({ user: U.dcc, args: { docNo: "V1-900", title: "Datasheet", originatorId: "p_V1", targetFinal: "AFC", manHours: 2 } })],
  markAsBuilt: [
    (fx) => ({ user: U.dcc, args: { docId: fx.d.afc.id, date: "2026-03-05" } }),
    (fx) => ({ setup: () => fx.M.update(fx.db, "documents", fx.d.afc.id, { asBuiltDate: "2026-03-01" }), user: U.dcc, args: { docId: fx.d.afc.id, date: null } })
  ],
  importMdl: [(fx) => {
    const rows = [["Doc No", "Title", "Originator", "Man-hours", "Area"], ["M-001", "Plot plan", "Vendor One", "12", "North"], ["V1-NEW", "Renamed", "v1", "4", "South"], ["M-003", "Agent doc", "Review agent", "", ""]];
    return { user: U.dcc, args: { rows, mapping: fx.E.importer.suggestMapping(fx.db, rows[0]) } };
  }],
  importMdr: [(fx) => ({ setup: () => clearHistory(fx.db), user: U.dcc, get args() { return mdrArgs(fx); } })],
  "record.update": [
    (fx) => ({ user: U.dcc, args: { coll: "documents", id: fx.d.new1.id, patch: { title: "New title", manHours: 7 }, base: { title: fx.d.new1.title } } }),
    (fx) => ({ user: U.dcc, args: { coll: "revisions", id: fx.rRev.id, patch: { purpose: "IFA" }, base: { purpose: "IFR" } } })
  ],
  "record.remove": [
    (fx) => ({ user: U.dcc, args: { coll: "documents", id: fx.d.new1.id } }),
    (fx) => ({ user: U.dcc, args: { coll: "commentSheets", id: fx.crsCmA.id } })
  ],
  "v1.receiveFromOriginator": [(fx) => ({ user: U.dcc, args: { date: "2026-03-01", fromId: "p_V1", items: [{ docId: fx.d.new1.id, rev: "A", purpose: "IFR", file: "V1/a.pdf" }] } })],
  "v1.sendToReviewers": [(fx) => ({ user: U.dcc, args: { reviewers: ["A", "B"], date: "2026-03-01", items: [{ docId: fx.d.ctrl.id, revId: rev(fx.db, fx.d.ctrl.id).id }] } })],
  "v1.receiveFromReviewer": [(fx) => ({ user: U.dcc, args: { reviewer: "A", date: "2026-03-01", items: [{ docId: fx.d.rev.id, revId: fx.rRev.id, result: "CM" }] } })],
  "v1.forwardToOriginator": [(fx) => ({ user: U.dcc, args: { date: "2026-03-01", toId: "p_V1", items: [{ docId: fx.d.cm.id, revId: fx.rCm.id }] } })],
  "v1.addRevisionOnly": [(fx) => ({ user: U.dcc, args: { docId: fx.d.new1.id, rev: "A", purpose: "IFR", date: "2026-03-01" } })],
  "settings.addListValue": [(fx) => set(U.dcc, "addListValue", ["issuePurpose", "IFC"])],
  "settings.removeListValue": [(fx) => set(U.dcc, "removeListValue", ["issuePurpose", "IFA"])],
  "settings.updateReviewResult": [(fx) => set(U.dcc, "updateReviewResult", ["AN", { label: "Approved, notes", approves: true }])],
  "settings.setReviewerEnabled": [(fx) => set(U.dcc, "setReviewerEnabled", ["B", false])],
  "settings.renameReviewer": [(fx) => set(U.admin, "renameReviewer", ["A", "Agent X"])],
  "settings.addCustomField": [(fx) => set(U.dcc, "addCustomField", [{ label: "Area" }])],
  "settings.updateCustomField": [(fx) => Object.assign(set(U.dcc, "updateCustomField", ["cf01", { label: "Zone" }]), { setup: () => fx.M.addCustomField(fx.db, { label: "Area" }) })],
  "settings.removeCustomField": [(fx) => Object.assign(set(U.dcc, "removeCustomField", ["cf01"]), {
    setup: () => { fx.M.addCustomField(fx.db, { label: "Area" }); fx.M.update(fx.db, "documents", fx.d.cm.id, { custom: { cf01: "North" } }); }
  })],
  "settings.updateParty": [(fx) => set(U.admin, "updateParty", ["p_V1", { name: "V One", code: "V1X" }])],
  "settings.setNumbering": [(fx) => set(U.dcc, "setNumbering", ["trOut", "OUT-{000}"])],
  "settings.addParty": [(fx) => set(U.admin, "addParty", [{ name: "Vendor Three", kind: "originator", code: "V3" }])],
  "admin.setProjectName": [(fx) => ({ user: U.admin, args: { name: "Refinery 2" } })],
  "admin.setProgress": [(fx) => ({ user: U.admin, args: { map: { IFR: 35, AB_FB: 95 } } })]
};

test("every op has a journal round-trip case", () => {
  const { O } = fixture();
  assert.deepStrictEqual(plain(O.names()).filter((n) => !CASES[n]), []);
  assert.deepStrictEqual(Object.keys(CASES).filter((n) => !plain(O.names()).includes(n)), []);
});

Object.keys(CASES).forEach((name) => CASES[name].forEach((make, i) => {
  test("journal round trip: " + name + (CASES[name].length > 1 ? " #" + (i + 1) : ""), () => {
    const fx = fixture();
    const c = make(fx);
    if (c.setup) c.setup();
    const { E, db } = fx;
    const store = toStore(db), before = memory(db), stBefore = statuses(E, db);
    const settingsBefore = JSON.stringify(db.settings);
    db.__journal = [];
    E.ops.run(db, c.user, c.name || name, c.args, CTX);
    const after = memory(db);
    assert.notDeepStrictEqual(after, before, "the case changes nothing");
    const ch = E.journal.changes(db, settingsBefore);
    applyChanges(store, ch, db);
    assert.deepStrictEqual(rebuild(store, db.schemaVersion), after);
    // Every document whose status changed (or that is new) is in docIds.
    const stAfter = statuses(E, db), ids = plain(ch.docIds);
    if (ids !== "all") {
      const missed = Object.keys(stAfter).filter((id) => stAfter[id] !== stBefore[id] && !ids.includes(id));
      assert.deepStrictEqual(missed, [], "docIds misses documents whose status changed");
    }
  });
}));
