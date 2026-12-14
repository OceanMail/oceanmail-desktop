// Wording of the one-To notice (#101, owner decision D1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { oneToNoticeText } from "./one-to.js";

test("one-To notice: moved recipients are listed and the user is told the message was not sent", () => {
  const text = oneToNoticeText(new URLSearchParams("moved=b%40s.test&moved=C+%3Cc%40s.test%3E"));
  assert.deepEqual(text.moved, ["b@s.test", "C <c@s.test>"]);
  assert.match(text.summary, /To one recipient\. Cc and Bcc have no limit\./);
  assert.match(text.summary, /moved these 2 recipients to Cc:$/);
  assert.match(text.next, /not sent\. Check the recipients, then send again\./);
});

test("one-To notice: one recipient reads in the singular", () => {
  const text = oneToNoticeText(new URLSearchParams("moved=b%40s.test"));
  assert.match(text.summary, /moved this recipient to Cc:$/);
});

test("one-To notice: when nothing could be moved it says so and asks the user to move them", () => {
  const text = oneToNoticeText(new URLSearchParams("result=not-moved&moved=b%40s.test"));
  assert.match(text.summary, /could not move this recipient out of To:$/);
  assert.match(text.next, /not sent\. Move them to Cc or Bcc yourself, then send again\./);
});

test("one-To notice: the page sets recipients only as text", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("./one-to.js", import.meta.url), "utf8");
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(source));
});
