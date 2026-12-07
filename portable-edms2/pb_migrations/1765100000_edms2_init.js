/// <reference path="../pb_data/types.d.ts" />
// PortableEDMS 2 collections, the users auth fields and the PIN rule.
// Every rule is null: only the superuser may use the generic record API. The app reads and
// writes through the /api/edms routes in pb_hooks. Seeding is done in pb_hooks (onBootstrap).

const ROLES = ["sysadmin", "dcc", "vendor", "agent", "client", "viewer"];
const DATA_COLLECTIONS = ["edms_meta", "documents", "revisions", "transmittals", "commentSheets", "replySheets", "additionRequests"];

function closeRules(c) {
  c.listRule = null;
  c.viewRule = null;
  c.createRule = null;
  c.updateRule = null;
  c.deleteRule = null;
}

function index(name, coll, cols, unique) {
  return "CREATE " + (unique ? "UNIQUE " : "") + "INDEX `" + name + "` ON `" + coll + "` (" +
    cols.map((c) => "`" + c + "`").join(", ") + ")";
}

migrate((app) => {
  // users: the default auth collection of a fresh install, extended.
  const users = app.findCollectionByNameOrId("users");
  const addField = (f) => { if (!users.fields.getByName(f.name)) users.fields.add(f); };
  addField(new TextField({ name: "username", required: true, min: 1, max: 40 }));
  addField(new TextField({ name: "name", max: 100 }));
  addField(new SelectField({ name: "role", required: true, maxSelect: 1, values: ROLES }));
  addField(new TextField({ name: "partyId", max: 40 }));
  addField(new BoolField({ name: "active" }));
  addField(new BoolField({ name: "mustChangePin" }));
  addField(new TextField({ name: "lastLoginAt", max: 40 }));
  addField(new TextField({ name: "previousLoginAt", max: 40 }));
  const pw = users.fields.getByName("password");
  pw.min = 4;
  pw.max = 4;
  pw.pattern = "^[0-9]{4}$";
  users.authToken.duration = 43200;
  users.passwordAuth.enabled = true;
  users.passwordAuth.identityFields = ["username"];
  closeRules(users);
  users.manageRule = null;
  users.authRule = "";
  users.addIndex("idx_users_username", true, "`username`", "");
  app.save(users);

  DATA_COLLECTIONS.forEach((name) => {
    const fields = [
      { type: "text", name: "key", required: true, max: 200 },
      { type: "json", name: "data", maxSize: 2000000 }
    ];
    if (name === "documents") fields.push({ type: "text", name: "lastState", max: 100 });
    const c = new Collection({
      type: "base",
      name: name,
      fields: fields,
      indexes: [index("idx_" + name + "_key", name, ["key"], true)]
    });
    closeRules(c);
    app.save(c);
  });

  const activity = new Collection({
    type: "base",
    name: "activity",
    fields: [
      { type: "text", name: "at", required: true, max: 40 },
      { type: "text", name: "username", max: 100 },
      { type: "text", name: "role", max: 20 },
      { type: "text", name: "action", required: true, max: 20 },
      { type: "text", name: "coll", max: 40 },
      { type: "text", name: "key", max: 200 },
      { type: "text", name: "docNo", max: 200 },
      { type: "text", name: "summary", max: 2000 },
      { type: "json", name: "details", maxSize: 2000000 }
    ],
    indexes: [
      index("idx_activity_at", "activity", ["at"]),
      index("idx_activity_username", "activity", ["username"]),
      index("idx_activity_action", "activity", ["action"])
    ]
  });
  closeRules(activity);
  app.save(activity);
}, (app) => {
  DATA_COLLECTIONS.concat(["activity"]).forEach((name) => {
    try { app.delete(app.findCollectionByNameOrId(name)); } catch (_) { /* already gone */ }
  });
});
