// Uploads and the file route (spec 11): type checks by extension and content, sanitised names,
// temp copies in dcc-files/.incoming, the final folders, and who may open which file.
const MB = 1024 * 1024;
const TYPES = { pdf: "PDF", dwg: "DWG", docx: "DOCX", xlsx: "XLSX", pptx: "PPTX" };
const OOXML = { docx: true, xlsx: true, pptx: true };
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const INCOMING = ".incoming";
const MAX_NAME = 120;
const BS = String.fromCharCode(92);

function paths() { return require(__hooks + "/lib/paths.js"); }
function fail(status, code, message) { return require(__hooks + "/lib/auth.js").fail(status, code, message); }
function bad(message) { return fail(400, "BAD_FILE", message); }

// ---- names ----------------------------------------------------------------------------
function extOf(name) {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}

// [A-Za-z0-9 ._()-] only; a leading dot or a Windows device name gets a '_' in front.
function sanitize(name) {
  let s = String(name == null ? "" : name).replace(/[^A-Za-z0-9 ._()-]/g, "_");
  if (s === "") s = "_";
  if (s.length > MAX_NAME) {
    const i = s.lastIndexOf(".");
    const ext = i > 0 && s.length - i <= 10 ? s.slice(i) : "";
    s = s.slice(0, MAX_NAME - ext.length) + ext;
  }
  if (s.charAt(0) === "." || RESERVED.test(s.split(".")[0])) s = "_" + s;
  return s;
}

// ---- checks ---------------------------------------------------------------------------
function readText(f, maxBytes) {
  const r = f.reader.open();
  try { return toString(r, maxBytes); } finally { r.close(); }
}

// Refuses a file whose extension or content is not an accepted type, or whose size is 0 or
// over maxMb. Only the first 16 bytes are read, except for OOXML: its entry names are scanned
// (they are never compressed; a macro-enabled content type is found only when stored plain).
function check(f, maxMb) {
  const name = String(f.originalName || "");
  const ext = extOf(name);
  const kind = TYPES[ext];
  if (!kind) throw bad(name + ": this type of file is not allowed (only PDF, DWG, DOCX, XLSX and PPTX)");
  if (!(f.size > 0)) throw bad(name + " is empty");
  if (f.size > maxMb * MB) throw bad(name + " is over " + maxMb + " MB");
  const head = readText(f, 16);
  const real = ext === "pdf" ? head.indexOf("%PDF-") === 0 : ext === "dwg" ? head.indexOf("AC10") === 0 : head.indexOf("PK") === 0;
  if (!real) throw bad(name + " is not a real " + kind);
  if (OOXML[ext]) {
    const all = readText(f, f.size + 1);
    if (all.indexOf("[Content_Types].xml") < 0) throw bad(name + " is not a real " + kind);
    if (all.indexOf("vbaProject") >= 0 || all.indexOf("macrosheets/") >= 0 || all.indexOf("macroEnabled") >= 0) {
      throw bad(name + " contains macros: save it as a plain " + kind + " without macros");
    }
  }
  return ext;
}

function exists(abs) {
  try { $os.stat(abs); return true; } catch (_) { return false; }
}
function removeQuiet(abs) {
  try { $os.remove(abs); } catch (_) { /* already gone */ }
}

// ---- one op's uploads -----------------------------------------------------------------
function isObj(v) { return v && typeof v === "object" && !Array.isArray(v); }

// Every {upload} object in args, with its holder; refuses file objects given as paths.
function refs(args) {
  const out = [];
  (function walk(v, holder, key) {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, v, i)); return; }
    if (!isObj(v)) return;
    if (Object.prototype.hasOwnProperty.call(v, "upload")) { out.push({ holder: holder, key: key, part: String(v.upload) }); return; }
    if (Object.prototype.hasOwnProperty.call(v, "path")) throw bad("Files must be sent as uploads with the request, not as paths");
    Object.keys(v).forEach((k) => walk(v[k], v, k));
  })(args, null, null);
  return out;
}

function partFile(e, part) {
  let list = [];
  try { list = e.findUploadedFiles(part) || []; } catch (_) { list = []; }
  if (list.length !== 1) throw bad("The file for part " + part + " is missing");
  return list[0];
}

// begin(e, args, maxMb): checks every {upload} part, then copies each into dcc-files/.incoming
// and puts {path: '.incoming/...', name, size} in its place in args. The returned session
// places the files once the op has run (place), moves them (move), and cleans up (cleanup).
function begin(e, args, maxMb) {
  const list = refs(args);
  const seen = Object.create(null);
  const parts = list.map((r) => {
    if (seen[r.part]) throw bad("The file part " + r.part + " is used twice");
    seen[r.part] = true;
    const f = partFile(e, r.part);
    return { ref: r, file: f, ext: check(f, maxMb) };
  });

  const root = paths().dccFiles();
  const temps = Object.create(null);   // temp relative path -> {name, size, abs}
  const session = { args: args, temps: temps, final: Object.create(null), moved: [] };
  if (parts.length) $os.mkdirAll(root + "/" + INCOMING, 0o755);
  try {
    parts.forEach((p) => {
      const rel = INCOMING + "/" + $security.randomString(24) + "." + p.ext;
      const fsRoot = $os.openRoot(root);
      try {
        const w = fsRoot.create(rel);
        try {
          const r = p.file.reader.open();
          try { w.readFrom(r); } finally { r.close(); }
        } finally { w.close(); }
      } finally { fsRoot.close(); }
      temps[rel] = { name: sanitize(p.file.originalName), size: p.file.size, abs: root + "/" + rel };
      p.ref.holder[p.ref.key] = { path: rel, name: temps[rel].name, size: p.file.size };
    });
  } catch (err) {
    cleanup(session);
    throw err;
  }
  return session;
}

// The final relative path of every temp file the op linked, written into the records with
// model.update (so the journal persists them). Folders: <party code>/<docNo>/<rev>/ for
// revision files, the same with '<number> ' in front for comment and reply sheets,
// transmittals/<number>/ for cover files. Names already on disk or taken in this op get ' (n)'.
function place(session, EDMS, db) {
  const temps = session.temps, final = session.final;
  const root = paths().dccFiles();
  const taken = Object.create(null);
  if (!Object.keys(temps).length) return final;
  const get = (coll, id) => EDMS.model.get(db, coll, id);
  function party(id) {
    const p = (db.settings.parties || []).filter((x) => x.id === id)[0];
    return sanitize((p && p.code) || id || "unknown");
  }
  function revFolder(revId) {
    const rev = get("revisions", revId);
    const doc = rev ? get("documents", rev.docId) : null;
    if (!rev || !doc) throw bad("A file belongs to a revision that does not exist");
    return party(doc.originatorId) + "/" + sanitize(doc.docNo) + "/" + sanitize(rev.rev);
  }
  function unique(folder, name) {
    const i = name.lastIndexOf(".");
    const stem = i > 0 ? name.slice(0, i) : name, ext = i > 0 ? name.slice(i) : "";
    let cand = name;
    for (let n = 2; taken[(folder + "/" + cand).toLowerCase()] || exists(root + "/" + folder + "/" + cand); n++) cand = stem + " (" + n + ")" + ext;
    taken[(folder + "/" + cand).toLowerCase()] = true;
    return cand;
  }
  function assign(tmp, folderFn, prefix) {
    if (typeof tmp !== "string" || !temps[tmp]) return null;
    if (!final[tmp]) {
      const folder = folderFn();
      final[tmp] = folder + "/" + unique(folder, (prefix || "") + temps[tmp].name);
    }
    return final[tmp];
  }

  const done = Object.create(null);
  (db.__journal || []).forEach((j) => {
    const k = j.coll + "|" + j.id;
    if (done[k] || j.op === "remove") return;
    done[k] = true;
    const rec = get(j.coll, j.id);
    if (!rec) return;
    if (j.coll === "revisions") {
      const folder = () => revFolder(rec.id);
      let changed = false;
      const files = (rec.files || []).map((f) => {
        const p = assign(f && f.path, folder);
        if (!p) return f;
        changed = true;
        return { path: p, name: p.slice(p.lastIndexOf("/") + 1), size: f.size };
      });
      const one = assign(rec.file, folder);
      if (changed || one) EDMS.model.update(db, "revisions", rec.id, one ? { files: files, file: one } : { files: files });
    } else if (j.coll === "transmittals") {
      const p = assign(rec.file, () => "transmittals/" + sanitize(rec.number));
      if (p) EDMS.model.update(db, "transmittals", rec.id, { file: p });
    } else if (j.coll === "commentSheets" || j.coll === "replySheets") {
      const p = assign(rec.file, () => revFolder(rec.revId), rec.number + " ");
      if (p) EDMS.model.update(db, j.coll, rec.id, { file: p });
    }
  });
  Object.keys(temps).forEach((t) => { if (!final[t]) throw bad(temps[t].name + " was sent but the operation does not keep it"); });
  return final;
}

// x with every temp path replaced by its final path (file objects also get the final name).
function remap(session, x) {
  const final = session.final;
  if (typeof x === "string") return final[x] || x;
  if (Array.isArray(x)) return x.map((v) => remap(session, v));
  if (!isObj(x)) return x;
  const out = {};
  Object.keys(x).forEach((k) => { out[k] = remap(session, x[k]); });
  if (typeof x.path === "string" && final[x.path] && typeof x.name === "string") out.name = out.path.slice(out.path.lastIndexOf("/") + 1);
  return out;
}

// Moves the placed files to their final names (last step inside the transaction).
function move(session) {
  const root = paths().dccFiles();
  Object.keys(session.final).forEach((tmp) => {
    const to = root + "/" + session.final[tmp];
    if (exists(to)) throw fail(409, "CONFLICT", session.final[tmp] + " already exists: please send again");
    $os.mkdirAll(to.slice(0, to.lastIndexOf("/")), 0o755);
    $os.rename(session.temps[tmp].abs, to);
    session.moved.push({ from: session.temps[tmp].abs, to: to });
  });
}

// Puts moved files back to their temp names (a failed or retried transaction).
function undo(session) {
  while (session.moved.length) {
    const m = session.moved.pop();
    try { $os.rename(m.to, m.from); } catch (_) { removeQuiet(m.to); }
  }
  session.final = Object.create(null);
}

// Deletes the temp files that were not moved.
function cleanup(session) {
  Object.keys(session.temps).forEach((t) => removeQuiet(session.temps[t].abs));
}

// ---- the file route -------------------------------------------------------------------
// A relative path inside dcc-files: '/' separators, no '.', '..' or empty segments, no drive,
// no backslash, no control characters, not a temp file.
function validPath(p) {
  if (typeof p !== "string" || p === "" || p.length > 1000) return false;
  if (p.indexOf(BS) >= 0 || p.indexOf(":") >= 0 || p.charAt(0) === "/") return false;
  for (let i = 0; i < p.length; i++) if (p.charCodeAt(i) < 32) return false;
  const segs = p.split("/");
  if (segs[0] === INCOMING) return false;
  return segs.every((s) => s !== "" && s !== "." && s !== "..");
}

// Every path a db links in a file field.
function linkedPaths(db) {
  const set = Object.create(null);
  const add = (p) => { if (typeof p === "string" && p) set[p] = true; };
  (db.revisions || []).forEach((r) => { add(r.file); (r.files || []).forEach((f) => add(f && f.path)); });
  (db.transmittals || []).forEach((t) => { add(t.file); (t.items || []).forEach((i) => add(i && i.file)); });
  (db.commentSheets || []).forEach((c) => add(c.file));
  (db.replySheets || []).forEach((c) => add(c.file));
  return set;
}

// Is p linked by a record in a file field? One SQL statement over the stored records.
function linkedAnywhere(app, p) {
  const m = new DynamicModel({ j: 0 });
  app.db().newQuery(
    "SELECT (EXISTS(SELECT 1 FROM revisions AS r, json_each(r.data, '$.files') AS f WHERE json_extract(f.value, '$.path') = {:p})" +
    " OR EXISTS(SELECT 1 FROM revisions WHERE json_extract(data, '$.file') = {:p})" +
    " OR EXISTS(SELECT 1 FROM transmittals WHERE json_extract(data, '$.file') = {:p})" +
    " OR EXISTS(SELECT 1 FROM transmittals AS t, json_each(t.data, '$.items') AS i WHERE json_extract(i.value, '$.file') = {:p})" +
    " OR EXISTS(SELECT 1 FROM commentSheets WHERE json_extract(data, '$.file') = {:p})" +
    " OR EXISTS(SELECT 1 FROM replySheets WHERE json_extract(data, '$.file') = {:p})) AS j").bind({ p: p }).one(m);
  return !!m.j;
}

// GET /api/edms/file?path&token: the file token's user, a valid path, and the read rules of the
// records: a vendor only files linked in their own part of the db (spec 14), everyone else any
// linked file. Unlinked files (temp files, strays) are not served.
function serve(e) {
  const auth = require(__hooks + "/lib/auth.js");
  try {
    const q = e.requestInfo().query || {};
    const token = String(q.token || "");
    let rec = null;
    try { rec = token ? e.app.findAuthRecordByToken(token, "file") : null; } catch (_) { rec = null; }
    if (!rec || rec.collection().name !== "users") throw fail(401, "AUTH", "Please log in again");
    if (!rec.getBool("active")) throw fail(403, "DISABLED", "Your account is disabled");
    const user = auth.userJson(rec);
    const p = String(q.path == null ? "" : q.path);
    if (!validPath(p)) throw fail(400, "BAD_PATH", "That is not a valid file path");
    if (user.role === "vendor") {
      const EDMS = require(__hooks + "/lib/core.js")();
      const db = require(__hooks + "/lib/store.js").loadDb(e.app);
      if (!linkedPaths(EDMS.scope.forUser(db, user))[p]) throw fail(403, "FORBIDDEN", "You may not open this file");
    } else if (!linkedAnywhere(e.app, p)) {
      throw fail(404, "NOT_FOUND", "File not found");
    }
    let info = null;
    try { info = $os.stat(paths().dccFiles() + "/" + p); } catch (_) { info = null; }
    if (!info || info.isDir()) throw fail(404, "NOT_FOUND", "File not found");
    e.response.header().set("Content-Disposition", "inline");
    return e.fileFS($os.dirFS(paths().dccFiles()), p);
  } catch (err) {
    return auth.send(e, err);
  }
}

module.exports = {
  MB: MB, INCOMING: INCOMING,
  sanitize: sanitize, check: check, refs: refs, begin: begin, place: place, remap: remap,
  move: move, undo: undo, cleanup: cleanup, validPath: validPath, linkedPaths: linkedPaths, serve: serve
};
