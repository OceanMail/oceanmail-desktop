import { test } from "node:test";
import assert from "node:assert/strict";
import { escapeHtml } from "./html.js";

test("escapeHtml replaces each of & < > \" ' with its entity", () => {
  assert.equal(escapeHtml("&"), "&amp;");
  assert.equal(escapeHtml("<"), "&lt;");
  assert.equal(escapeHtml(">"), "&gt;");
  assert.equal(escapeHtml('"'), "&quot;");
  assert.equal(escapeHtml("'"), "&#39;");
  assert.equal(
    escapeHtml(`<img src=x onerror="a('b')"> & co`),
    "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt; &amp; co"
  );
});

test("escapeHtml leaves plain text unchanged", () => {
  assert.equal(escapeHtml("Station BOAT-1 · version 0.3.6"), "Station BOAT-1 · version 0.3.6");
  assert.equal(escapeHtml(""), "");
});

test("escapeHtml turns non-string input into text", () => {
  assert.equal(escapeHtml(42), "42");
  assert.equal(escapeHtml(0), "0");
  assert.equal(escapeHtml(null), "null");
  assert.equal(escapeHtml(undefined), "undefined");
});

test("escapeHtml escapes an already-escaped string again", () => {
  assert.equal(escapeHtml("&amp;"), "&amp;amp;");
  assert.equal(escapeHtml("&lt;b&gt;"), "&amp;lt;b&amp;gt;");
});
