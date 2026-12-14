// Explains the one-To rule (#101, owner decision D1) after background.js
// stopped a send from an OceanMail account. The recipients come from the
// page's query string and are shown as text only.

export function oneToNoticeText(params) {
  const moved = params.getAll("moved");
  const notMoved = params.get("result") === "not-moved";
  const count = moved.length === 1 ? "this recipient" : `these ${moved.length} recipients`;
  return {
    summary: notMoved
      ? `OceanMail mail goes To one recipient. Cc and Bcc have no limit. OceanMail could not move ${count} out of To:`
      : `OceanMail mail goes To one recipient. Cc and Bcc have no limit. OceanMail kept the first recipient in To and moved ${count} to Cc:`,
    moved,
    next: notMoved
      ? "The message was not sent. Move them to Cc or Bcc yourself, then send again."
      : "The message was not sent. Check the recipients, then send again."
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
  document.getElementById("next").textContent = text.next;
  const close = document.getElementById("close");
  close.addEventListener("click", () => window.close());
  close.focus();
}

if (typeof document !== "undefined") {
  render();
}
