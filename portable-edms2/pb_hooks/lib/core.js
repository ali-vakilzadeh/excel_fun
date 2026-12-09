// Loads the shared core files (the same ones the browser uses) into this hook VM and returns EDMS.
// Hook VMs are pooled and globalThis.EDMS survives between requests: never subscribe to EDMS.bus here.
// Dependency order; io/import.js before core/ops.js (ops.importMdl uses EDMS.importer).
const FILES = [
  "core/version.js",
  "core/ns.js",
  "core/model.js",
  "core/numbering.js",
  "core/journal.js",
  "core/actions.js",
  "core/status.js",
  "core/query.js",
  "core/progress.js",
  "core/roles.js",
  "core/scope.js",
  "io/import.js",
  "io/mdr-values.js",
  "io/mdr-import.js",
  "core/ops.js"
];

module.exports = function core() {
  if (!globalThis.EDMS || !globalThis.EDMS.__hooksLoaded) {
    const base = __hooks + "/../pb_public/app/js/";
    FILES.forEach((f) => require(base + f));
    globalThis.EDMS.__hooksLoaded = true;
  }
  return globalThis.EDMS;
};
