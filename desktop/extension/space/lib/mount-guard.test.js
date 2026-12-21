import { test } from "node:test";
import assert from "node:assert/strict";
import { claimContainer, whileLive } from "./mount-guard.js";

test("a mount is live until a newer mount claims the same container", () => {
  const container = {};
  const first = claimContainer(container);
  assert.equal(first(), true);
  const second = claimContainer(container);
  assert.equal(first(), false);
  assert.equal(second(), true);
});

test("claims on different containers do not affect each other", () => {
  const a = claimContainer({});
  claimContainer({});
  assert.equal(a(), true);
});

test("whileLive runs the handler only while the mount is live, and passes its arguments", () => {
  const container = {};
  const seen = [];
  const handler = whileLive(claimContainer(container), (x) => { seen.push(x); return x * 2; });
  assert.equal(handler(2), 4);
  claimContainer(container);
  assert.equal(handler(3), undefined);
  assert.deepEqual(seen, [2]);
});
