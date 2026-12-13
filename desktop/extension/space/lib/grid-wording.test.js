import { test } from "node:test";
import assert from "node:assert/strict";
import { formatZulu, gridValue, gridText, GRID_NOT_REPORTED } from "./grid-wording.js";

// 2026-12-13T06:12:45Z
const T = Date.UTC(2026, 11, 13, 6, 12, 45) / 1000;

test("formatZulu gives UTC hours and minutes with a Z", () => {
  assert.equal(formatZulu(T), "06:12Z");
  assert.equal(formatZulu(0), "00:00Z");
  assert.equal(formatZulu(Date.UTC(2026, 0, 1, 23, 59, 59) / 1000), "23:59Z");
});

test("formatZulu refuses values that are not whole non-negative seconds", () => {
  for (const bad of [-1, 1.5, NaN, Infinity, "1000", null, undefined]) {
    assert.equal(formatZulu(bad), null, String(bad));
  }
});

test("Grid reads not reported without a custody record time", () => {
  assert.equal(GRID_NOT_REPORTED, "not reported");
  for (const none of [null, undefined, -5, "06:12", 1.5]) {
    assert.equal(gridValue(none), "not reported");
    assert.equal(gridText(none), "Grid: not reported");
  }
});

test("Grid with a custody record time reads last custody record HH:MMZ", () => {
  assert.equal(gridValue(T), "last custody record 06:12Z");
  assert.equal(gridText(T), "Grid: last custody record 06:12Z");
});

test("Grid wording never claims contact, reachability or health", () => {
  for (const text of [gridText(null), gridText(T)]) {
    assert.doesNotMatch(text, /contact|reachable|connected|healthy|online/i);
  }
});
