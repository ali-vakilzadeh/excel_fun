"use strict";
// Uploads (spec 11, RF4): multipart ops, checks by extension and content, files copied into
// dcc-files/ under sanitised, never-overwritten names; the file token and the file route (RF1).
// Every fixture file is built here: PDF and DWG headers, OOXML zips with a deflated
// [Content_Types].xml (as Office writes it), an exe disguised as a PDF.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { describe, before, after } = require("node:test");
const { startServer, serverTest, hasExe } = require("./helpers/server");

const BS = String.fromCharCode(92);

// ---- fixture files -----------------------------------------------------------------
function pdf(size, seed) {
  const head = Buffer.from("%PDF-1.4" + String.fromCharCode(10) + "% " + (seed || "x") + String.fromCharCode(10));
  const tail = Buffer.from(String.fromCharCode(10) + "%%EOF");
  const n = Math.max(size || 64, head.length + tail.length);
  const b = Buffer.alloc(n, 0x41);
  head.copy(b, 0);
  tail.copy(b, n - tail.length);
  for (let i = head.length; i < n - tail.length; i += 97) b[i] = (i * 7) & 0xff;   // not all one byte
  return b;
}
function dwg() { return Buffer.concat([Buffer.from("AC1032"), Buffer.alloc(200, 7)]); }

// A minimal zip: entries {name, data, deflate}. Office deflates its XML parts.
function zip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.from(e.data);
    const body = e.deflate ? zlib.deflateRawSync(raw) : raw;
    const name = Buffer.from(e.name);
    const crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(e.deflate ? 8 : 0, 8); lh.writeUInt32LE(0, 10); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(e.deflate ? 8 : 0, 10); ch.writeUInt32LE(0, 12); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, body);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat(locals.concat([cd, end]));
}
function types(main) {
  return '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Override PartName="/main.xml" ContentType="' + main + '"/></Types>';
}
const XML = "<x>" + "text ".repeat(200) + "</x>";
function docx() {
  return zip([{ name: "[Content_Types].xml", data: types("application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"), deflate: true },
    { name: "word/document.xml", data: XML, deflate: true }]);
}
function xlsx() {
  return zip([{ name: "[Content_Types].xml", data: types("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"), deflate: true },
    { name: "xl/workbook.xml", data: XML, deflate: true }]);
}
function pptx() {
  return zip([{ name: "[Content_Types].xml", data: types("application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"), deflate: true },
    { name: "ppt/presentation.xml", data: XML, deflate: true }]);
}
// A .docm renamed .docx: the macro-enabled type is inside the deflated XML, the VBA part is an entry.
function docmAsDocx() {
  return zip([{ name: "[Content_Types].xml", data: types("application/vnd.ms-word.document.macroEnabled.main+xml"), deflate: true },
    { name: "word/document.xml", data: XML, deflate: true }, { name: "word/vbaProject.bin", data: "VBA-BYTES", deflate: true }]);
}
// An .xlsx with an Excel 4 macro sheet.
function xlsxMacroSheet() {
  return zip([{ name: "[Content_Types].xml", data: types("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"), deflate: true },
    { name: "xl/workbook.xml", data: XML, deflate: true }, { name: "xl/macrosheets/sheet1.xml", data: XML, deflate: true }]);
}
function exe() { return Buffer.concat([Buffer.from("MZ"), Buffer.alloc(300, 0x90)]); }

// ---- helpers -------------------------------------------------------------------------
async function suToken(s) { return s.superuserToken(); }

function list(dir) {
  try { return fs.readdirSync(dir).sort(); } catch (_) { return []; }
}

describe("server uploads and the file route", () => {
  let s, tok = {}, ids = {}, dccFiles;
  const op = (token, name, args) => s.api("POST", "/api/edms/op", { name, args }, token);
  const send = (token, name, args, files) => s.upload("/api/edms/op", { name, args }, files, token);
  async function ok(r, what) { assert.equal(r.status, 200, what + " " + JSON.stringify(r.body)); return r.body.result; }
  const version = async () => (await s.api("GET", "/api/edms/version", undefined, tok.dcc1)).body.version;
  async function dccDb() { return (await s.api("GET", "/api/edms/db", undefined, tok.dcc1)).body.db; }
  async function fileToken(token) {
    const r = await s.api("POST", "/api/edms/file-token", {}, token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(typeof r.body.token, "string");
    return r.body.token;
  }
  async function open(p, token) {
    const res = await fetch(s.url + "/api/edms/file?path=" + encodeURIComponent(p) + "&token=" + encodeURIComponent(token));
    const buf = Buffer.from(await res.arrayBuffer());
    let body = null;
    try { body = JSON.parse(buf.toString("utf8")); } catch (_) { /* a file */ }
    return { status: res.status, buf, body, headers: res.headers };
  }
  // A refused upload writes nothing: same version, no temp files, no folder for the document.
  async function refused(r, status, re, v0, folder) {
    assert.equal(r.status, status, JSON.stringify(r.body));
    if (re) assert.match(r.body.message, re);
    assert.equal(await version(), v0, "nothing persisted");
    assert.deepStrictEqual(list(path.join(dccFiles, ".incoming")), [], "no temp files left");
    if (folder) assert.equal(fs.existsSync(path.join(dccFiles, folder)), false, folder + " was created");
  }
  const item = (docId, rev, files, extra) => Object.assign({ docId, rev, purpose: "IFR", files: files.map((f) => ({ upload: f })) }, extra || {});

  before(async () => {
    if (!hasExe()) return;
    s = await startServer();
    dccFiles = path.join(s.root, "dcc-files");
    for (const u of ["dcc1", "vendor1", "vendor2", "agent", "client", "viewer"]) tok[u] = await s.login(u, "0000");
    const add = async (no, ven) => (await ok(await op(tok.dcc1, "addDocument", { docNo: no, title: no + " title", originatorId: ven, targetFinal: "AFC" }), no)).id;
    for (const no of ["V1-001", "V1-002", "V1-003", "V1-004", "V1-005", "V1-006"]) ids[no] = await add(no, "p_V1");
    ids["V2-001"] = await add("V2-001", "p_V2");
  });
  after(async () => { if (s) await s.stop(); });

  serverTest("vendor1 submits a PDF and a DOCX with a cover file: copied byte for byte, paths in the db", async () => {
    const a = pdf(5000, "a"), b = docx(), cover = pdf(300, "cover");
    const r = await send(tok.vendor1, "submit", { notes: "first", file: { upload: "f3" }, items: [item(ids["V1-001"], "A", ["f1", "f2"])] },
      { f1: { filename: "Datasheet.pdf", bytes: a }, f2: { filename: "Calc note.docx", bytes: b }, f3: { filename: "cover.pdf", bytes: cover } });
    const res = await ok(r, "submit");
    const files = res.revisions[0].files;
    assert.deepStrictEqual(files, [
      { path: "V1/V1-001/A/Datasheet.pdf", name: "Datasheet.pdf", size: a.length },
      { path: "V1/V1-001/A/Calc note.docx", name: "Calc note.docx", size: b.length }
    ]);
    assert.ok(fs.readFileSync(path.join(dccFiles, "V1/V1-001/A/Datasheet.pdf")).equals(a));
    assert.ok(fs.readFileSync(path.join(dccFiles, "V1/V1-001/A/Calc note.docx")).equals(b));
    const trNo = res.tr.number;
    assert.equal(res.tr.file, "transmittals/" + trNo + "/cover.pdf");
    assert.ok(fs.readFileSync(path.join(dccFiles, "transmittals", trNo, "cover.pdf")).equals(cover));
    const db = await dccDb();
    const rev = db.revisions.find((x) => x.docId === ids["V1-001"]);
    assert.deepStrictEqual(rev.files, files);
    assert.equal(db.transmittals.find((t) => t.number === trNo).file, res.tr.file);
    assert.deepStrictEqual(list(path.join(dccFiles, ".incoming")), []);
    ids.revV1A = rev.id;
    ids.v1File = files[0].path;
  });

  serverTest("RF4: disguised, macro, empty and foreign files are refused and nothing is written", async () => {
    const v0 = await version();
    const one = (filename, bytes) => send(tok.vendor1, "submit", { items: [item(ids["V1-002"], "A", ["f1"])] }, { f1: { filename, bytes } });
    await refused(await one("report.pdf", exe()), 400, /not a real PDF/, v0, "V1/V1-002");
    await refused(await one("plan.dwg", pdf(100)), 400, /not a real DWG/, v0, "V1/V1-002");
    await refused(await one("macro.docm", docmAsDocx()), 400, /not allowed/, v0, "V1/V1-002");
    await refused(await one("old.doc", pdf(100)), 400, /not allowed/, v0, "V1/V1-002");
    await refused(await one("setup.exe", exe()), 400, /not allowed/, v0, "V1/V1-002");
    await refused(await one("macro.docx", docmAsDocx()), 400, /contains macros/, v0, "V1/V1-002");
    await refused(await one("xl4.xlsx", xlsxMacroSheet()), 400, /contains macros/, v0, "V1/V1-002");
    await refused(await one("fake.docx", pdf(100)), 400, /not a real DOCX/, v0, "V1/V1-002");
    await refused(await one("bare.xlsx", zip([{ name: "xl/workbook.xml", data: XML }])), 400, /not a real XLSX/, v0, "V1/V1-002");
    await refused(await one("empty.pdf", Buffer.alloc(0)), 400, /empty/, v0, "V1/V1-002");
    // One bad file refuses the whole op, the good one included.
    const two = await send(tok.vendor1, "submit", { items: [item(ids["V1-002"], "A", ["f1", "f2"])] },
      { f1: { filename: "good.pdf", bytes: pdf(100) }, f2: { filename: "bad.pdf", bytes: exe() } });
    await refused(two, 400, /bad.pdf/, v0, "V1/V1-002");
    // A refused op (the document is someone else's) leaves no temp files either.
    const theirs = await send(tok.vendor1, "submit", { items: [item(ids["V2-001"], "A", ["f1"])] }, { f1: { filename: "x.pdf", bytes: pdf(100) } });
    await refused(theirs, 403, null, v0, "V2");
    // Valid PPTX, XLSX and DWG pass.
    const okr = await send(tok.vendor1, "submit", { items: [item(ids["V1-002"], "A", ["f1", "f2", "f3"])] },
      { f1: { filename: "slides.pptx", bytes: pptx() }, f2: { filename: "list.XLSX", bytes: xlsx() }, f3: { filename: "plan.dwg", bytes: dwg() } });
    const res = await ok(okr, "valid office files");
    assert.deepStrictEqual(res.revisions[0].files.map((f) => f.path), ["V1/V1-002/A/slides.pptx", "V1/V1-002/A/list.XLSX", "V1/V1-002/A/plan.dwg"]);
  });

  serverTest("RF4: a file over settings.maxUploadMb is refused", async () => {
    const su = await suToken(s);
    const meta = await s.api("GET", "/api/collections/edms_meta/records?filter=" + encodeURIComponent("key='settings'"), undefined, su);
    const rec = meta.body.items[0];
    const set = (mb) => s.api("PATCH", "/api/collections/edms_meta/records/" + rec.id, { data: Object.assign({}, rec.data, { maxUploadMb: mb }) }, su);
    assert.equal((await set(1)).status, 200);
    try {
      const v0 = await version();
      const r = await send(tok.vendor1, "submit", { items: [item(ids["V1-003"], "A", ["f1"])] }, { f1: { filename: "big.pdf", bytes: pdf(2 * 1024 * 1024) } });
      await refused(r, 400, /over 1 MB/, v0, "V1/V1-003");
    } finally {
      assert.equal((await set(200)).status, 200);
    }
  });

  serverTest("a 40 MB PDF passes the body limit and is stored byte for byte", async () => {
    const big = pdf(40 * 1024 * 1024, "big");
    const res = await ok(await send(tok.vendor1, "submit", { items: [item(ids["V1-004"], "A", ["f1"])] }, { f1: { filename: "big.pdf", bytes: big } }), "40 MB");
    assert.equal(res.revisions[0].files[0].size, big.length);
    assert.ok(fs.readFileSync(path.join(dccFiles, "V1/V1-004/A/big.pdf")).equals(big));
  });

  serverTest("RF4: hostile names are sanitised inside the document folder; a name already taken gets ' (2)'", async () => {
    fs.mkdirSync(path.join(dccFiles, "V1/V1-003/A"), { recursive: true });
    fs.writeFileSync(path.join(dccFiles, "V1/V1-003/A/taken.pdf"), "already there");
    const names = ["../up.pdf", "CON.pdf", "lpt1.final.pdf", ".htaccess.pdf", "a b#c%d.pdf", "same.pdf", "same.pdf", "taken.pdf", "x" + BS + "y.pdf"];
    const files = {};
    names.forEach((n, i) => { files["f" + (i + 1)] = { filename: n, bytes: pdf(100 + i) }; });
    const r = await send(tok.vendor1, "submit", { items: [item(ids["V1-003"], "A", Object.keys(files))] }, files);
    const got = (await ok(r, "names")).revisions[0].files.map((f) => f.path);
    // The multipart parser keeps only the base name of '../up.pdf' (and of 'x\y.pdf' on Windows).
    assert.deepStrictEqual(got, [
      "V1/V1-003/A/up.pdf", "V1/V1-003/A/_CON.pdf", "V1/V1-003/A/_lpt1.final.pdf", "V1/V1-003/A/_.htaccess.pdf",
      "V1/V1-003/A/a b_c_d.pdf", "V1/V1-003/A/same.pdf", "V1/V1-003/A/same (2).pdf", "V1/V1-003/A/taken (2).pdf", "V1/V1-003/A/y.pdf"
    ]);
    assert.equal(fs.readFileSync(path.join(dccFiles, "V1/V1-003/A/taken.pdf"), "utf8"), "already there");
    assert.deepStrictEqual(list(path.join(dccFiles, "V1/V1-003/A")),
      ["_.htaccess.pdf", "_CON.pdf", "_lpt1.final.pdf", "a b_c_d.pdf", "same (2).pdf", "same.pdf", "taken (2).pdf", "taken.pdf", "up.pdf", "y.pdf"]);
    assert.deepStrictEqual(list(s.root).sort(), ["dcc-files", "pb_data", "snapshots"], "nothing written outside dcc-files (snapshots/ is the daily job's)");
  });

  serverTest("RF1: an upload op takes no made-up paths, and every {upload} must name a part", async () => {
    const v0 = await version();
    const forged = { items: [{ docId: ids["V1-005"], rev: "A", purpose: "IFR", files: [{ path: "V2/V2-001/A/secret.pdf", name: "secret.pdf", size: 1 }] }] };
    await refused(await op(tok.vendor1, "submit", forged), 400, /upload/, v0, "V1/V1-005");
    await refused(await send(tok.vendor1, "submit", forged, { f1: { filename: "x.pdf", bytes: pdf(100) } }), 400, /upload/, v0, "V1/V1-005");
    const cover = { file: { path: "V2/V2-001/A/secret.pdf", name: "s.pdf" }, items: [item(ids["V1-005"], "A", ["f1"])] };
    await refused(await send(tok.vendor1, "submit", cover, { f1: { filename: "x.pdf", bytes: pdf(100) } }), 400, /upload/, v0, "V1/V1-005");
    await refused(await send(tok.vendor1, "submit", { items: [item(ids["V1-005"], "A", ["f2"])] }, { f1: { filename: "x.pdf", bytes: pdf(100) } }), 400, /f2/, v0, "V1/V1-005");
    await refused(await send(tok.vendor1, "submit", { items: [item(ids["V1-005"], "A", ["f1", "f1"])] }, { f1: { filename: "x.pdf", bytes: pdf(100) } }), 400, /f1/, v0, "V1/V1-005");
  });

  serverTest("comment sheets and reply sheets: CRS and RPL prefixes in the revision folder", async () => {
    // Both reviewers are enabled: the document goes back to the vendor once both have answered.
    await ok(await op(tok.dcc1, "forwardToReviewers", { reviewers: ["A", "B"], items: [{ docId: ids["V1-001"], revId: ids.revV1A }] }), "forward");
    await ok(await send(tok.agent, "returnComments", { items: [{ docId: ids["V1-001"], revId: ids.revV1A, result: "AP", file: { upload: "f1" } }] },
      { f1: { filename: "agent.pdf", bytes: pdf(300, "ag") } }), "agent return");
    const crsBytes = pdf(700, "crs");
    const back = await ok(await send(tok.client, "returnComments", { items: [{ docId: ids["V1-001"], revId: ids.revV1A, result: "CM", file: { upload: "f1" }, note: "see sheet" }] },
      { f1: { filename: "comments.pdf", bytes: crsBytes } }), "return");
    const crs = back.commentSheets[0];
    assert.equal(crs.file, "V1/V1-001/A/" + crs.number + " comments.pdf");
    assert.match(crs.number, /^CRS-[0-9]{4}$/);
    assert.ok(fs.readFileSync(path.join(dccFiles, crs.file)).equals(crsBytes));
    ids.crs = crs;

    // RF1: the vendor opens the sheet only once the DCC has forwarded it.
    const t1 = await fileToken(tok.vendor1);
    assert.equal((await open(crs.file, t1)).status, 403);
    await ok(await op(tok.dcc1, "forwardComments", { crsIds: [crs.id] }), "forwardComments");
    const opened = await open(crs.file, t1);
    assert.equal(opened.status, 200);
    assert.ok(opened.buf.equals(crsBytes));

    const rpl = await ok(await send(tok.vendor1, "submit", { items: [Object.assign(item(ids["V1-001"], "B", ["f1"]), { reply: { answersCrsIds: [crs.id], file: { upload: "f2" } } })] },
      { f1: { filename: "Datasheet.pdf", bytes: pdf(800, "b") }, f2: { filename: "reply.pdf", bytes: pdf(900, "rpl") } }), "reply");
    const sheet = rpl.replySheets[0];
    assert.equal(sheet.file, "V1/V1-001/B/" + sheet.number + " reply.pdf");
    assert.deepStrictEqual(rpl.revisions[0].files.map((f) => f.path), ["V1/V1-001/B/Datasheet.pdf"]);
    assert.ok(fs.existsSync(path.join(dccFiles, sheet.file)));
  });

  serverTest("file route: own file 200, another vendor's 403, bad paths 400, bad tokens 401, readers of all 200", async () => {
    const v2bytes = pdf(400, "v2");
    const v2 = await ok(await send(tok.vendor2, "submit", { items: [item(ids["V2-001"], "A", ["f1"])] }, { f1: { filename: "secret.pdf", bytes: v2bytes } }), "vendor2");
    const v2path = v2.revisions[0].files[0].path;
    assert.equal(v2path, "V2/V2-001/A/secret.pdf");

    assert.equal((await s.api("POST", "/api/edms/file-token", {}, undefined)).status, 401);
    const t1 = await fileToken(tok.vendor1);
    const mine = await open(ids.v1File, t1);
    assert.equal(mine.status, 200);
    assert.ok(mine.buf.equals(fs.readFileSync(path.join(dccFiles, ids.v1File))));
    assert.match(mine.headers.get("content-type") || "", /pdf/);
    assert.equal((await open(v2path, t1)).status, 403);
    assert.equal((await open("V2/V2-001/A/nothing.pdf", t1)).status, 403);

    for (const p of ["../pb_data/data.db", "/etc/passwd", "C:/Windows/win.ini", "V1/../V2/V2-001/A/secret.pdf", "V1" + BS + "V1-001" + BS + "A" + BS + "Datasheet.pdf", "", "V1//x.pdf", "./V1/x.pdf"]) {
      assert.equal((await open(p, t1)).status, 400, "path " + JSON.stringify(p));
    }
    // Readers of everything open any linked file; unlinked files (temp, strays) are not served.
    const tv = await fileToken(tok.viewer);
    for (const p of [v2path, ids.v1File, ids.crs.file]) assert.equal((await open(p, tv)).status, 200, p);
    const tAgent = await fileToken(tok.agent);
    assert.equal((await open(v2path, tAgent)).status, 200);
    const td = await fileToken(tok.dcc1);
    assert.equal((await open("V1/V1-003/A/taken.pdf", td)).status, 404, "unlinked file");
    assert.equal((await open("V1/V1-003/A", td)).status, 404, "a folder");

    // Tokens: none, forged, an auth token instead of a file token.
    assert.equal((await open(ids.v1File, "")).status, 401);
    assert.equal((await open(ids.v1File, t1.slice(0, -4) + "abcd")).status, 401);
    assert.equal((await open(ids.v1File, tok.vendor1)).status, 401);
  });

  serverTest("file route: an expired file token is refused", async () => {
    const su = await suToken(s);
    const coll = await s.api("GET", "/api/collections/users", undefined, su);
    assert.equal(coll.status, 200);
    const old = coll.body.fileToken.duration;
    const patch = await s.api("PATCH", "/api/collections/users", { fileToken: { duration: 10 } }, su);
    assert.equal(patch.status, 200, JSON.stringify(patch.body));
    try {
      const t = await fileToken(tok.vendor1);
      assert.equal((await open(ids.v1File, t)).status, 200);
      await new Promise((r) => setTimeout(r, 11500));
      const late = await open(ids.v1File, t);
      assert.equal(late.status, 401);
      assert.match(late.body.message, /log in/i);
    } finally {
      await s.api("PATCH", "/api/collections/users", { fileToken: { duration: old } }, su);
    }
  });
});
