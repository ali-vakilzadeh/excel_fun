// FileFolderAdapter: the storage adapter for a shared folder opened from file://.
// - Readers: load() injects data/data.js with a <script> tag (no permissions needed).
// - Editor: connect() gets a read/write folder handle (File System Access API), then load(),
//   acquireLock(), save() and releaseLock() work on data/data.js, data/edit.lock, data/backups/.
// The DOM and browser APIs are touched only inside the default injectScript, pickDirectory
// and idb functions, which run on demand, so this file loads in Node.
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var storage = EDMS.storage = EDMS.storage || {};

  var STALE_MS = 12 * 3600 * 1000;
  var KEEP_BACKUPS = 30;
  var BACKUP_NAME = /^data-(\d{8})-\d{6}\.js$/;
  var RW = { mode: "readwrite" };

  function fail(code, message, extra) {
    var e = new Error(message);
    e.code = code;
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }
  function isNotFound(e) { return !!e && (e.name === "NotFoundError" || e.code === 8); }
  function pad(n, w) { n = String(n); while (n.length < (w || 2)) n = "0" + n; return n; }
  function localDay(d) { return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()); }
  function stamp(d) { return localDay(d) + "-" + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()); }

  // ---- browser defaults (built only when called) ----
  function defaultInjectScript(url) {
    return new Promise(function (resolve, reject) {
      var doc = g.document;
      if (!doc) { reject(fail("LOAD_FAILED", "No document to load " + url + " into")); return; }
      var s = doc.createElement("script");
      function done() { if (s.parentNode) s.parentNode.removeChild(s); }
      s.onload = function () { done(); resolve(); };
      s.onerror = function () { done(); reject(fail("LOAD_FAILED", "Could not load " + url)); };
      s.src = url;
      (doc.head || doc.documentElement).appendChild(s);
    });
  }
  function defaultPickDirectory() {
    if (typeof g.showDirectoryPicker !== "function") {
      return Promise.reject(fail("NO_FS_ACCESS", "This browser cannot open folders for editing (use Chrome or Edge)"));
    }
    return g.showDirectoryPicker({ id: "portable-edms", mode: "readwrite" });
  }

  // IndexedDB 'edms', store 'handles', key 'root': remembers the editor's folder handle.
  var idb = {
    _open: function () {
      return new Promise(function (resolve, reject) {
        if (!g.indexedDB) { reject(fail("NO_IDB", "IndexedDB is not available")); return; }
        var req = g.indexedDB.open("edms", 1);
        req.onupgradeneeded = function () { req.result.createObjectStore("handles"); };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
    },
    _tx: function (mode, fn) {
      return idb._open().then(function (dbh) {
        return new Promise(function (resolve, reject) {
          var tx = dbh.transaction("handles", mode);
          var req = fn(tx.objectStore("handles"));
          tx.oncomplete = function () { dbh.close(); resolve(req.result); };
          tx.onerror = tx.onabort = function () { dbh.close(); reject(tx.error); };
        });
      });
    },
    getHandle: function () {
      if (!g.indexedDB) return Promise.resolve(null);
      return idb._tx("readonly", function (st) { return st.get("root"); }).then(function (h) { return h || null; });
    },
    setHandle: function (h) {
      if (!g.indexedDB) return Promise.resolve();
      return idb._tx("readwrite", function (st) { return st.put(h, "root"); }).then(function () {});
    },
    clearHandle: function () {
      if (!g.indexedDB) return Promise.resolve();
      return idb._tx("readwrite", function (st) { return st.delete("root"); }).then(function () {});
    }
  };
  storage.idb = idb;

  // ---- file helpers over a directory handle ----
  async function readFile(dir, name) {
    var fh;
    try { fh = await dir.getFileHandle(name); } catch (e) { if (isNotFound(e)) return null; throw e; }
    var file = await fh.getFile();
    return { text: await file.text(), lastModified: file.lastModified };
  }
  async function writeFile(dir, name, text) {
    var fh = await dir.getFileHandle(name, { create: true });
    var w = await fh.createWritable();
    try {
      await w.write(text);
      await w.close();
    } catch (e) {
      if (w.abort) { try { await w.abort(); } catch (ignore) { /* keep the first error */ } }
      throw e;
    }
    return (await fh.getFile()).lastModified;
  }
  async function removeFile(dir, name) {
    try { await dir.removeEntry(name); } catch (e) { if (!isNotFound(e)) throw e; }
  }
  async function listNames(dir) {
    var names = [], it = dir.values();
    for (;;) {
      var r = await it.next();
      if (r.done) break;
      if (r.value.kind === "file") names.push(r.value.name);
    }
    return names;
  }

  // ---- the adapter ----
  function FileFolderAdapter(opts) {
    opts = opts || {};
    this.kind = "folder";
    this.dirHandle = opts.dirHandle || null;
    this._inject = opts.injectScript || defaultInjectScript;
    this._pick = opts.pickDirectory || defaultPickDirectory;
    this._idb = opts.idb === undefined ? idb : opts.idb;
    this._now = opts.now || function () { return new Date(); };
    this.sessionId = opts.sessionId || EDMS.util.uid("s");
    this._machine = opts.machine || "";
    this._dataUrl = opts.dataUrl || "data/data.js";
    this._lastModified = null;
    this._backedUp = false;
  }
  Object.defineProperty(FileFolderAdapter.prototype, "canWrite", {
    get: function () { return !!this.dirHandle; }
  });

  FileFolderAdapter.prototype._dataDir = function (create) {
    if (!this.dirHandle) return Promise.reject(fail("NOT_CONNECTED", "Not connected to the project folder"));
    return this.dirHandle.getDirectoryHandle("data", create ? { create: true } : undefined);
  };

  // Reader path: <script src="data/data.js?t=..."> sets window.EDMS_DATA.
  async function scriptLoad(inject, url, now) {
    delete g.EDMS_DATA; // never hand back data left from an earlier load
    await inject(url + (url.indexOf("?") < 0 ? "?" : "&") + "t=" + now().getTime());
    var data = g.EDMS_DATA;
    delete g.EDMS_DATA;
    if (!data || typeof data !== "object") throw fail("LOAD_FAILED", url + " did not define window.EDMS_DATA");
    return { db: EDMS.model.migrate(data), info: { source: "script", lastModified: null } };
  }
  storage.scriptLoad = scriptLoad;

  FileFolderAdapter.prototype.load = async function () {
    if (!this.dirHandle) return scriptLoad(this._inject, this._dataUrl, this._now);
    var dir;
    try { dir = await this._dataDir(false); } catch (e) {
      if (isNotFound(e)) throw fail("LOAD_FAILED", "The data folder is missing");
      throw e;
    }
    var f = await readFile(dir, "data.js");
    if (!f) throw fail("LOAD_FAILED", "data/data.js is missing");
    var db = EDMS.model.migrate(EDMS.serialize.fromDataJs(f.text));
    this._lastModified = f.lastModified;
    return { db: db, info: { source: "folder", lastModified: f.lastModified } };
  };

  async function hasPermission(h) {
    if (h.queryPermission && (await h.queryPermission(RW)) === "granted") return true;
    if (h.requestPermission) return (await h.requestPermission(RW)) === "granted";
    return false;
  }
  function isMissing(e) { return isNotFound(e) || (!!e && e.name === "TypeMismatchError"); }
  async function hasEntry(dir, kind, name) {
    try {
      if (kind === "dir") await dir.getDirectoryHandle(name); else await dir.getFileHandle(name);
      return true;
    } catch (e) {
      if (isMissing(e)) return false;
      throw e; // a real access error is not a wrong folder: let the caller show it as it is
    }
  }
  // Returns null when dir is a project folder (it holds data/data.js), else the WRONG_FOLDER error.
  async function checkProjectFolder(dir) {
    if (await hasEntry(dir, "dir", "data")) {
      var data = await dir.getDirectoryHandle("data");
      if (await hasEntry(data, "file", "data.js")) return null;
    }
    var name = dir && dir.name ? "\"" + dir.name + "\"" : "That folder";
    if (await hasEntry(dir, "file", "data.js")) {
      return fail("WRONG_FOLDER", name + " is the data folder. Pick the folder above it: the PortableEDMS folder, " +
        "which holds index.html and the data folder.", { reason: "PICKED_DATA_FOLDER", folder: dir.name || "" });
    }
    return fail("WRONG_FOLDER", name + " has no data folder with data.js in it. Pick the PortableEDMS folder, " +
      "which holds index.html and the data folder.", { reason: "NO_DATA_FILE", folder: dir.name || "" });
  }

  // Needs a user gesture in the browser (it may show the folder picker or a permission prompt).
  FileFolderAdapter.prototype.connect = async function () {
    var dir = this.dirHandle, remembered = false;
    if (!dir && this._idb) {
      try {
        var h = await this._idb.getHandle();
        if (h && (await hasPermission(h))) { dir = h; remembered = true; }
      } catch (e) { dir = null; } // a stale or unusable remembered handle: fall back to the picker
    }
    if (remembered) {
      var bad = null;
      try { bad = await checkProjectFolder(dir); } catch (e) { bad = e; }
      if (bad) {
        // The remembered folder was moved, emptied, or is another copy: forget it and ask again.
        if (this._idb.clearHandle) { try { await this._idb.clearHandle(); } catch (e) { /* optional */ } }
        dir = null;
      }
    }
    if (!dir) {
      dir = await this._pick();
      var wrong = await checkProjectFolder(dir);
      if (wrong) throw wrong;
    }
    this.dirHandle = dir;
    if (this._idb) { try { await this._idb.setHandle(dir); } catch (e) { /* remembering is optional */ } }
  };

  async function readLock(dir) {
    var f = await readFile(dir, "edit.lock");
    if (!f) return null;
    try {
      var l = JSON.parse(f.text);
      if (l && typeof l === "object") return l;
    } catch (e) { /* fall through */ }
    return { unreadable: true };
  }

  FileFolderAdapter.prototype.acquireLock = async function (o) {
    o = o || {};
    var dir = await this._dataDir(false);
    var lock = await readLock(dir);
    if (lock && lock.sessionId !== this.sessionId && !o.force) {
      var since = Date.parse(lock.since);
      var stale = lock.unreadable || isNaN(since) || this._now().getTime() - since >= STALE_MS;
      return {
        ok: false,
        holder: {
          user: lock.unreadable ? null : (lock.user || null),
          machine: lock.unreadable ? null : (lock.machine || null),
          since: lock.unreadable ? null : (lock.since || null),
          sessionId: lock.unreadable ? null : (lock.sessionId || null)
        },
        stale: !!stale
      };
    }
    var mine = { user: o.user || "", machine: this._machine, since: this._now().toISOString(), sessionId: this.sessionId };
    if (lock && lock.sessionId === this.sessionId && lock.since) mine.since = lock.since;
    await writeFile(dir, "edit.lock", JSON.stringify(mine, null, 1));
    return { ok: true };
  };

  FileFolderAdapter.prototype.releaseLock = async function () {
    var dir = await this._dataDir(false);
    var lock = await readLock(dir);
    if (lock && lock.sessionId === this.sessionId) await removeFile(dir, "edit.lock");
  };

  // Copies the current data.js text into data/backups and prunes to the newest 30.
  FileFolderAdapter.prototype._backup = async function (text, now) {
    var bdir = await this.dirHandle.getDirectoryHandle("data", { create: true })
      .then(function (d) { return d.getDirectoryHandle("backups", { create: true }); });
    var name = "data-" + stamp(now) + ".js";
    await writeFile(bdir, name, text);
    var dated = (await listNames(bdir)).filter(function (n) { return BACKUP_NAME.test(n); }).sort();
    for (var i = 0; i < dated.length - KEEP_BACKUPS; i++) await removeFile(bdir, dated[i]);
    return "data/backups/" + name;
  };

  FileFolderAdapter.prototype._newestBackupDay = async function () {
    var data = await this._dataDir(false), bdir;
    try { bdir = await data.getDirectoryHandle("backups"); } catch (e) { if (isNotFound(e)) return null; throw e; }
    var days = (await listNames(bdir)).map(function (n) { var m = BACKUP_NAME.exec(n); return m ? m[1] : null; })
      .filter(Boolean).sort();
    return days.length ? days[days.length - 1] : null;
  };

  // Dated backup file names in data/backups, oldest first ([] when the folder is missing).
  FileFolderAdapter.prototype.listBackups = async function () {
    var data = await this._dataDir(false), bdir;
    try { bdir = await data.getDirectoryHandle("backups"); } catch (e) { if (isNotFound(e)) return []; throw e; }
    return (await listNames(bdir)).filter(function (n) { return BACKUP_NAME.test(n); }).sort();
  };

  // Order: validate, lock still ours, data.js unchanged since load (RF4), backup, write.
  FileFolderAdapter.prototype.save = async function (db) {
    if (!this.dirHandle) throw fail("NOT_CONNECTED", "Not connected to the project folder");
    if (this._lastModified === null) throw fail("NOT_LOADED", "Load data/data.js before saving");
    var errors = EDMS.model.validateDb(db);
    if (errors.length) throw fail("INVALID", "The database has errors and was not saved: " + errors[0], { errors: errors });
    var text = EDMS.serialize.toDataJs(db);
    var dir = await this._dataDir(false);

    var lock = await readLock(dir);
    if (lock && lock.sessionId !== this.sessionId) {
      throw fail("LOCK_LOST", "Another session" + (lock.user ? " (" + lock.user + ")" : "") + " has taken over editing", { holder: lock });
    }
    var current = await readFile(dir, "data.js");
    if (!current || current.lastModified !== this._lastModified) {
      throw fail("CONFLICT", "data/data.js was changed by someone else since it was loaded. Reload before editing.");
    }

    var now = this._now(), backup = null, today = localDay(now);
    if (!this._backedUp || (await this._newestBackupDay()) !== today) {
      backup = await this._backup(current.text, now);
      this._backedUp = true;
    }
    this._lastModified = await writeFile(dir, "data.js", text);
    return { savedAt: now.toISOString(), backup: backup };
  };

  storage.FileFolderAdapter = FileFolderAdapter;
  storage.STALE_LOCK_MS = STALE_MS;
  storage.KEEP_BACKUPS = KEEP_BACKUPS;
})(typeof window !== "undefined" ? window : globalThis);
