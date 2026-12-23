# Emergency OMail Behavior

- **Status:** Accepted 0.2 design direction

## Purpose and safety boundary

Emergency OMail is OceanMail's highest-priority message class for urgent situations on an intermittent communications system.

It is **not** a replacement for DSC, GMDSS, EPIRB, VHF/MF/HF distress procedures, satellite distress systems, or other regulated maritime safety services. The UI and documentation must not imply otherwise.

OceanMail should improve the chance that useful emergency information moves when OceanMail is available; it must not delay or discourage use of official distress systems.

## Unofficial status and legal warning

*Owner ruling, 2026-12-23: Emergency messages stay unofficial, with a false-distress law warning.*

### Warning before sending

Every Emergency screen shows this warning before the message is sent:

> A knowingly false emergency that reaches the Coast Guard or causes a search can be a federal crime. You can be charged for the full cost of the search. OceanMail is not an official distress system. Use VHF 16, DSC or an EPIRB first.

The wording is based on US law ([14 U.S.C. 521(c)](https://www.law.cornell.edu/uscode/text/14/521)). Other countries' laws differ. The warning is shown on the screen and adds no extra step. "Person overboard" still takes effect the moment it is pressed.

### Instruction to the recipient

Every Emergency message tells the recipient to phone the Coast Guard or local rescue center, and not to email them. It carries what the recipient needs for that call: the vessel, its position, the time and the nature of the emergency.

### False alarm

A sent Emergency message has a **False alarm** button. It:

- sends a cancellation to everyone the message was sent to; and
- tells the sender to notify the Coast Guard, because OceanMail does not do that for them.

The cancellation travels with Emergency priority. A user on the misuse list can send it at once, without waiting for their minimum time between messages. The screen shows it as sent or received only on the evidence described under [Delivery evidence](#delivery-evidence).

For person overboard, a false alarm also stops the updates. It is separate from canceling because the person has been recovered, and the final message says which one happened.

## Priority and quota

Emergency OMail:

- is scheduled ahead of Ordinary mail, background data, OChat, and discretionary relay work;
- is not blocked merely because ordinary constrained-link allowance is exhausted;
- does not consume ordinary OMail send/receive quota; and
- is not rejected merely because an ordinary mailbox is at its normal quota limit.

The one exception to the quota rule is a user on the misuse list, whose Emergency messages use their budget. See [Misuse list](#misuse-list). Even then, an empty budget never stops an Emergency message.

Emergency traffic remains subject to technical limits required to prevent system failure and to post-event service/AUP accountability.

## No pre-transmission service approval

A disconnected Station must not require live Server approval before allowing an otherwise authorized user to queue emergency traffic.

Abuse enforcement is primarily post-transmission/accountability based. Service-side abuse detection may flag patterns for review but must not become a network dependency that blocks a genuine emergency while offline.

## Templates

The client should provide compact Emergency OMail templates for common situations, including at least:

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

Templates should favor compact structured fields where that improves clarity and byte efficiency, while always permitting enough free text to describe circumstances not captured by the form. Users on the [misuse list](#misuse-list) are the exception: they send from templates only.

## Position

*Owner ruling, 2026-12-22: every Emergency message includes the position if it is available. This is not optional.*

The originating Station attaches its best available position to every Emergency OMail, with the source and the time of the fix.

### Enforcement

- The Station attaches the position itself when it accepts the message. It does not depend on the client to supply it.
- No user, client or Station-admin setting turns this off. The client shows that the position will be sent and offers no control to remove it.
- If a client submits an Emergency message without a position, or asks to leave it out, the Station still attaches one.
- A user may add a position description or coordinates. These are sent as manually entered, beside the Station's position, and do not replace it.
- A Station that relays another Station's Emergency message does not add or change a position.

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

The rate of updates must be bounded so that they do not flood the network. This is separate from the retry rule under [Delivery evidence](#delivery-evidence), which covers retries of one message.

## Time

The Station should attach the best available trustworthy timestamp and source/freshness information where relevant.

GNSS-derived or trustworthy Internet time may improve confidence, but lack of trusted time must not block emergency transmission. Uncertain time must be represented as uncertain rather than fabricated.

## Recipients and routing

Emergency destinations may depend on:

- the selected emergency type;
- vessel/account configuration;
- geographic area and jurisdiction;
- configured personal/emergency contacts;
- currently reachable OceanMail Stations/gateways; and
- explicitly supported/authorized external emergency-service integrations.

OceanMail may maintain compact cached geographic/jurisdiction/emergency-routing metadata so a disconnected Station can make useful routing decisions without live Internet.

Any integration that targets Coast Guard, MRCC, rescue coordination, public-safety, or other official services requires explicit technical and policy validation. OceanMail must not invent unofficial delivery addresses or imply guaranteed monitoring by an authority.

## Emergency contacts

Accounts may support configured emergency contact addresses or identities.

Changes to emergency-contact configuration are security-sensitive and should be protected against account-takeover abuse. Rate limits, confirmation, grace/correction windows, or stronger authentication may be used, but exact policy belongs to the Server/service security design.

Because Stations may be offline, a recently synchronized emergency-contact configuration should remain usable locally according to its validity/security rules.

## Background and preemption behavior

Emergency traffic may preempt ordinary Station work where doing so is technically safe.

Examples of work that should normally yield include:

- Ordinary OMail where Emergency must take precedence;
- OChat;
- software/data updates;
- discretionary gateway/relay contribution; and
- noncritical synchronization.

The Station must still respect hardware/radio safety, regulatory constraints, and lower-layer transaction boundaries where interruption would corrupt state or cause unsafe operation.

## Emergency weather/system notices

OceanMail may permit genuinely emergency-class weather or service notices to interrupt the normal nonintrusive background UI when policy requires it.

Ordinary weather information is not automatically promoted to Emergency simply because it is transmitted over OceanMail.

## Delivery evidence

Emergency OMail uses the same truthful lifecycle/evidence rules as ordinary OMail. High priority does not justify claiming delivery before evidence exists.

The UI must continue distinguishing local transmission from confirmed remote receipt/delivery.

Retry/escalation policy may be more aggressive than Normal OMail, but must remain bounded and must not create uncontrolled network flooding.

## Retention

Emergency messages may have different service retention/quota rules from ordinary mail, but retention remains finite unless explicitly protected by user/service policy.

Exact retention periods are Server/service policy rather than protocol constants.

## Abuse handling

*Owner rulings, 2026-12-22.*

### Notice

The Emergency screens tell the user, before sending, that misuse can cause outages for others and leads to the restrictions below.

### Captain's approval and lock

*Approval rule: owner ruling, 2026-12-23.*

Every new user, crew or guest, starts locked: they cannot send Emergency messages from their own account until the captain (Station admin) approves them. The captain can also lock an approved user again.

- Before the captain locks an approved user, the Station warns that it could be dangerous if this user is ever the only person aboard.
- The lock does not block "Person overboard". A locked user may be the only one who sees the person fall.
- Approval and locking are decisions made aboard. They are set, enforced and removed at the Station and need no Server connection.
- A locked user who opens Emergency is told whether they are waiting for the captain's approval or were locked by the captain. The screen shows that "Person overboard" is still available and points to the vessel's official distress equipment.

### Misuse list

A user flagged for misuse can still send Emergency messages, with these restrictions:

- **Less often.** A minimum time applies between Emergency messages. Updates to an active person overboard alert are not held back by it.
- **Templates only.** The user cannot write custom Emergency messages. This removes the free-form template and free text. Position is still attached as for everyone else.
- **Paid from their budget.** Each Emergency message uses the user's own budget. An empty budget does not stop an Emergency message, but it leaves nothing for ordinary mail.
- **No budget reset.** The user's budget does not reset while they are on the list.

Only OceanMail can take a user off the list. It issues a code that the user enters at the Station, so this works without a Server connection. The Server removes the user from the list when it issues the code, and a Station that has accepted the code does not put the user back from an older copy of the list.

### Detection

Potential abuse signals include repeated emergency use, anomalous frequency, known false-report patterns, or repeated service-policy violations.

A Station applies the misuse list from its last synchronized copy. It never needs live Server approval before it sends an Emergency message, as stated under [No pre-transmission service approval](#no-pre-transmission-service-approval). The system should avoid relying on semantic inspection of every structured emergency message merely to decide whether the disconnected Station may transmit it.

OceanMail may also review, warn, suspend or terminate an account according to service policy and applicable law.

## Ownership

- **Client:** emergency compose/templates, clear safety language, user authentication, presentation.
- **Station:** offline authorization evidence, priority execution, enforced attachment of best-known position/time, cached routing/policy data, captain's approval, lock and misuse-list enforcement, durable queueing, transport evidence.
- **Server:** authoritative account policy, emergency contacts, abuse handling, supported external integrations, retention, and synchronized routing/policy updates.
- **Upstream transports/radios:** actual lawful/technical link operation; OceanMail priority does not override radio/regulatory constraints.

## Band 0 and urgent shared updates

[Project ADR-008](https://github.com/OceanMail/oceanmail-project/blob/main/docs/decisions/ADR-008-four-band-scheduling-and-channel-use.md) places Emergency payload and its own propagation/control, ACKs, stop-flow, and tombstones in Band 0. They do not wait for ordinary Band 1 coordination. All capable, authorized participants follow the Emergency coordination mechanism; collision avoidance and bounded single-radio discovery/preemption require implementation evidence.

A Server-designated urgent shared update or piracy notice may instead be Band 1, subject to its normal cap. That promotion is not automatically Emergency and does not give ordinary senders a priority control. An actual emergency-class piracy/distress message retains the Emergency workflow above.
