// Loads PortableEDMS app scripts (classic IIFE files) into a fresh node:vm context,
// the same way the browser loads them with <script> tags, and returns the EDMS namespace.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const APP_JS = path.join(__dirname, "..", "..", "pb_public", "app", "js");

// Returns {EDMS, ctx}; ctx is the vm global (window), for tests that need EDMS_DATA etc.
function loadWithContext(relFiles) {
  const ctx = {
    console, TextDecoder, TextEncoder, Date, setTimeout, clearTimeout, Promise
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const rel of relFiles) {
    const file = path.join(APP_JS, rel);
    if (!fs.existsSync(file)) throw new Error("load.js: cannot find " + rel + " (" + file + ")");
    vm.runInContext(fs.readFileSync(file, "utf8"), ctx, { filename: file });
  }
  return { EDMS: ctx.EDMS, ctx };
}

function load(relFiles) {
  return loadWithContext(relFiles).EDMS;
}

// vm objects belong to another realm; JSON round-trip before deepStrictEqual.
function plain(x) {
  return x === undefined ? undefined : JSON.parse(JSON.stringify(x));
}

module.exports = { load, loadWithContext, plain, APP_JS };
