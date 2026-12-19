// Compose size estimate for OceanMail accounts (DT-07).
//
// Source: 0.1-prototype@5761fdf:docs/USER-INTERFACE-DESIGN.md:124 — "The
// composer shows a live predicted encoded-size estimate ... It is labeled as
// an estimate and is not final server-authoritative accounting or a stable
// BEMPIC/M4P codec result."
//
// What this counts: the bytes the message would take as an RFC 5322 / MIME
// message, not the number of characters typed. Text is measured as UTF-8
// (so "é" is 2 bytes and "⛵" is 3), non-ASCII header values as RFC 2047
// encoded-words, and attachments as base64 with 76-character lines. Line
// breaks count as CRLF. A fixed allowance covers the headers Thunderbird
// adds itself (Date, Message-ID, MIME-Version, Content-Type, ...).
//
// What this does not do: it is not the Station's accounting and not a
// codec prediction, so every figure it returns is labelled an estimate. The
// time is computed from a nominal link rate, labelled "nominal", because the
// Station does not report an observed rate yet (DT-06 replaces this rate
// when it does). Grid cost, daily send budget and earned credit are left
// out on purpose: they wait on an open owner question (Q7), and showing a
// number for them now would invent a budget model.
//
// Pure functions, no DOM or browser dependency, so they are unit tested
// directly (compose-size.test.js).

import { formatDuration } from "./freshness.js";

/**
 * Nominal constrained-link rate used for the time estimate until the
 * Station reports an observed rate. Matches the rate in the Dashboard
 * preview fixture. Always presented as "nominal", never as a measurement.
 */
export const NOMINAL_RATE_BYTES_PER_SECOND = 120;

/** Allowance for headers the mail client adds that the composer cannot see. */
export const FIXED_HEADER_BYTES = 320;

/**
 * Allowance for the multipart/alternative wrapper an HTML message adds: the
 * boundary lines and the Content-Type / Content-Transfer-Encoding headers of
 * the plain-text and HTML parts (#263).
 */
export const HTML_ALTERNATIVE_OVERHEAD_BYTES = 200;

/** Allowance per attachment for its MIME part headers (boundary, type, disposition). */
export const ATTACHMENT_PART_OVERHEAD_BYTES = 160;

const encoder = new TextEncoder();

/**
 * UTF-8 encoded length of a string, in bytes. Not the character count:
 * "é" is 1 character and 2 bytes.
 * @param {string|null|undefined} text
 * @returns {number}
 */
export function utf8ByteLength(text) {
  if (!text) {
    return 0;
  }
  return encoder.encode(String(text)).length;
}

/**
 * Body bytes as sent: UTF-8 with every line break as CRLF.
 * @param {string|null|undefined} body
 * @returns {number}
 */
export function encodedBodyBytes(body) {
  if (!body) {
    return 0;
  }
  return utf8ByteLength(String(body).replace(/\r\n|\r|\n/g, "\r\n"));
}

function isAscii(text) {
  return /^[\x00-\x7f]*$/.test(text);
}

function base64Length(byteCount) {
  return Math.ceil(byteCount / 3) * 4;
}

/**
 * Bytes of one header field value once encoded: ASCII as is, anything else
 * as a UTF-8 base64 encoded-word (`=?UTF-8?B?...?=`).
 * @param {string|null|undefined} value
 * @returns {number}
 */
export function encodedHeaderValueBytes(value) {
  if (!value) {
    return 0;
  }
  const text = String(value);
  if (isAscii(text)) {
    return text.length;
  }
  return "=?UTF-8?B?".length + base64Length(utf8ByteLength(text)) + "?=".length;
}

/**
 * Base64 transfer size of an attachment of `size` raw bytes, with CRLF
 * after every 76 characters.
 * @param {number} size
 * @returns {number}
 */
export function base64EncodedBytes(size) {
  if (!size || size < 0) {
    return 0;
  }
  const chars = base64Length(size);
  return chars + Math.ceil(chars / 76) * 2;
}

function recipientText(recipients) {
  if (!recipients) {
    return "";
  }
  const list = Array.isArray(recipients) ? recipients : [recipients];
  return list
    .map((recipient) => (typeof recipient === "string" ? recipient : recipient?.id ?? ""))
    .filter(Boolean)
    .join(", ");
}

function headerLineBytes(name, value) {
  const encoded = encodedHeaderValueBytes(value);
  if (encoded === 0) {
    return 0;
  }
  // "Name: value\r\n"
  return name.length + 2 + encoded + 2;
}

/**
 * @typedef {object} ComposeSizeInput
 * @property {string} [from]
 * @property {string|string[]|object[]} [to]
 * @property {string|string[]|object[]} [cc]
 * @property {string} [subject]
 * @property {string} [body] - plain-text body (or the plain-text part of an HTML message)
 * @property {string} [htmlBody] - HTML source of an HTML message; empty for a plain-text message
 * @property {string} [deliveryFormat] - Thunderbird's delivery format for an HTML
 *   message (#278): "plaintext" sends only the plain-text part, "html" only the
 *   HTML part, and "both", "auto" or none counts both (multipart/alternative),
 *   since "auto" decides at send time and counting both errs high
 * @property {{name?: string, size: number}[]} [attachments]
 */

/**
 * @typedef {object} ComposeSizeEstimate
 * @property {number} bodyBytes - UTF-8 bytes of the plain-text part; 0 when only HTML is sent
 * @property {number} bodyCharacters - characters typed in the body, for comparison only
 * @property {number} htmlBytes - UTF-8 bytes of the HTML part plus its multipart allowance; 0 for plain text
 * @property {number} headerBytes
 * @property {number} attachmentBytes - base64-encoded attachment parts
 * @property {number} totalBytes - the estimated encoded message size
 * @property {number} rateBytesPerSecond
 * @property {"nominal"} rateSource - "observed" arrives with DT-06
 * @property {number} estimatedSeconds
 */

/**
 * Estimated encoded size of the message being composed, and an approximate
 * transfer time at the nominal rate. Bcc is left out: it is not part of the
 * transmitted headers.
 *
 * @param {ComposeSizeInput} input
 * @param {{rateBytesPerSecond?: number}} [options]
 * @returns {ComposeSizeEstimate}
 */
export function estimateComposeSize(input, { rateBytesPerSecond = NOMINAL_RATE_BYTES_PER_SECOND } = {}) {
  const body = input.body || "";
  const html = input.htmlBody || "";
  const format = input.deliveryFormat;
  const sendsHtml = Boolean(html) && format !== "plaintext";
  const sendsPlain = !html || format !== "html";
  const bodyBytes = sendsPlain ? encodedBodyBytes(body) : 0;
  const htmlBytes = sendsHtml
    ? encodedBodyBytes(html) + (sendsPlain ? HTML_ALTERNATIVE_OVERHEAD_BYTES : 0)
    : 0;
  const headerBytes =
    FIXED_HEADER_BYTES +
    headerLineBytes("From", input.from) +
    headerLineBytes("To", recipientText(input.to)) +
    headerLineBytes("Cc", recipientText(input.cc)) +
    headerLineBytes("Subject", input.subject) +
    2; // blank line between headers and body
  let attachmentBytes = 0;
  for (const attachment of input.attachments || []) {
    attachmentBytes +=
      ATTACHMENT_PART_OVERHEAD_BYTES +
      encodedHeaderValueBytes(attachment.name) +
      base64EncodedBytes(attachment.size);
  }
  const totalBytes = headerBytes + bodyBytes + htmlBytes + attachmentBytes;
  return {
    bodyBytes,
    bodyCharacters: [...body].length,
    htmlBytes,
    headerBytes,
    attachmentBytes,
    totalBytes,
    rateBytesPerSecond,
    rateSource: "nominal",
    estimatedSeconds: totalBytes / rateBytesPerSecond
  };
}

/**
 * Short badge text for the compose toolbar button, e.g. "≈850B", "≈1.2K",
 * "≈38K", "≈1.4M". Always starts with "≈".
 * @param {number} bytes
 * @returns {string}
 */
export function formatEstimateBadge(bytes) {
  if (bytes < 1000) {
    return `≈${bytes}B`;
  }
  if (bytes < 10_000) {
    return `≈${(bytes / 1000).toFixed(1)}K`;
  }
  if (bytes < 1_000_000) {
    return `≈${Math.round(bytes / 1000)}K`;
  }
  return `≈${(bytes / 1_000_000).toFixed(1)}M`;
}

/**
 * The full wording shown before queueing. Always says "estimate", always
 * marks the size and time with "≈", and names the rate as nominal.
 * @param {ComposeSizeEstimate} estimate
 * @returns {string}
 */
export function formatComposeEstimate(estimate) {
  const bytes = estimate.totalBytes.toLocaleString("en-US");
  const time = formatDuration(estimate.estimatedSeconds).replace(/^~/, "");
  return (
    `Size estimate: ≈ ${bytes} bytes encoded (UTF-8), before compression, ` +
    `≈ ${time} at a nominal ${estimate.rateBytesPerSecond} B/s. ` +
    "The Station compresses before sending, so the item on air is usually smaller. " +
    "Estimate only, not Station accounting."
  );
}
