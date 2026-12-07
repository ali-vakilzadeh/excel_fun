// DownloadAdapter: fallback when the folder cannot be written from the browser.
// Save downloads a new data.js; the controller copies it over data\data.js by hand.
// Also EDMS.storage.select(): picks the adapter for this browser and storage mode.
// The DOM is used only inside the default download function, so this file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var storage = EDMS.storage = EDMS.storage || {};

  var MODES = ["fs-access-primary", "download-fallback-primary"];

  function fail(code, message, extra) {
    var e = new Error(message);
    e.code = code;
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }

  function defaultDownload(filename, text) {
    var doc = g.document;
    var url = g.URL.createObjectURL(new g.Blob([text], { type: "text/javascript;charset=utf-8" }));
    var a = doc.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    doc.body.appendChild(a);
    a.click();
    doc.body.removeChild(a);
    setTimeout(function () { g.URL.revokeObjectURL(url); }, 0);
  }

  function DownloadAdapter(opts) {
    opts = opts || {};
    this.kind = "download";
    this.canWrite = true;
    this._download = opts.download || defaultDownload;
    this._now = opts.now || function () { return new Date(); };
    this._dataUrl = opts.dataUrl || "data/data.js";
    // Reuse the folder adapter's reader load (same injectScript default).
    this._reader = new storage.FileFolderAdapter({ injectScript: opts.injectScript, now: this._now, dataUrl: this._dataUrl, idb: null });
  }
  DownloadAdapter.prototype.load = function () { return this._reader.load(); };
  DownloadAdapter.prototype.connect = function () { return Promise.resolve(); };
  DownloadAdapter.prototype.acquireLock = function () { return Promise.resolve({ ok: true }); };
  DownloadAdapter.prototype.releaseLock = function () { return Promise.resolve(); };
  DownloadAdapter.prototype.save = function (db) {
    var self = this;
    return new Promise(function (resolve) {
      var errors = EDMS.model.validateDb(db);
      if (errors.length) throw fail("INVALID", "The database has errors and was not saved: " + errors[0], { errors: errors });
      var now = self._now();
      self._download("data.js", EDMS.serialize.toDataJs(db));
      resolve({ savedAt: now.toISOString(), backup: null });
    });
  };

  // opts.mode: 'fs-access-primary' (default) | 'download-fallback-primary'; falls back to
  // EDMS.config.storageMode. opts.hasPicker defaults to whether showDirectoryPicker exists.
  // Other opts are passed to the adapter.
  function select(opts) {
    opts = opts || {};
    var mode = opts.mode || (EDMS.config && EDMS.config.storageMode) || MODES[0];
    if (MODES.indexOf(mode) < 0) throw fail("BAD_MODE", "Unknown storage mode '" + mode + "'");
    var hasPicker = opts.hasPicker !== undefined ? !!opts.hasPicker : typeof g.showDirectoryPicker === "function";
    if (mode === "download-fallback-primary" || !hasPicker) return new DownloadAdapter(opts);
    return new storage.FileFolderAdapter(opts);
  }

  storage.DownloadAdapter = DownloadAdapter;
  storage.select = select;
  storage.MODES = MODES;
})(typeof window !== "undefined" ? window : globalThis);
