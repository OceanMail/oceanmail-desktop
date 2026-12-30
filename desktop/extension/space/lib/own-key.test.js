import { test } from "node:test";
import assert from "node:assert/strict";
import { own } from "./own-key.js";

test("#393 own() reads a table's own keys only", () => {
  const table = Object.freeze({ a: 1, constructor: 2 });
  assert.equal(own(table, "a", 0), 1);
  assert.equal(own(table, "constructor", 0), 2, "an own key named like a member counts");
  for (const key of ["toString", "__proto__", "hasOwnProperty", "missing", 1, null, undefined, {}]) {
    assert.equal(own(table, key, "fallback"), "fallback", String(key));
  }
});
