// Available OMail view: renders the retrieval-planning UI on top of the
// pure createAvailablePlanner model. This module owns DOM only; all
// selection/aggregate/budget logic lives in models/available-planner.js so
// it stays testable and swappable for a real Station manifest source later.
//
// Decision 0008: Available is account-scoped, not a global application
// view. This module is mounted once per OceanMail account (see
// space.js) and must never let one account's selections, budget, or
// credit leak into another's — each mount creates its own isolated planner
// instance from that account's own fixture set.
//
// DT-03 (UI-32, TR-12, TR-16, TR-17): rows are metadata only and show
// sender, subject, bytes and ≈ time; nothing else about the message. Ticking
// or clearing rows recalculates the selected count, bytes and ≈ time at
// once, and the new totals are announced politely. Budget and credit figures
// are not shown and not enforced here: the Station reports none yet (owner
// question Q7), so the planner is created with no budget instead of the
// fixture allowance. A re-render keeps keyboard focus on the control the
// user was on.
//
// DT-04 (TR-10, UI-28; owner ruling 2026-12-11: the selection order is the
// RF transfer order inside the OCP want): each selected row shows its
// number in the transfer order, clearing one renumbers the rest, and Move
// up / Move down are the only reorder controls (no drag-and-drop yet). The
// number has a spoken label, and every order change is announced.
//
// #112: the view builds every node with createElement and textContent; no
// markup is written, so account and row text is never parsed
// as HTML.

import { createAvailablePlanner } from "../models/available-planner.js";
import { getAvailableFixturesForAccount } from "../fixtures/available-fixtures.js";
import { formatBytes, formatApproxDuration } from "../lib/freshness.js";

/**
 * @param {HTMLElement} container
 * @param {{email: string, name: string}} account - the OceanMail account
 *   this Available view/planner instance is scoped to. Never shared with
 *   another account's mount.
 */
export function mountAvailableView(container, account) {
  // The fixture set's budget is deliberately not passed (Q7: no Station
  // budget or credit source yet).
  const { rows: fixtureRows } = getAvailableFixturesForAccount(account.email);
  const planner = createAvailablePlanner({ rows: fixtureRows, budget: null });
  /** @type {Map<string, {focus?: Function, disabled?: boolean}>} control per focus key, rebuilt each render */
  let focusable = new Map();

  // The page frame (heading, totals, live region, table head) is built
  // once; each change rebuilds only the rows and totals, so the live region
  // stays in the document and its updates are announced. The frame is built
  // from DOM nodes and textContent, never markup (#112): the account name
  // and address are set as text, so nothing in them can become HTML.
  const frame = buildFrame(account);
  container.replaceChildren(...frame.nodes);
  const { tbody, aggCount, aggBytes, aggTime, aggAnnounce } = frame;

  // The last totals spoken, so a change that leaves them as they were (a
  // reorder) does not repeat them (#147 N2).
  let lastTotals = null;

  render({ announce: false });

  /**
   * @param {{announce?: boolean, before?: object}} [options]
   *   before: the acted-on row's view from before the change, used to
   *   describe what happened to its place in the transfer order.
   */
  function render({ announce = true, before = null } = {}) {
    const rows = planner.getRows();
    const agg = planner.aggregate();
    const focusKey = currentFocusKey();
    focusable = new Map();

    tbody.replaceChildren(...rows.map((row) => buildRow(row)));

    const count = `${agg.selectedCount} of ${countSelectable(rows)}`;
    const bytes = formatBytes(agg.selectedBytes);
    // An empty plan has no time to estimate (#147 N1: was "≈ <1 sec").
    const time = agg.selectedCount === 0 ? "—" : formatApproxDuration(agg.estimatedSeconds);
    aggCount.textContent = count;
    aggBytes.textContent = bytes;
    aggTime.textContent = time;
    const totals = agg.selectedCount === 0
      ? "Nothing selected"
      : `${agg.selectedCount} selected, ${bytes}, ${time}`;
    if (announce) {
      const parts = [];
      if (totals !== lastTotals) {
        parts.push(`${totals}.`);
      }
      const note = before ? describeOrderChange(before) : null;
      if (note) {
        parts.push(note);
      }
      if (parts.length > 0) {
        aggAnnounce.textContent = parts.join(" ");
      }
    }
    lastTotals = totals;

    restoreFocus(focusKey);
  }

  function describeOrderChange(before) {
    const now = planner.getRowView(before.id);
    if (!now) {
      return null;
    }
    const total = planner.getOrderedSelection().length;
    const name = `"${before.subject}"`;
    if (now.order && now.order !== before.order) {
      return `${name} is number ${now.order} of ${total} in the transfer order.`;
    }
    if (!now.order && before.order) {
      return before.order <= total
        ? `${name} left the transfer order; the rest are renumbered 1 to ${total}.`
        : `${name} left the transfer order.`;
    }
    return null;
  }

  // Focus survives the row rebuild that every change triggers (DT-13: never
  // strand or steal focus). Each control registers a key; after rebuilding,
  // the control with the same key gets focus back, or the row's checkbox if
  // that control is now disabled (e.g. Move up at the top).
  function currentFocusKey() {
    const active = typeof document !== "undefined" ? document.activeElement : null;
    return active && active.dataset ? active.dataset.focusKey || null : null;
  }

  function register(element, key) {
    if (element.dataset) {
      element.dataset.focusKey = key;
    } else {
      element.setAttribute("data-focus-key", key);
    }
    focusable.set(key, element);
  }

  function restoreFocus(key) {
    if (!key) {
      return;
    }
    let target = focusable.get(key);
    if (!target || target.disabled) {
      const rowId = key.slice(key.indexOf(":") + 1);
      target = focusable.get(`select:${rowId}`);
    }
    if (target && typeof target.focus === "function") {
      target.focus({ preventScroll: true });
    }
  }

  function buildRow(row) {
    const tr = document.createElement("tr");
    tr.className = [row.effectiveBlockedReason ? "is-blocked" : "", row.isFixture ? "is-fixture-row" : ""]
      .filter(Boolean)
      .join(" ");

    const selectCell = document.createElement("td");
    if (row.eligible && !row.held) {
      // Wrapped in a label so the whole cell is a click/tap target, not just
      // the checkbox's small intrinsic hit area — both a real accessibility
      // improvement and more robust for automated interaction.
      const label = document.createElement("label");
      label.style.display = "flex";
      label.style.alignItems = "center";
      label.style.justifyContent = "center";
      label.style.cursor = "pointer";
      label.style.padding = "6px";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = row.selected;
      checkbox.setAttribute("aria-label", `Select "${row.subject}" for retrieval`);
      register(checkbox, `select:${row.id}`);
      checkbox.addEventListener("change", () => {
        const result = planner.toggleBodySelect(row.id);
        if (!result.ok) {
          checkbox.checked = row.selected;
          window.alert(`Cannot select: ${result.reason}`);
        }
        render({ before: row });
      });
      label.appendChild(checkbox);
      selectCell.appendChild(label);
    }
    tr.appendChild(selectCell);

    const orderCell = document.createElement("td");
    if (row.order) {
      const selectedCount = planner.getOrderedSelection().length;
      // A wrapper carries the flex layout; a flex <td> drops out of the
      // table's cell box.
      const orderWrap = document.createElement("div");
      orderWrap.style.display = "flex";
      orderWrap.style.alignItems = "center";
      orderWrap.style.gap = "4px";
      const badge = document.createElement("span");
      badge.className = "row-order-num";
      badge.textContent = String(row.order);
      badge.setAttribute("role", "img");
      badge.setAttribute("aria-label", `Number ${row.order} of ${selectedCount} in transfer order`);
      orderWrap.appendChild(badge);

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "btn btn-sm";
      upBtn.textContent = "▲";
      upBtn.setAttribute("aria-label", `Move "${row.subject}" earlier in transfer order`);
      upBtn.disabled = row.order === 1;
      register(upBtn, `up:${row.id}`);
      upBtn.addEventListener("click", () => {
        planner.moveSelected(row.id, -1);
        render({ before: row });
      });
      orderWrap.appendChild(upBtn);

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "btn btn-sm";
      downBtn.textContent = "▼";
      downBtn.setAttribute("aria-label", `Move "${row.subject}" later in transfer order`);
      downBtn.disabled = row.order === selectedCount;
      register(downBtn, `down:${row.id}`);
      downBtn.addEventListener("click", () => {
        planner.moveSelected(row.id, 1);
        render({ before: row });
      });
      orderWrap.appendChild(downBtn);
      orderCell.appendChild(orderWrap);
    }
    tr.appendChild(orderCell);

    tr.appendChild(textCell(row.sender));

    tr.appendChild(subjectCell(row));
    tr.appendChild(textCell(formatBytes(row.bodyBytes), true));
    tr.appendChild(textCell(formatApproxDuration(row.bodySeconds), true));

    const attachmentCell = document.createElement("td");
    if (row.attachment) {
      attachmentCell.appendChild(buildAttachmentControl(row));
    } else {
      attachmentCell.textContent = "—";
    }
    tr.appendChild(attachmentCell);

    const actionCell = document.createElement("td");
    if (row.effectiveBlockedReason) {
      const reason = document.createElement("span");
      reason.className = "badge badge-neutral";
      reason.textContent = row.effectiveBlockedReason;
      actionCell.appendChild(reason);
    }
    if (row.eligible) {
      const holdBtn = document.createElement("button");
      holdBtn.className = "btn btn-sm";
      holdBtn.type = "button";
      holdBtn.textContent = row.held ? "Resume" : "Hold";
      register(holdBtn, `hold:${row.id}`);
      holdBtn.addEventListener("click", () => {
        planner.toggleHold(row.id);
        render({ before: row });
      });
      actionCell.appendChild(holdBtn);
    }
    tr.appendChild(actionCell);

    return tr;
  }

  function buildAttachmentControl(row) {
    const wrap = document.createElement("div");
    const select = document.createElement("select");
    select.setAttribute("aria-label", `Attachment representation for "${row.subject}"`);
    register(select, `attachment:${row.id}`);
    const deferOption = document.createElement("option");
    deferOption.value = "";
    deferOption.textContent = "Deferred";
    deferOption.selected = row.attachmentRepresentationId == null;
    select.appendChild(deferOption);
    for (const rep of row.attachment.representations) {
      const option = document.createElement("option");
      option.value = rep.id;
      option.textContent = `${rep.label} — ${formatBytes(rep.bytes)} (${formatApproxDuration(rep.seconds)})`;
      option.selected = row.attachmentRepresentationId === rep.id;
      select.appendChild(option);
    }
    select.disabled = !row.eligible || row.held;
    select.addEventListener("change", () => {
      const value = select.value === "" ? null : select.value;
      const result = planner.setAttachmentRepresentation(row.id, value);
      if (!result.ok) {
        window.alert(`Cannot use that representation: ${result.reason}`);
      }
      render({ before: row });
    });
    wrap.appendChild(select);
    return wrap;
  }

  function textCell(text, nowrap = false) {
    const td = document.createElement("td");
    if (nowrap) td.className = "is-nowrap";
    td.textContent = text;
    return td;
  }

  // Per-row "Demo" marker, matching sent-status-view.js's pattern. The
  // page-level banner alone is not enough once real Station manifest rows
  // can appear alongside fixture rows in this same view (see
  // desktop/docs/MAIL_MODEL_CORRECTION.md's Stage 4 migration) — fixture
  // data must stay unmistakably identified per row, not just per page.
  function subjectCell(row) {
    const td = document.createElement("td");
    td.textContent = row.isFixture ? `${row.subject} ` : row.subject;
    if (row.isFixture) {
      const fx = document.createElement("span");
      fx.className = "badge badge-fixture";
      fx.textContent = "Demo";
      td.appendChild(fx);
    }
    return td;
  }

  return { planner };
}

function countSelectable(rows) {
  return rows.filter((row) => row.eligible && !row.held).length;
}

const TABLE_HEADINGS = ["Transfer order", "Sender", "Subject", "Bytes", "Time", "Attachment", "Status / action"];

/**
 * The page frame: heading, lead, demo-data notice, retrieval plan card and
 * the table with an empty body. Returns the top-level nodes in order and the
 * elements each render writes to.
 */
function buildFrame(account) {
  const heading = el("h1", "", `Available — ${account.name}`);

  const lead = el("p", "page-lead");
  lead.appendChild(document.createTextNode("Mail waiting for "));
  lead.appendChild(el("strong", "", account.email));
  lead.appendChild(document.createTextNode(
    " that has not been downloaded over the radio link. Nothing comes down until you choose it: tick a message to add its text to this account's retrieval plan, and pick attachments separately. Message bodies are never shown here, and this list is for this account only."));

  const notice = el("div", "notice notice-fixture");
  notice.setAttribute("role", "note");
  notice.appendChild(el("span", "badge badge-fixture", "Demo data"));
  notice.appendChild(el("span", "",
    "The Station cannot list waiting mail yet, so every row below is sample data for this account, not a real message. Choices are kept on this computer only; nothing is sent to the Station."));

  const card = el("div", "card");
  const titleRow = el("div", "card-title-row");
  titleRow.appendChild(el("h2", "", "Retrieval plan"));
  card.appendChild(titleRow);
  const grid = el("div", "field-grid");
  const aggCount = field(grid, "Selected", "agg-count");
  const aggBytes = field(grid, "Selected bytes", "agg-selected-bytes");
  const aggTime = field(grid, "Estimated time", "agg-time");
  card.appendChild(grid);
  const aggAnnounce = el("p", "visually-hidden");
  aggAnnounce.setAttribute("role", "status");
  aggAnnounce.setAttribute("aria-live", "polite");
  aggAnnounce.setAttribute("id", "agg-announce");
  card.appendChild(aggAnnounce);
  const estimates = el("p", "gap-note",
    "All values here are estimates for planning only, not proof of download, billing, or delivery. Budget and credit are not shown: the Station does not report them yet.");
  estimates.style.marginTop = "8px";
  card.appendChild(estimates);
  const orderNote = el("p", "gap-note",
    "Selected mail comes down in the order shown: the first message you tick is number 1, and each new one joins the end. Use Move up and Move down to change the order. Clearing a message renumbers the rest.");
  orderNote.setAttribute("id", "order-note");
  card.appendChild(orderNote);

  const table = el("table", "data-table");
  const thead = el("thead");
  const headRow = el("tr");
  const selectHead = el("th");
  selectHead.appendChild(el("span", "visually-hidden", "Select"));
  headRow.appendChild(selectHead);
  for (const label of TABLE_HEADINGS) {
    headRow.appendChild(el("th", "", label));
  }
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = el("tbody");
  tbody.setAttribute("id", "available-tbody");
  table.appendChild(tbody);

  return {
    nodes: [heading, lead, notice, card, table],
    tbody,
    aggCount,
    aggBytes,
    aggTime,
    aggAnnounce
  };
}

function field(grid, label, id) {
  const wrap = el("div", "field");
  wrap.appendChild(el("span", "field-label", label));
  const value = el("span", "field-value is-mono");
  value.setAttribute("id", id);
  wrap.appendChild(value);
  grid.appendChild(wrap);
  return value;
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
