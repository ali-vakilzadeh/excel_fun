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
