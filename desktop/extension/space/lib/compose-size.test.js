import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ATTACHMENT_PART_OVERHEAD_BYTES,
  FIXED_HEADER_BYTES,
  HTML_ALTERNATIVE_OVERHEAD_BYTES,
  NOMINAL_RATE_BYTES_PER_SECOND,
  base64EncodedBytes,
  encodedBodyBytes,
  encodedHeaderValueBytes,
  estimateComposeSize,
  formatComposeEstimate,
  formatEstimateBadge,
  utf8ByteLength
} from "./compose-size.js";

test("multi-byte text: the estimate counts UTF-8 bytes, not characters", () => {
  // 2-byte (é, ø), 3-byte (⛵, 日本), 4-byte (🌊) characters.
  const body = "é ø ⛵ 日本 🌊";
  const characters = [...body].length;
  assert.equal(characters, 10);
  assert.equal(utf8ByteLength(body), 2 + 1 + 2 + 1 + 3 + 1 + 3 + 3 + 1 + 4);
  assert.notEqual(utf8ByteLength(body), characters);

  const estimate = estimateComposeSize({ body });
  assert.equal(estimate.bodyCharacters, 10);
  assert.equal(estimate.bodyBytes, 21);
  assert.notEqual(estimate.bodyBytes, estimate.bodyCharacters);
});

test("ASCII text: bytes equal characters", () => {
  assert.equal(utf8ByteLength("Position 12N 45W"), 16);
  const estimate = estimateComposeSize({ body: "Position 12N 45W" });
  assert.equal(estimate.bodyBytes, estimate.bodyCharacters);
});

test("the total grows by the encoded bytes of what is typed, not the characters", () => {
  const before = estimateComposeSize({ body: "Hello" });
  const after = estimateComposeSize({ body: "Hello ⛵⛵" });
  // " " is 1 byte, each ⛵ is 3: 7 bytes for 3 characters.
  assert.equal(after.totalBytes - before.totalBytes, 7);
});

test("line breaks count as CRLF", () => {
  assert.equal(encodedBodyBytes("a\nb"), 4);
  assert.equal(encodedBodyBytes("a\r\nb"), 4);
  assert.equal(encodedBodyBytes("a\rb"), 4);
});

test("headers: ASCII values as is, others as UTF-8 encoded-words", () => {
  assert.equal(encodedHeaderValueBytes("Noon report"), 11);
  // "Bientôt" is 8 UTF-8 bytes -> 12 base64 chars + "=?UTF-8?B?" + "?=".
  assert.equal(encodedHeaderValueBytes("Bientôt"), 10 + 12 + 2);
  assert.equal(encodedHeaderValueBytes(""), 0);
});

test("attachments are counted base64-encoded with line breaks", () => {
  assert.equal(base64EncodedBytes(0), 0);
  assert.equal(base64EncodedBytes(3), 4 + 2);
  // 57 raw bytes -> 76 base64 chars -> one line.
  assert.equal(base64EncodedBytes(57), 78);
  assert.equal(base64EncodedBytes(58), 80 + 4);

  const without = estimateComposeSize({ body: "x" });
  const withOne = estimateComposeSize({ body: "x", attachments: [{ name: "log.txt", size: 57 }] });
  assert.equal(withOne.attachmentBytes, ATTACHMENT_PART_OVERHEAD_BYTES + 7 + 78);
  assert.equal(withOne.totalBytes - without.totalBytes, withOne.attachmentBytes);
});

test("recipients and subject add to the header bytes; Bcc is not counted", () => {
  const empty = estimateComposeSize({});
  assert.equal(empty.headerBytes, FIXED_HEADER_BYTES + 2);
  const withTo = estimateComposeSize({ to: ["a@station.test"], subject: "Hi" });
  // "To: a@station.test\r\n" = 20, "Subject: Hi\r\n" = 13
  assert.equal(withTo.headerBytes - empty.headerBytes, 20 + 13);
  const withBcc = estimateComposeSize({ to: ["a@station.test"], subject: "Hi", bcc: ["b@station.test"] });
  assert.equal(withBcc.headerBytes, withTo.headerBytes);
});

test("time uses the nominal rate and says so", () => {
  const estimate = estimateComposeSize({ body: "x".repeat(1000) });
  assert.equal(estimate.rateSource, "nominal");
  assert.equal(estimate.rateBytesPerSecond, NOMINAL_RATE_BYTES_PER_SECOND);
  assert.equal(estimate.estimatedSeconds, estimate.totalBytes / NOMINAL_RATE_BYTES_PER_SECOND);
});

test("wording: labelled estimate, approximate, nominal, never final", () => {
  const text = formatComposeEstimate(estimateComposeSize({ body: "Hello" }));
  assert.match(text, /estimate/i);
  assert.match(text, /≈ [\d,]+ bytes/);
  assert.match(text, /before compression/);
  assert.match(text, /≈ .*at a nominal \d+ B\/s/);
  assert.doesNotMatch(text, /~/);
  assert.doesNotMatch(text, /\b(charged|cost|budget|credit|sent|delivered)\b/i);
});

test("badge text is short and always approximate", () => {
  assert.equal(formatEstimateBadge(850), "≈850B");
  assert.equal(formatEstimateBadge(1234), "≈1.2K");
  assert.equal(formatEstimateBadge(38_400), "≈38K");
  assert.equal(formatEstimateBadge(1_400_000), "≈1.4M");
});

test("#263: an HTML message counts its HTML part; growing markup grows the estimate", () => {
  const body = "Hello";
  const plain = estimateComposeSize({ body });
  assert.equal(plain.htmlBytes, 0);
  const html = "<p>Hello</p>";
  const small = estimateComposeSize({ body, htmlBody: html });
  assert.equal(small.htmlBytes, encodedBodyBytes(html) + HTML_ALTERNATIVE_OVERHEAD_BYTES);
  assert.equal(small.totalBytes, plain.totalBytes + small.htmlBytes);
  // Same plain text, more markup: the estimate grows by the markup's bytes.
  const styled = '<p style="color:#123456"><b>Hello</b></p>';
  const big = estimateComposeSize({ body, htmlBody: styled });
  assert.equal(big.totalBytes - small.totalBytes, utf8ByteLength(styled) - utf8ByteLength(html));
  assert.equal(big.bodyBytes, small.bodyBytes);
  // HTML text is UTF-8 with CRLF line breaks, like the plain part.
  assert.equal(estimateComposeSize({ body, htmlBody: "<p>⛵</p>\n" }).htmlBytes, 3 + 3 + 4 + 2 + HTML_ALTERNATIVE_OVERHEAD_BYTES);
});

test("#278: the delivery format decides which parts of an HTML message count", () => {
  const body = "Hello there";
  const html = "<p>Hello <b>there</b></p>";
  const plainOnly = estimateComposeSize({ body });
  const both = estimateComposeSize({ body, htmlBody: html });
  for (const format of ["both", "auto", undefined]) {
    assert.deepEqual(estimateComposeSize({ body, htmlBody: html, deliveryFormat: format }), both, `format ${format}`);
  }
  const asPlain = estimateComposeSize({ body, htmlBody: html, deliveryFormat: "plaintext" });
  assert.equal(asPlain.htmlBytes, 0);
  assert.equal(asPlain.totalBytes, plainOnly.totalBytes);
  const asHtml = estimateComposeSize({ body, htmlBody: html, deliveryFormat: "html" });
  assert.equal(asHtml.bodyBytes, 0);
  assert.equal(asHtml.htmlBytes, encodedBodyBytes(html), "no multipart/alternative allowance for one part");
  assert.equal(asHtml.totalBytes, plainOnly.headerBytes + encodedBodyBytes(html));
  // A plain-text message ignores the format.
  assert.deepEqual(estimateComposeSize({ body, deliveryFormat: "html" }), plainOnly);
});

