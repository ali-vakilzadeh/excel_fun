/// <reference path="../pb_data/types.d.ts" />
// First start: project settings, meta and the 12 seeded accounts (PIN 0000, must change it).
// A migration, because PocketBase applies migrations after onBootstrap and has no JS hook
// that runs after them. The seeding code lives in pb_hooks/lib/auth.js (it uses the shared core).
migrate((app) => {
  require(`${__hooks}/lib/auth.js`).seedIfEmpty(app);
}, (app) => {
  // Down: nothing. The init migration's down removes the collections.
});
