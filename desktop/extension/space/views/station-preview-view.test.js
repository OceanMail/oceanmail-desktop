import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  STATION_PREVIEW_SCREENS,
  mountStationPreview,
  mountLinkScreen,
  mountEvidenceScreen,
  mountApprovalsScreen,
  sampleData,
  itemStateText,
  stateWord,
  stepLabel
} from "./station-preview-view.js";
import { parseEvidenceTrail, TRAIL_STEP_RECORD_MAX } from "../../station/status-parse.js";
import { stepRecord, trailFixture, spoolOnlyTrailFixture } from "../fixtures/station-status-fixtures.js";
import { TRAIL_STEP_LABELS } from "./link-status-format.js";
import {
  STATION_TRAIL_STEPS,
  STATION_OCP_STEPS,
  NO_RECORDER_STEPS,
  sampleEvidenceTrails,
  sampleApprovals,
  sampleApprovalEvidence,
  sampleApprovalRules,
  sampleLinkSummary
} from "../fixtures/station-preview-fixtures.js";
import { elementRefusingMarkup, elements, installDocument, textParts } from "./test-support/fake-dom.js";

// STATIC / UNIT: the shared fake DOM (test-support/fake-dom.js, #288)
// checks what the preview Station screens say and that they stay
// sample-only. Not layout, focus rendering or Thunderbird behaviour. Writing
// innerHTML throws in this fake, so a screen that went back to markup would
// fail every test.
const originalDocument = globalThis.document;
afterEach(() => { globalThis.document = originalDocument; });

const Element = elementRefusingMarkup("the Station preview must not write innerHTML");

function all(node) { return [node, ...elements(node)]; }
function text(node) { return textParts(node).join("\n"); }
function withDom(fn) {
  installDocument(Element);
  const root = new Element("div");
  fn(root);
  return root;
}
const tabs = (root) => all(root).filter((n) => n.attributes.role === "tab");

// ------------------------------------------------------------- fixtures

test("sample trails use the Station's steps in order and never fill a step without its record", () => {
  for (const t of sampleEvidenceTrails()) {
    if (t.source === "ocp-spool-only") {
      assert.deepEqual(t.steps.map((s) => s.step), STATION_OCP_STEPS);
    } else {
      assert.equal(t.source, "station-sqlite-evidence");
      assert.deepEqual(t.steps.map((s) => s.step), STATION_TRAIL_STEPS);
    }
    for (const s of t.steps) {
      assert.equal(s.recorded, s.records.length > 0);
      assert.equal(s.recorded, s.first_observed_at_unix !== null);
      if (NO_RECORDER_STEPS.includes(s.step)) {
        assert.equal(s.recorded, false, `${s.step} has no recorder`);
        assert.equal(s.recorder_exists, false);
      }
    }
    const strongest = [...t.steps].reverse().find((s) => s.recorded)?.step ?? null;
    assert.equal(t.strongest_recorded_step, strongest);
  }
});

test("sample trails pass Desktop's evidence-trail validator", () => {
  for (const t of sampleEvidenceTrails()) assert.doesNotThrow(() => parseEvidenceTrail(t));
});

test("sample left-queue records use the Station's field names", () => {
  const rec = sampleEvidenceTrails()[0].steps.find((s) => s.step === "left_postfix_queue").records[0];
  assert.deepEqual(Object.keys(rec).sort(), ["event_type", "last_delivery_state", "last_queue_name", "observed_at_unix"]);
});

test("sample link view carries no sender, recipient, Message-ID, fingerprint or peer", () => {
  const link = sampleLinkSummary();
  assert.equal(link.source, "station-sqlite-transport-evidence");
  assert.deepEqual(link.remote_systems, []);
  const json = JSON.stringify(link);
  for (const leak of ["@", "<sample", "sample-peer", "fp"]) assert.equal(json.includes(leak), false, leak);
});

test("sample approvals use only the Station's states and rule names, with example.test senders", () => {
  const states = new Set(["notice_received", "approved", "download_in_progress", "downloaded", "declined"]);
  const rules = Object.keys(sampleApprovalRules().rules);
  for (const item of sampleApprovals().items) {
    assert.ok(states.has(item.state), item.state);
    assert.match(item.fingerprint, /^[0-9a-f]{32}$/);
    assert.match(item.notice.sender, /@example\.test$/);
    if (item.by && item.by.by === "rule") assert.ok(rules.includes(item.by.rule));
    const trail = sampleApprovalEvidence(item.fingerprint);
    assert.equal(trail.evidence[0].to_state, "notice_received");
    assert.equal(trail.evidence.at(-1).to_state, item.state);
  }
  assert.equal(sampleApprovalEvidence("ffffffffffffffffffffffffffffffff"), null);
});

test("fixture functions return fresh copies", () => {
  const a = sampleApprovals();
  a.items.length = 0;
  assert.ok(sampleApprovals().items.length > 0);
});

// ------------------------------------------------------------- shell

test("preview shows the sample-data notice and three tabs, first selected by default", () => {
  const root = withDom((r) => mountStationPreview(r));
  const badge = all(root).find((n) => n.className === "badge badge-fixture");
  assert.equal(badge.textContent, "Sample data");
  assert.match(text(root), /Nothing here was read from a Station/);
  assert.deepEqual(tabs(root).map((t) => t.textContent), STATION_PREVIEW_SCREENS.map((s) => s.title));
  assert.deepEqual(tabs(root).map((t) => t.attributes["aria-selected"]), ["true", "false", "false"]);
  assert.deepEqual(tabs(root).map((t) => t.attributes.tabindex), ["0", "-1", "-1"]);
});

test("the screen argument picks the tab, and an unknown one falls back to the first", () => {
  let root = withDom((r) => mountStationPreview(r, { screen: "approvals" }));
  assert.equal(tabs(root)[2].attributes["aria-selected"], "true");
  assert.match(text(root), /Waiting for your approval/);
  root = withDom((r) => mountStationPreview(r, { screen: "nonsense" }));
  assert.equal(tabs(root)[0].attributes["aria-selected"], "true");
});

test("clicking and arrow keys switch screens and report the change", () => {
  const seen = [];
  const root = withDom((r) => mountStationPreview(r, { onScreenChange: (id) => seen.push(id) }));
  tabs(root)[1].fire("click");
  assert.match(text(root), /Furthest recorded step/);
  let prevented = false;
  tabs(root)[1].fire("keydown", { key: "ArrowRight", preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  tabs(root)[2].fire("keydown", { key: "ArrowRight", preventDefault() {} });
  tabs(root)[0].fire("keydown", { key: "End", preventDefault() {} });
  assert.deepEqual(seen, ["evidence", "approvals", "link", "approvals"]);
  tabs(root)[2].fire("keydown", { key: "a", preventDefault() { throw new Error("not handled"); } });
});

// ------------------------------------------------------------- overview (DT-18)

const overviews = (root) => all(root).filter((n) => n.className === "station-overview");

test("the Station page answers the operator's questions above the tabs and every screen", () => {
  for (const screen of ["link", "evidence", "approvals"]) {
    const root = withDom((r) => mountStationPreview(r, { screen }));
    assert.equal(overviews(root).length, 1, `one overview on ${screen}`);
    const order = root.children.map((n) => n.className);
    assert.ok(order.indexOf("station-overview") < order.indexOf("preview-tabs"));
    assert.ok(order.indexOf("station-overview") < order.indexOf("preview-panel"));
  }
});

test("overview: three questions, in words, before the radio and OCP cards", () => {
  const root = withDom((r) => mountLinkScreen(r));
  assert.equal(root.children[0].className, "station-overview");
  const questions = all(root).filter((n) => n.className === "station-overview-question").map((n) => n.textContent);
  assert.deepEqual(questions, ["Is mail moving?", "Grid", "What's waiting?"]);
  const t = text(root.children[0]);
  assert.match(t, /Last link record 21 min ago/);
  assert.match(t, /2 to approve/);
  assert.match(t, /not delivery/);
  const headings = all(root).filter((n) => n.tag === "h2").map((n) => n.textContent);
  assert.deepEqual(headings.slice(0, 3), ["At a glance", "Radio", "Link records (OCP)"]);
});

test("overview: the link screen can leave it out, as the tabbed page does", () => {
  const root = withDom((r) => mountLinkScreen(r, { overview: false }));
  assert.equal(overviews(root).length, 0);
});

// ------------------------------------------------------------- link

test("link screen: an unanswered PTT reads unknown, and radio is not message evidence", () => {
  const root = withDom((r) => mountLinkScreen(r));
  const t = text(root);
  assert.match(t, /10145\.0 kHz/);
  assert.match(t, /Unknown \(the radio did not answer\)/);
  assert.match(t, /not what happened to any message/);
  assert.match(t, /1 unreadable line/);
  assert.match(t, /mercury_modem_state/);
  assert.doesNotMatch(t, /Off\b/);
});

test("link screen: no observer is unknown, not idle; no spool is not 'no link'", () => {
  const data = sampleData();
  data.link.radio = { observer: "not_configured", consecutive_failures: 0, last_snapshot: null, note: "" };
  data.link.transport_recorder_present = false;
  const t = text(withDom((r) => mountLinkScreen(r, { data })));
  assert.match(t, /unknown, not idle/);
  assert.match(t, /does not mean no link happened/);
});

test("link screen shows Station warnings", () => {
  const data = sampleData();
  data.link.warnings = ["legacy_answered_call_custody: sample"];
  assert.match(text(withDom((r) => mountLinkScreen(r, { data }))), /legacy_answered_call_custody/);
});

// ------------------------------------------------------------- evidence

test("evidence screen: a gap before a recorded step stays a gap", () => {
  const root = withDom((r) => mountEvidenceScreen(r));
  const steps = all(root).filter((n) => n.tag === "li");
  assert.equal(steps.length, STATION_TRAIL_STEPS.length);
  const byLabel = Object.fromEntries(steps.map((li) => [li.children[0].children[0].textContent, li]));
  assert.match(byLabel[stepLabel("ocp_custody_received_by_next_hop")].className, /is-recorded/);
  // sent_over_link sits before the recorded custody step and must stay empty.
  const sent = byLabel[stepLabel("sent_over_link")];
  assert.match(sent.className, /is-empty/);
  assert.equal(sent.children[0].children[1].textContent, "Not observable yet");
  assert.match(text(root), /Furthest recorded step\nStored by the next hop/);
});

test("evidence screen: picking another message shows its trail", () => {
  const root = withDom((r) => mountEvidenceScreen(r));
  const pick = all(root).filter((n) => n.tag === "button");
  assert.deepEqual(pick.map((b) => b.textContent), sampleEvidenceTrails().map((t) => t.message_id));
  pick[1].fire("click");
  assert.deepEqual(pick.map((b) => b.attributes["aria-pressed"]), ["false", "true", "false", "false"]);
  assert.match(text(root), /In the Station mail queue now\nYes/);
  assert.match(text(root), /Message-ID\n<sample-2@example\.test>/);
});

test("evidence screen shows no sender or recipients", () => {
  const t = text(withDom((r) => mountEvidenceScreen(r)));
  assert.doesNotMatch(t, /\nFrom\n|\nTo\n|crew@example\.test|harbour-office@example\.test/);
});

test("evidence screen takes trails validated by parseEvidenceTrail, including spool-only", () => {
  const trails = [
    parseEvidenceTrail(trailFixture({ accepted_into_station_postfix: 100 })),
    parseEvidenceTrail({ ...spoolOnlyTrailFixture({ handed_to_postfix: 200 }), message_id: "<spool@a.test>" })
  ];
  const data = { ...sampleData(), trails };
  const root = withDom((r) => mountEvidenceScreen(r, { data, selected: trails[1].message_id }));
  const pick = all(root).filter((n) => n.tag === "button");
  assert.deepEqual(pick.map((b) => b.attributes["aria-pressed"]), ["false", "true"]);
  const t = text(root);
  assert.match(t, /In the Station mail queue now\nNot recorded/);
  assert.match(t, /Only the Station's OCP link records matched/);
  assert.equal(all(root).filter((n) => n.tag === "li").length, STATION_OCP_STEPS.length);
});

test("#265: evidence screen marks a truncated step as partial and still lists every step", () => {
  const raw = trailFixture({ accepted_into_station_postfix: 100, left_postfix_queue: 200 });
  raw.steps[2].records = Array.from({ length: TRAIL_STEP_RECORD_MAX + 3 }, (_, i) => stepRecord("accepted_into_station_postfix", 100 + i));
  const trail = parseEvidenceTrail(raw);
  const data = { ...sampleData(), trails: [trail] };
  const root = withDom((r) => mountEvidenceScreen(r, { data, selected: trail.message_id }));
  const t = text(root);
  assert.equal((t.match(/Partial: the Station listed/g) || []).length, 1);
  assert.match(t, new RegExp(`listed ${TRAIL_STEP_RECORD_MAX + 3} records for this step; only the first ${TRAIL_STEP_RECORD_MAX} were read`));
  assert.equal(all(root).filter((n) => n.tag === "li").length, STATION_TRAIL_STEPS.length);
});

test("evidence screen uses the same step labels as the text renderer", () => {
  for (const step of STATION_TRAIL_STEPS) assert.equal(stepLabel(step), TRAIL_STEP_LABELS[step]);
});

// ------------------------------------------------------------- approvals

test("approvals screen lists pending items with disabled approve and decline", () => {
  const root = withDom((r) => mountApprovalsScreen(r));
  assert.match(text(root), /Waiting for your approval \(2\)/);
  const buttons = all(root).filter((n) => n.tag === "button");
  assert.deepEqual(buttons.map((b) => b.textContent), ["Approve", "Decline", "Approve", "Decline"]);
  for (const b of buttons) assert.equal("disabled" in b.attributes, true);
  assert.match(text(root), /Nothing is sent from this screen/);
});

test("approvals screen: decided states say who approved and why it waits", () => {
  const t = text(withDom((r) => mountApprovalsScreen(r)));
  assert.match(t, /Approved by rule: Sender is in my address book, waiting for a radio link/);
  assert.match(t, /Approved by you, downloading 4\.1 kB of 9\.8 kB/);
  assert.match(t, /Declined/);
});

test("approvals screen: rules are read-only and unset size limits are explained", () => {
  const root = withDom((r) => mountApprovalsScreen(r));
  const boxes = all(root).filter((n) => n.tag === "input");
  assert.equal(boxes.length, 4);
  assert.deepEqual(boxes.map((b) => b.checked), [true, false, false, false]);
  for (const b of boxes) assert.equal("disabled" in b.attributes, true);
  assert.match(text(root), /size rules never approve anything/);
});

test("approval history lists each recorded change", () => {
  const t = text(withDom((r) => mountApprovalsScreen(r)));
  assert.match(t, /Notice arrived/);
  assert.match(t, /Waiting → Approved \(by you\),/);
  assert.doesNotMatch(t, /device_key_token/);
  assert.match(t, /Approved → Downloading/);
});

test("approvals screen notes that approved is not final", () => {
  const t = text(withDom((r) => mountApprovalsScreen(r)));
  assert.match(t, /An approved message can still be declined until any of it has come over the link/);
});

test("itemStateText covers every state", () => {
  assert.equal(itemStateText({ state: "notice_received" }), "Waiting for your approval");
  assert.equal(itemStateText({ state: "downloaded", by: { by: "user" } }), "Approved by you, downloaded");
});

test("nothing is rendered as markup", () => {
  for (const screen of ["link", "evidence", "approvals"]) {
    // withDom() uses a fake whose innerHTML setter throws.
    const root = withDom((r) => mountStationPreview(r, { screen }));
    assert.ok(elements(root).length > 0);
  }
  installDocument(Element);
  assert.throws(() => { new Element("div").innerHTML = "<b>x</b>"; }, /must not write innerHTML/);
});

// DT-10: an inbound transfer shows an arrow plus its direction in words.
// Q44 (#310, #323): by stage. Offered (waiting for approval) and approved
// but waiting for the link read INCOMING; bytes moving reads RECEIVING.
// Declined and done rows carry none.
test("approvals screen: approved-and-waiting reads ↓ INCOMING, downloading reads ⇣ RECEIVING", () => {
  const root = withDom((r) => mountApprovalsScreen(r));
  const directions = all(root).filter((n) => n.className.startsWith("transfer-direction "));
  assert.equal(directions.length, 4, "the two waiting, the approved and the downloading message carry a direction");
  const cellOf = (node) => text(all(root).find((n) => n.children.includes(node)));
  const [, , queued, moving] = directions;

  assert.deepEqual(queued.children.map((n) => n.textContent), ["↓", "INCOMING"]);
  assert.equal(queued.children[0].attributes["aria-hidden"], "true");
  assert.match(cellOf(queued), /INCOMING\n \nMail\n Approved by rule: .*, /);
  assert.doesNotMatch(cellOf(queued), /RECEIVING/);

  assert.deepEqual(moving.children.map((n) => n.textContent), ["⇣", "RECEIVING"]);
  assert.equal(moving.children[0].attributes["aria-hidden"], "true");
  assert.match(cellOf(moving), /RECEIVING\n \nMail\n Approved by you, downloading 4\.1 kB of 9\.8 kB/);
});

test("#323: every message waiting for approval reads ↓ INCOMING before unchanged Approve and Decline buttons", () => {
  const root = withDom((r) => mountApprovalsScreen(r));
  const buttons = all(root).filter((n) => n.tag === "button" && /^(Approve|Decline) mail from /.test(n.attributes["aria-label"] || ""));
  const cells = [...new Set(buttons.map((b) => all(root).find((n) => n.children.includes(b))))];
  assert.equal(cells.length, 2, "two messages are waiting in the sample data");
  for (const cell of cells) {
    const [direction, , kind, , approve, decline] = cell.children;
    assert.ok(direction.className.startsWith("transfer-direction "));
    assert.equal(kind.className, "transfer-kind is-mail");
    assert.equal(kind.textContent, "Mail");
    assert.deepEqual(direction.children.map((n) => n.textContent), ["↓", "INCOMING"]);
    assert.equal(direction.children[0].attributes["aria-hidden"], "true");
    assert.doesNotMatch(text(cell), /RECEIVING/);
    assert.equal(approve.textContent, "Approve");
    assert.equal(decline.textContent, "Decline");
    assert.ok("disabled" in approve.attributes);
  }
});

test("#323: declined and downloaded messages carry no direction", () => {
  const data = sampleData();
  data.approvals.items.push({ ...data.approvals.items[3], fingerprint: "ff".repeat(32), state: "downloaded" });
  const root = withDom((r) => mountApprovalsScreen(r, { data }));
  const rowsWith = (re) => all(root).filter((n) => n.tag === "tr" && re.test(text(n)));
  for (const row of [...rowsWith(/Declined/), ...rowsWith(/downloaded$/m)]) {
    assert.equal(all(row).filter((n) => (n.className || "").startsWith("transfer-direction ")).length, 0, text(row));
  }
  assert.ok(rowsWith(/Declined/).length > 0 && rowsWith(/downloaded$/m).length > 0);
});

test("#332: every approvals row with a direction shows the kind Mail beside it; other rows show none", () => {
  const data = sampleData();
  data.approvals.items.push({ ...data.approvals.items[3], fingerprint: "ff".repeat(32), state: "downloaded" });
  const root = withDom((r) => mountApprovalsScreen(r, { data }));
  const rows = all(root).filter((n) => n.tag === "tr" && all(n).some((c) => c.tag === "td"));
  let withDirection = 0;
  for (const row of rows) {
    const nodes = all(row);
    const directions = nodes.filter((n) => (n.className || "").startsWith("transfer-direction "));
    const kinds = nodes.filter((n) => (n.className || "").startsWith("transfer-kind "));
    assert.equal(kinds.length, directions.length, text(row));
    if (directions.length) {
      withDirection++;
      assert.equal(kinds[0].textContent, "Mail");
      assert.equal(kinds[0].attributes["data-kind"], "mail");
    }
  }
  assert.equal(withDirection, 4, "two waiting, one approved and one downloading");
});

test("#393 an approval state the preview does not know, Object members included, shows as sent", () => {
  assert.equal(stateWord("approved"), "Approved");
  for (const state of ["constructor", "__proto__", "toString", "on_hold"]) {
    assert.equal(stateWord(state), state);
  }
});

// #397: the rule and waiting names come from the Station too. Each is shown
// as sent when the preview has no label for it, Object members included.
const OBJECT_MEMBERS = ["constructor", "__proto__", "toString"];

test("#397 a rule or waiting name the preview does not know, Object members included, shows as sent", () => {
  assert.equal(itemStateText({ state: "approved", by: { by: "rule", rule: "message_under_size_limit" }, waiting: "no_link" }),
    "Approved by rule: Message is under the size limit, waiting for a radio link");
  for (const name of OBJECT_MEMBERS) {
    assert.equal(itemStateText({ state: "approved", by: { by: "rule", rule: name }, waiting: "queued" }),
      `Approved by rule: ${name}, queued`);
    assert.equal(itemStateText({ state: "approved", by: { by: "user" }, waiting: name }),
      `Approved by you, ${name}`);
  }
});

test("#397 the history's rule name the preview does not know, Object members included, shows as sent", () => {
  for (const name of [...OBJECT_MEMBERS, "sender_in_address_book"]) {
    const data = sampleData();
    data.approvalEvidence = () => ({ evidence: [{ from_state: "notice_received", to_state: "approved",
      approved_by: "rule", rule: name, at_unix: data.nowUnix }] });
    const t = text(withDom((r) => mountApprovalsScreen(r, { data })));
    const shown = name === "sender_in_address_book" ? "Sender is in my address book" : name;
    assert.ok(t.includes(`Waiting → Approved (rule: ${shown}),`), `${name}: ${t}`);
  }
});
