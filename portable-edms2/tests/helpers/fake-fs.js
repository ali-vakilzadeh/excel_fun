// In-memory stand-in for the File System Access API (FileSystemDirectoryHandle /
// FileSystemFileHandle), enough for the storage adapter tests. Behaves like the browser:
// - getFile() returns a snapshot {name, size, lastModified, text()}
// - createWritable() buffers writes and commits them on close()
// - missing entries throw an error whose name is 'NotFoundError'
// - values() is an async iterator over child handles with .name and .kind
// lastModified comes from a shared tick that only goes up, so two writes never share one.
"use strict";

let tick = 1765000000000;
function nextTick() { tick += 1000; return tick; }

function notFound(name) {
  const e = new Error("A requested file or directory could not be found: " + name);
  e.name = "NotFoundError";
  return e;
}

class FakeFile {
  constructor(name, text) {
    this.kind = "file";
    this.name = name;
    this._text = text || "";
    this._lastModified = nextTick();
  }
  async getFile() {
    const text = this._text, name = this.name;
    return { name, size: text.length, lastModified: this._lastModified, text: async () => text };
  }
  async createWritable() {
    const self = this;
    let buf = "";
    return {
      async write(data) {
        if (data && typeof data === "object" && data.type === "write") data = data.data;
        buf += String(data);
      },
      async close() { self._text = buf; self._lastModified = nextTick(); },
      async abort() { buf = ""; }
    };
  }
  _set(text) { this._text = text; this._lastModified = nextTick(); }
}

class FakeDir {
  constructor(name) {
    this.kind = "directory";
    this.name = name || "root";
    this._entries = new Map();
    this.permission = "granted";
  }
  async getDirectoryHandle(name, opts) {
    const e = this._entries.get(name);
    if (e && e.kind === "directory") return e;
    if (e) { const t = new Error("Not a directory: " + name); t.name = "TypeMismatchError"; throw t; }
    if (!(opts && opts.create)) throw notFound(name);
    const d = new FakeDir(name);
    this._entries.set(name, d);
    return d;
  }
  async getFileHandle(name, opts) {
    const e = this._entries.get(name);
    if (e && e.kind === "file") return e;
    if (e) { const t = new Error("Not a file: " + name); t.name = "TypeMismatchError"; throw t; }
    if (!(opts && opts.create)) throw notFound(name);
    const f = new FakeFile(name, "");
    this._entries.set(name, f);
    return f;
  }
  async removeEntry(name) {
    if (!this._entries.has(name)) throw notFound(name);
    this._entries.delete(name);
  }
  values() {
    const list = Array.from(this._entries.values());
    let i = 0;
    const it = {
      next: async () => (i < list.length ? { value: list[i++], done: false } : { value: undefined, done: true }),
      [Symbol.asyncIterator]() { return it; }
    };
    return it;
  }
  async queryPermission() { return this.permission; }
  async requestPermission() { return this.permission; }
}

// ---- helpers for tests (paths use '/') ----
function walk(root, path, create) {
  const parts = path.split("/");
  const fileName = parts.pop();
  let dir = root;
  for (const p of parts) {
    let next = dir._entries.get(p);
    if (!next) {
      if (!create) return { dir: null, fileName };
      next = new FakeDir(p);
      dir._entries.set(p, next);
    }
    dir = next;
  }
  return { dir, fileName };
}

// makeRoot({'data/data.js': '...', 'data/backups/.keep': ''})
function makeRoot(files) {
  const root = new FakeDir("portable-edms");
  Object.keys(files || {}).forEach((p) => writeText(root, p, files[p]));
  return root;
}
function writeText(root, path, text) {
  const { dir, fileName } = walk(root, path, true);
  const f = dir._entries.get(fileName);
  if (f) f._set(text);
  else dir._entries.set(fileName, new FakeFile(fileName, text));
}
function readText(root, path) {
  const { dir, fileName } = walk(root, path, false);
  const f = dir && dir._entries.get(fileName);
  return f && f.kind === "file" ? f._text : null;
}
function exists(root, path) { return readText(root, path) !== null; }
function list(root, dirPath) {
  const { dir } = walk(root, dirPath + "/x", false);
  return dir ? Array.from(dir._entries.keys()).sort() : [];
}
function remove(root, path) {
  const { dir, fileName } = walk(root, path, false);
  if (dir) dir._entries.delete(fileName);
}
// Simulates another editor writing the file: new content and a newer lastModified.
function touchExternal(root, path, text) {
  writeText(root, path, text === undefined ? (readText(root, path) || "") + "\n// edited elsewhere\n" : text);
}

module.exports = { FakeDir, FakeFile, makeRoot, writeText, readText, exists, list, remove, touchExternal };
