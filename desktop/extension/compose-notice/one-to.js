// Explains the one-To rule (#101, owner decision D1) after background.js
// stopped a send from an OceanMail account. The recipients come from the
// page's query string and are shown as text only.

//
// Query: `moved` (each recipient moved to Cc), `dropped` (each one left
// out because the same address was already in To or Cc, #326), `to=empty`
// when nothing could stay in To (every To entry was a mailing list), and
// `result=not-moved` when nothing could be changed.
const RULE = "OceanMail mail goes To one recipient. Cc and Bcc have no limit.";

const countOf = (list) => (list.length === 1 ? "this recipient" : `these ${list.length} recipients`);

export function oneToNoticeText(params) {
  const moved = params.getAll("moved");
  const dropped = params.getAll("dropped");
  const notMoved = params.get("result") === "not-moved";
  const toEmpty = !notMoved && params.get("to") === "empty";
  let summary;
  if (notMoved) {
    summary = `${RULE} OceanMail could not move ${countOf(moved)} out of To:`;
  } else if (moved.length === 0) {
    summary = toEmpty ? `${RULE} To is now empty.` : `${RULE} OceanMail kept the first recipient in To.`;
  } else {
    summary = toEmpty
      ? `${RULE} OceanMail moved ${countOf(moved)} to Cc, so To is now empty:`
      : `${RULE} OceanMail kept the first recipient in To and moved ${countOf(moved)} to Cc:`;
  }
  let next;
  if (notMoved) {
    next = "The message was not sent. Move them to Cc or Bcc yourself, then send again.";
  } else if (toEmpty) {
    next = "The message was not sent. To needs one recipient: add one, then send again.";
  } else {
    next = "The message was not sent. Check the recipients, then send again.";
  }
  return {
    summary,
    moved,
    droppedSummary: dropped.length
      ? `${dropped.length === 1 ? "This recipient was" : `These ${dropped.length} recipients were`} left out of To because the same address is already in To or Cc:`
      : "",
    dropped,
    next
  };
}

function render() {
  const text = oneToNoticeText(new URLSearchParams(location.search));
  document.getElementById("summary").textContent = text.summary;
  const list = document.getElementById("moved");
  for (const recipient of text.moved) {
    const item = document.createElement("li");
    item.textContent = recipient;
    list.append(item);
  }
  const droppedSummary = document.getElementById("dropped-summary");
  const droppedList = document.getElementById("dropped");
  droppedSummary.textContent = text.droppedSummary;
  droppedSummary.hidden = !text.dropped.length;
  droppedList.hidden = !text.dropped.length;
  for (const recipient of text.dropped) {
    const item = document.createElement("li");
    item.textContent = recipient;
    droppedList.append(item);
  }
  document.getElementById("next").textContent = text.next;
  const close = document.getElementById("close");
  close.addEventListener("click", () => window.close());
  close.focus();
}

if (typeof document !== "undefined") {
  render();
}
