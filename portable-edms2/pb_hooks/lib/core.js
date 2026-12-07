// Loads the shared core files (the same ones the browser uses) into this hook VM and returns EDMS.
// Hook VMs are pooled and globalThis.EDMS survives between requests: never subscribe to EDMS.bus here.
// Later work packages add journal, progress, roles, scope and ops to FILES, in dependency order.
const FILES = [
  "core/ns.js",
  "core/model.js",
  "core/numbering.js",
  "core/actions.js",
  "core/status.js",
  "core/query.js"
];

module.exports = function core() {
  if (!globalThis.EDMS || !globalThis.EDMS.__hooksLoaded) {
    const base = __hooks + "/../pb_public/app/js/";
    FILES.forEach((f) => require(base + f));
    globalThis.EDMS.__hooksLoaded = true;
  }
  return globalThis.EDMS;
};
