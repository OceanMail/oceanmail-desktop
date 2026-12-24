# OceanMail Emergency Behavior

- **Status:** Accepted design direction, revised 2026-12-23. The app ships in 2.0.
- **Authority:** [Project ADR-030](https://github.com/OceanMail/oceanmail-project/blob/main/docs/decisions/ADR-030-oceanmail-emergency-separate-app.md). Where this document and ADR-030 differ, ADR-030 wins.

## Not part of OceanMail Desktop

OceanMail Desktop, webmail and the phone clients handle OMail and email only. They have no Emergency button, view, compose mode or template. An Emergency message is not mail and is never delivered to anyone as ordinary mail.

**OceanMail Emergency** is a separate app or web link, for places such as a tablet at the helm, a Signal K device or a chartplotter page. It comes in 2.0. The Station admin chooses which devices have it. Phones do not have it by default, but the admin can add one.

Stations carry, forward and show Emergency messages from 1.0, so that they can take part when 2.0 boats start sending. ADR-030 sets what ships when, how Stations forward messages, and how the helm alarm works.

The rest of this document describes how the Emergency app and the Station behave when an emergency is sent.

## Purpose and safety boundary

OceanMail Emergency is **not** a replacement for DSC, GMDSS, EPIRB, VHF/MF/HF distress procedures, satellite distress systems, or other regulated maritime safety services. The UI and documentation must not imply otherwise.

It should improve the chance that useful emergency information moves when OceanMail is available. It must not delay or discourage use of official distress systems.

## Unofficial status and legal warning

*Owner ruling, 2026-12-23: Emergency messages stay unofficial, with a false-distress law warning.*

### Warning before sending

The app shows this warning before a message is sent:

> A knowingly false emergency that reaches the Coast Guard or causes a search can be a federal crime. You can be charged for the full cost of the search. OceanMail is not an official distress system. Use VHF 16, DSC or an EPIRB first.

The wording is based on US law ([14 U.S.C. 521(c)](https://www.law.cornell.edu/uscode/text/14/521)). Other countries' laws differ. The warning is shown on the screen and adds no extra step. "Person overboard" still takes effect the moment it is pressed.

The app also says that misuse can cause outages for others and puts the boat on the [misuse list](#misuse-list).

### Telling people to call

Anyone OceanMail notifies about an emergency is told to phone the Coast Guard or local rescue center, and not to email them. They are given what they need for that call: the vessel, its position, the time and the nature of the emergency.

### False alarm

A sent Emergency message has a **False alarm** button. It:

- sends a cancellation the same way the message went, with the same priority; and
- tells the sender to notify the Coast Guard, because OceanMail does not do that for them.

A boat on the misuse list can send a false alarm cancellation at once, without waiting for its minimum time between messages.

For person overboard, a false alarm also stops the updates. It is separate from canceling because the person has been recovered, and the final message says which one happened.

## Who can send

The Station admin turns Emergency on for each device, through its own pairing or a checkbox on an existing pairing. Clearing the checkbox removes it from that device. There is no per-person approval or lock, and no exception that lets other devices send "person overboard". The checkbox screen warns the admin that everyone else aboard must be able to reach an enabled device.

Emergency cannot be turned on for a boat until it has at least one emergency contact.

A Station never needs live approval from shore before it sends an Emergency message.

## Priority and budget

Emergency messages go ahead of everything else the Station sends. They override everything except voice use of the radio, as ADR-030 sets.

They do not use the Station's budget, except for a boat on the misuse list. An empty budget never stops an Emergency message.

The Station must still respect radio safety, regulatory constraints, and lower-layer transaction boundaries where interruption would corrupt state or cause unsafe operation.

## Templates

The app should provide compact templates for common situations, including at least:

- medical emergency;
- fire/explosion;
- flooding/taking on water;
- collision;
- grounding;
- disabled/adrift;
- person overboard;
- abandoning vessel;
- severe weather/immediate danger;
- security/piracy/violence; and
- other/free-form emergency.

Templates should favor compact structured fields where that improves clarity and byte efficiency, while permitting enough free text to describe circumstances not captured by the form. A boat on the misuse list sends from templates only.

## Position

*Owner ruling, 2026-12-22: every Emergency message includes the position if it is available. This is not optional.*

The originating Station attaches its best available position to every Emergency message, with the source and the time of the fix.

### Enforcement

- The Station attaches the position itself when it accepts the message. It does not depend on the app to supply it.
- No user, app or Station-admin setting turns this off. The app shows that the position will be sent and offers no control to remove it.
- If a message is submitted without a position, or with a request to leave it out, the Station still attaches one.
- A user may add a position description or coordinates. These are sent as manually entered, beside the Station's position, and do not replace it.
- A Station that forwards another Station's Emergency message does not add or change a position.

### Sources

The Station makes a best effort with whatever it has, such as its own GNSS/GPS module, the position held by a DSC radio, or other authenticated navigation data aboard.

When two sources are available, the Station compares them for accuracy. If they disagree, it still sends the message, and the message says that they disagree. Agreement counts as confirmation only when the sources are independent: a DSC radio may be repeating the same GPS feed, or holding a position someone typed in.

### When there is no current fix

A missing or doubtful position never blocks or delays an Emergency message. The Station does not wait for a fix. The message carries the best available fallback:

- last known position with age;
- manually entered coordinates/description; or
- `POSITION UNKNOWN`.

The system must never silently present stale coordinates as current.

Sending the position with an Emergency message is separate from ordinary consensual personal location sharing. It needs no location-sharing grant and creates none.

## Person overboard

*Owner rulings, 2026-12-22.*

A person overboard message carries two positions, each labelled and each with its own source and time:

1. **Last known position of the person** — the Station's position at the moment "Person overboard" is pressed, before any typing. It is fixed at that moment and never moves with the boat.
2. **Current position of the boat** — taken again for each update.

The message repeats as updates, each carrying both positions, until someone cancels it. Canceling stops further updates. It does not recall messages already sent, so the Station sends one final message saying the alert was canceled.

If the Station has no current fix when the button is pressed, the person's position uses the fallbacks above and is marked as such. A fix obtained later is reported as the boat's position. It is never presented as the place where the person went overboard.

The rate of updates must be bounded so that they do not flood the network. This is separate from retries of one message.

## Time

The Station should attach the best available trustworthy timestamp and source/freshness information where relevant.

GNSS-derived or trustworthy Internet time may improve confidence, but lack of trusted time must not block an Emergency message. Uncertain time must be represented as uncertain rather than fabricated.

## Emergency contacts

In 2.0 the Wharf phones and texts the boat's emergency contacts as soon as the message arrives, and sends them follow-up notices.

Changes to emergency contacts are security-sensitive and should be protected against account-takeover abuse. Rate limits, confirmation, grace/correction windows, or stronger authentication may be used, but exact policy belongs to the service security design.

Any integration that targets the Coast Guard, an MRCC, rescue coordination, public safety, or other official services requires explicit technical and policy validation. OceanMail must not invent unofficial delivery addresses or imply that an authority is monitoring.

## Delivery evidence

Emergency messages follow the same truthful evidence rules as ordinary OMail. High priority does not justify claiming delivery before evidence exists. The app must distinguish local transmission from confirmed receipt.

Retries may be more aggressive than for ordinary OMail, but must remain bounded and must not flood the network.

## Misuse list

*Owner rulings, 2026-12-22 and 2026-12-23.*

The misuse list applies to the boat, not to a person. A boat on it can still send Emergency messages, with these restrictions:

- **Less often.** A minimum time applies between Emergency messages. Updates to an active person overboard alert are not held back by it.
- **Templates only.** There is no free-form template and no free text. Position is still attached as for everyone else.
- **Paid from the Station's budget.** An empty budget does not stop an Emergency message.

Only OceanMail can take a boat off the list. It issues a code that is entered at the Station, so this works without an Internet connection. OceanMail removes the boat from the list when it issues the code, and a Station that has accepted the code does not go back on the list from an older copy.

A Station applies the list from its last synchronized copy. Whether a message may go out must not depend on judging what it says.

Potential signals of misuse include repeated emergency use, anomalous frequency, known false-report patterns, or repeated service-policy violations. OceanMail may also review, warn, suspend or terminate an account according to service policy and applicable law.

## Retention

Emergency messages may have different retention rules from ordinary mail, but retention remains finite unless explicitly protected by user or service policy. Exact periods are service policy.

## Band 0 and urgent shared updates

[Project ADR-008](https://github.com/OceanMail/oceanmail-project/blob/main/docs/decisions/ADR-008-four-band-scheduling-and-channel-use.md) places Emergency payload and its own propagation/control, ACKs, stop-flow, and tombstones in Band 0. They do not wait for ordinary Band 1 coordination.

A designated urgent shared update or piracy notice may instead be Band 1, subject to its normal cap. That promotion is not automatically Emergency and does not give ordinary senders a priority control. Ordinary weather information is not promoted to Emergency simply because it is transmitted over OceanMail.
