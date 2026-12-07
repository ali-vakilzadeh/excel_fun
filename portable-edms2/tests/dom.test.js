// ui/dom.js: the pointer gate that holds re-renders while a mouse button is down.
const { test } = require("node:test");
const assert = require("node:assert");
const { load } = require("./helpers/load");

test("dom.pointerGate: runs at once when no pointer is down, else after pointerup (after the click)", () => {
  const E = load(["core/ns.js", "ui/dom.js"]);
  const target = new EventTarget();
  const timers = [];
  const later = E.ui.pointerGate(target, (fn) => timers.push(fn));
  const ran = [];
  later(() => ran.push("now"));
  assert.deepStrictEqual(ran, ["now"]);
  target.dispatchEvent(new Event("pointerdown"));
  later(() => ran.push("a"));
  later(() => ran.push("b"));
  assert.deepStrictEqual(ran, ["now"], "held while the button is down");
  target.dispatchEvent(new Event("pointerup"));
  assert.deepStrictEqual(ran, ["now"], "not inside pointerup: the click comes after it");
  timers.splice(0).forEach((fn) => fn());
  assert.deepStrictEqual(ran, ["now", "a", "b"]);
  target.dispatchEvent(new Event("pointerdown"));
  later(() => ran.push("c"));
  target.dispatchEvent(new Event("pointercancel"));
  timers.splice(0).forEach((fn) => fn());
  assert.deepStrictEqual(ran, ["now", "a", "b", "c"], "a cancelled press releases too");
});

test("dom.afterPointer: without a page (Node) it runs at once", () => {
  const E = load(["core/ns.js", "ui/dom.js"]);
  let n = 0;
  E.ui.afterPointer(() => n++);
  assert.equal(n, 1);
});

test("dom.pointerGate: a press whose pointerup never comes still releases held work (safety timer)", () => {
  const E = load(["core/ns.js", "ui/dom.js"]);
  const target = new EventTarget();
  const timers = [];
  const later = E.ui.pointerGate(target, (fn, ms) => timers.push({ fn, ms }));
  const ran = [];
  target.dispatchEvent(new Event("pointerdown"));
  later(() => ran.push("held"));
  assert.deepStrictEqual(ran, []);
  const safety = timers.find((t) => t.ms >= 1000);
  assert.ok(safety, "a safety timer is set when work is held");
  safety.fn();
  timers.filter((t) => t.ms === 0).forEach((t) => t.fn());
  assert.deepStrictEqual(ran, ["held"], "released after the safety timer");
  // A later press is not cut short by an old press's safety timer.
  target.dispatchEvent(new Event("pointerdown"));
  later(() => ran.push("second"));
  safety.fn();
  timers.filter((t) => t.ms === 0).forEach((t) => t.fn());
  assert.deepStrictEqual(ran, ["held"], "the old timer does not release the new press");
});

test("dom.fileTarget: server paths, web links, and paths a web page cannot open", () => {
  const E = load(["core/ns.js", "ui/dom.js"]);
  const T = (p) => JSON.parse(JSON.stringify(E.ui.fileTarget(p)));
  const BS = String.fromCharCode(92);
  assert.deepStrictEqual(T("dcc-files/VEN/D-1/A/a b.pdf"), { kind: "server", path: "dcc-files/VEN/D-1/A/a b.pdf" });
  assert.deepStrictEqual(T("files" + BS + "x.pdf"), { kind: "server", path: "files" + BS + "x.pdf" });
  assert.deepStrictEqual(T("https://example.com/a.pdf"), { kind: "web", href: "https://example.com/a.pdf" });
  for (const bad of ["C:" + BS + "x.pdf", "C:/x.pdf", BS + BS + "srv" + BS + "share" + BS + "x.pdf", "//srv/x.pdf", "/etc/x",
    "file:///C:/a.pdf", "javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "", "  ", null, undefined]) {
    assert.equal(E.ui.fileTarget(bad), null, String(bad));
  }
});

test("dom.baseFor: the record's values of the patched keys, missing ones as null", () => {
  const E = load(["core/ns.js", "ui/dom.js"]);
  const base = E.ui.baseFor({ id: "d1", title: "T", custom: { cf_1: "x" } }, { title: "U", custom: { cf_1: "y" }, manHours: 3 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(base)), { title: "T", custom: { cf_1: "x" }, manHours: null });
});
