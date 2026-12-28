import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { liveSessionNodes } from "./live-session-view.js";
import { buildLiveSession } from "../models/live-session-model.js";
import { parseLinkSummary } from "../../station/status-parse.js";
import { linkFixture } from "../fixtures/station-status-fixtures.js";
import { rawLiveSession } from "../fixtures/live-session-fixtures.js";
import { descendants, elementRefusingMarkup, installDocument, textParts } from "./test-support/fake-dom.js";

const originalDocument = globalThis.document;
before(() => {
  installDocument(elementRefusingMarkup("the live session must not write innerHTML"));
});
after(() => {
  globalThis.document = originalDocument;
});

const text = (nodes) => nodes.flatMap(textParts).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
const all = (nodes) => nodes.flatMap((node) => [node, ...descendants(node)]);
const bars = (nodes) => all(nodes).filter((n) => (n.className ?? "").split(" ").includes("progress-track"));

function render(changes) {
  const session = parseLinkSummary({ ...linkFixture(), session: rawLiveSession(changes) }).session;
  return liveSessionNodes(buildLiveSession({ stationState: "ok", session }));
}

test("a running session shows both directions with their own figures", () => {
  const nodes = render();
  const shown = text(nodes);
  assert.match(shown, /^This Station called another Station\. Moving items\. ⇣ RECEIVING 2 items 25% /);
  assert.match(shown, /10 KB of 40 KB arrived Average 100 B\/s About 5 min left at that rate/);
  assert.match(shown, /↑ OUTGOING 1 item 25% 4\.0 KB of 16 KB reported by the other Station Average 20 B\/s About 10 min left/);
  assert.match(shown, /16 KB handed to the modem, which is not yet sent Modem still holds 13 KB/);
  assert.match(shown, /As of 07:02:05Z\. Only a custody record shows that an item arrived\.$/);
  assert.deepEqual(bars(nodes).map((b) => b.attributes["aria-valuenow"]), ["25", "25"]);
  assert.deepEqual(bars(nodes).map((b) => b.attributes["aria-label"]), ["Arrived", "Reported by the other Station"]);
});

test("outgoing items show no progress until the other Station reports", () => {
  const nodes = render({ receiving: null, sending: { ...rawLiveSession().sending, peer_reported_bytes: null } });
  const shown = text(nodes);
  assert.match(shown, /OUTGOING 1 item — 16 KB to send The other Station has not reported any of it yet/);
  assert.doesNotMatch(shown, /%|left at that rate/);
  const [bar] = bars(nodes);
  assert.equal(bar.className, "progress-track is-empty");
  assert.equal(bar.attributes.role, undefined);
});

test("100% only when every byte is there, and RECEIVING only while bytes move", () => {
  const receiving = (received_bytes) => text(render({ sending: null, receiving: { ...rawLiveSession().receiving, received_bytes } }));
  assert.match(receiving(39_999), /RECEIVING 2 items 99%/);
  assert.match(receiving(40_000), /INCOMING 2 items 100%/);
  assert.match(receiving(0), /INCOMING 2 items 0%/);
});

test("a session with nothing asked for says so", () => {
  const shown = text(render({ side: "answered", phase: "want", receiving: null, sending: null, modem_backlog_bytes: null }));
  assert.match(shown, /^Another Station called this one\. Exchanging lists\. No items have been asked for/);
});

test("every other state says what is not known, without figures", () => {
  const shown = (state) => text(liveSessionNodes({ state }));
  assert.match(shown("none"), /carries no session now/);
  assert.match(shown("unknown"), /is not known/);
  assert.match(shown("not_read"), /the Station was not read/);
  assert.match(shown("not_reported"), /not reported by this Station/);
});
