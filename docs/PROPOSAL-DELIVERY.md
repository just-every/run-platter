# Deliver one proposal through local MCP

The owner can delegate the first email invitation for their own priced
proposals. Sending freezes the offer and opens a client link. The agent
cannot choose an address, compose mail, approve a price, sign, accept,
withdraw, collect money or issue a fresh link. Staff handle configured
recipient roles, signing documents and change orders. A separate permission
lets an agent [send a revised offer](AGENT-ACCESS.md#negotiate-a-sent-offer)
that a person approved.

**Run the lab in an isolated checkout.** Use the pinned Node and pnpm from
`package.json`. With frozen dependencies installed, run these commands.
Use the [container reaper](../RUN-LOCALLY.md#run-in-a-linux-container-without-child-reaping)
when PID 1 does not reap child processes.

```sh
corepack pnpm@10.12.4 run build:app
node --test --test-concurrency=1 tests/proposal-delivery*.test.mjs
```

The tests run the built Worker with temporary migrated D1 stores. The lab
intercepts every outbound request and only accepts the test mail HTTP route.
It uses synthetic addresses and generated test credentials. The following
sequence reproduces the first journey on that isolated fixture. Keep
interception active for the entire exercise, including sign-in and retries.
Never put credentials, private invitations or verification codes in logs.

## Owner and operator journey

1. As the owner of a fresh lab workspace, POST each body separately to
   `/api/platter/command` with the native session, same-origin `Origin` and
   JSON content type. Replace `CLIENT` with the first result's `id` and save
   the second result's `id` as `OFFER`. Keep the default approval rule.

```jsonl
{"name":"client.save","input":{"name":"Example Buyer","email":"buyer@example.test"}}
{"name":"proposal.prepare","input":{"clientId":"CLIENT","title":"Consultation","scope":"One hour","terms":"Report excluded","depositPercent":25,"packages":[{"id":"one","label":"Consult","price":"100.00"}]}}
{"name":"agent.create","input":{"label":"Lab operator","scopes":["proposals.read","proposals.deliver"],"review":"required","expiresAt":null}}
```

2. Record the grant ID for revocation. Store the once-shown credential in
   private MCP configuration. The same choices appear under **Agent access**.
   Both permissions are required. A blank deadline gives ongoing access until
   revoked or invalidated. Existing grants keep their scopes. An existing
   review key may call `request_send` with `{"id":"OFFER","revision":1}`.
   Repeating that request queues no additional review and sends nothing.
   Dismissing review holds delegated delivery of that revision.

3. As the operator, use the [MCP headers](AGENT-ACCESS.md#mcp-assistants-ai-003)
   on POST `/api/platter/agent/mcp`. Send each line separately. Use the
   negotiated protocol version after initialization.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"Delivery lab","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"resources/read","params":{"uri":"platter://registry"}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"inspect_delivery","arguments":{"id":"OFFER","revision":1,"version":1}}}
```

   Check for both tools below and `authority.machineSending`. This flag
   reports grant eligibility only. The first inspection must return a tool
   error asking for approval (409, `approval_needed`). No invitation exists.

4. The named person checks the current revision, price, deposit and legal
   terms. For this single owner step use the native command below. If the
   workspace routes to a manager, that manager must use their own session.
   Each decision advances the version. Wait for all steps. A rejection
   requires revision and fresh review.

```json
{"name":"proposal.approve","input":{"id":"OFFER","revision":1,"version":1}}
```

5. Back in MCP, parse successful tool results from `result.content[0].text`
   as JSON. Verify the proposal is approved at revision 1 and version 2.
   Check the original client, one hour of work, report exclusion, USD 10000
   cents and 2500 basis points. Match the inspection's owner, folder, sender,
   recipient, expiry, subject and invitation message to the intended delivery.

```jsonl
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"read_proposal","arguments":{"id":"OFFER","revision":1,"version":2}}}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"inspect_delivery","arguments":{"id":"OFFER","revision":1,"version":2}}}
```

6. Generate a fresh random UUID and substitute it for `OPERATION`. Copy the
   inspection's `digest` into `DIGEST`. Save these exact arguments before
   submitting. The digest binds the original credential and installation,
   revision content, version, issuer, client, delivery details, folder and
   approval plan. A JSON-RPC request ID has no replay authority.

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"platter.proposals.send","arguments":{"id":"OFFER","revision":1,"version":2,"digest":"DIGEST","operationKey":"OPERATION"}}}
```

7. Expect one frozen offer at version 3, one invitation and one
   `proposal.sent` transition. Check the owner's invitation history and
   `proposal.send` audit for the agent attribution. Match From, To, subject
   and wording to the intercepted request. Only the native mail contains
   the private link. Sending marks a pending review request for that
   revision fulfilled and names the key that sent it.

**Workspace policy option.** With explicit `review: "policy"` on a new
delivery grant, an empty native approval plan allows delivery without
creating an approval. This requires the workspace default to be off, no
matching rule and no other review hold. Earlier required-review drafts
keep their hold. The default grant requires a current approved plan.
The local door uses Platter's approval rules. It does not consume or
replace signed Business policies.

## Get reminders going

No reminder follows a send by itself. The days on a new offer come from the
workspace or template defaults and are only prepared. Reminders go once a
person authorizes them on the proposal, or an agent with
`reminders.schedule` passes them and the send is approved. Existing grants do
not gain this permission, and offers sent earlier do not start mailing.

Add `reminders` to `send_delivery`, `platter.proposals.send` or
`platter.revisions.send`:

```json
{"reminders":{"timeZone":"America/Chicago","afterDays":[2,5,9]}}
```

`timeZone` is the client's. Never guess it. Leave out both day lists to use
the offer's own days and limit. Add `clientFirstName` when the firm's reminder
message uses a first name. The person who approves sees the days, and that yes
covers only those. An agent connected through Business needs the owner's yes to
its [first email of each kind](BUSINESS-AGENTS.md#the-first-email-of-each-kind),
and the page shows the reminder's words. While email is off it cannot schedule
any. For an offer the client already has, call
`platter.reminders.schedule` with `id`, `revision` and the same fields. Days
that already passed are not made up.

`reminders` in the inspection, send receipt, overview, follow-ups, engagement
and proposal answers says which of these is true:

| Answer | Meaning |
| --- | --- |
| `willSend: true` | `nextOn` is the next date in `timeZone`, and `dates` lists all that are planned |
| `willSend: false` | `missing` says what is lacking and `who` says who can supply it |

`earlier` lists reminders already tried and what the mail service said. Accepted
is not read. Reminders use the firm's wording, limit and quiet hours. They stop
when the client signs, declines or opts out, when the offer is withdrawn,
revised or expires, when the key is revoked or agent access is stopped, and
when the owner takes back the lasting yes they were set on.
While agent access is paused they wait, then go at most one a day. A person's
own setting for the same revision, off included, is never replaced by an agent.
An offer with several recipients gets no reminder email.

## Reconcile without resending

**Business agents** use [the original Business connection](BUSINESS-AGENTS.md#when-it-is-unclear-whether-a-message-was-sent)
and call `platter.deliveries.lookup` with the send's `idempotency_key` as `originalKey`.
Repeating a Business write can return a saved pending receipt without dispatch.
If the outcome is unclear, reconcile with the owner without resending.

**Native MCP** uses the original credential and only the saved operation
key. This call never creates an invitation or submits pending mail.

```json
{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"inspect_delivery","arguments":{"operationKey":"OPERATION"}}}
```

| Evidence | Operator action |
| --- | --- |
| `pending` | Check the sender configuration. On native MCP, the identical submission with the original credential and operation key can resume untouched mail after fresh authority and content checks. |
| `local` | Development capture only. There was no provider submission. |
| `sending` or `uncertain` | The message may have been sent. Tell the owner, who looks at the mail service's own log. Never rotate or retry the invitation. |
| `Code: send_not_readable` | The send is on record, but the offer is no longer this key's to read. It may have been sent. Tell the owner and do not send it again. |
| `withheld` or `rejected` | Stop. Have staff check permission, the invitation, suppression and transport settings. |
| `submission: accepted` | The provider accepted submission. Check the separate signed `deliveryEvent` and `eventAt` for that mail ID. Null means no recorded delivery event. |
| `deliveryEvent: delivered` | Provider-reported delivery. Reading remains unknown. A bounce, rejection or complaint stops further delegated invitations to that mailbox. |
| `clientResponse` | An acceptance or decline refers to this revision. Neither transport evidence nor an agreement establishes revenue. Use separately authorized financial records. |

A 409 names its cause in `Code` and what to do in `Next`. Reload the exact offer
and reconcile any staff action only for `record_changed` or when no code is given. For `mail_off`, email is
off: a person [sends the offer and passes the link on](BUSINESS-AGENTS.md#sell-without-email). Never
substitute a new key to force a send. A 404 lookup without a code can mean missing
or in-flight. Check with the owner before retrying the exact
stored submission. Access ends on expiry, revocation, Stop or an owner
account change. A replacement key cannot recover another key's operation.

## Check the signed copy

When every signature is in, Platter mails the signed agreement and
certificate once to each recipient. Call `read_engagement` with the proposal
`id` and `proposals.read`. `signedCopies` has one row for each party, named in `to`: `buyer`, `firm`,
or `signer` with its id when several people sign. It holds no address.

| Field | Meaning |
| --- | --- |
| `form: attached` | The PDFs are in the mail. |
| `form: link` | The mail service cannot carry the files, so the mail has a private link. The buyer verifies their mailbox and downloads the same PDFs. The link lasts 30 days. The firm's copy links to the proposal. |
| `status: accepted` | The mail service took it. This does not prove that it arrived or was read. |
| `status: rejected` | It was not sent. Read `reason` and follow `next`. |
| `status: uncertain` | The answer was lost. Never report it as sent. A person checks with the recipient. |

A refused copy is not sent again, also when the cause is fixed later. A person can download the agreement from the
proposal and pass it on. Agents never receive the link or the files. The overview marks the sale with
`signedCopy: {sent: false}` and keeps it listed for at least seven days. After in-person signing the client can also open the PDFs on the shared device.

## When the mail service refuses

A refusal means nothing was sent. The managed relay names three causes. The
send receipt, `signedCopies`, `deliveries`, an answer's `notice`, a reminder and
the overview show the matching reason and next step.

| Relay code | What it means | What to do |
| --- | --- | --- |
| `business_mail_recipient_forbidden` with `outside_mail_off` | The owner has not turned on mail to customers. | Keep the message as a draft. A person can send it once they do. A refused reminder goes back to being a draft. |
| `business_mail_recipient_opted_out` | This person asked for no more mail. | Never write to them by email again. |
| `business_mail_recipient_did_not_ask` | This person said they did not ask for a code or order mail. | Do not write to them by email again. |

Either of the last two puts the address on the list of people not to email, the
same list that **Clients** and `platter.clients.stop` keep. From then on no person
and no agent can email an offer or a revised offer to it. A person can still press
**Make the client link without email** on the proposal page and pass the link on. Reminders, requests for
items and withdrawal notices to it are held, and so is the signed copy if the stop was
recorded in Platter itself. They show
`This person asked not to be emailed`, with the day and where they said it. Platter
also asks the managed relay before each letter, so a stop said to another tool of the
company holds the letter back in the same way. [Agents can carry stops
too](BUSINESS-AGENTS.md#carry-stops-between-tools). If a connected Gmail or Microsoft
mailbox sends the letter and the relay gives no answer, nothing is sent and a person
tries again. Codes that a person asks for, answers to
their own questions and notices about their own payment still go. If the mail service has its own stop for that
person, it may still refuse them. Only the owner can lift the stop, on
**Clients**. Lifting it does not change the mail service's own list.

Any other code is shown as it came. With no readable code, the mail service's own
log has the cause.

Platter tells the managed relay what two kinds of message are for: a code the
person just asked for (`auth`), and the person's own signed agreement with the
notices about its deposit (`transactional`). Offers, answers, reminders and
requests for items say nothing, so the relay's own opt-out applies to them.

## Retained-store undo

Follow [upgrade and rollback](AGENT-ACCESS.md#upgrade-and-rollback). Apply
`0128_agent_deliveries.sql` after `0127_followup_freshness.sql`.
To withdraw authority, pause callers, revoke the delivery grant with the
owner command below and let in-flight work settle. Stop revokes all agent
and REST keys. Revocation holds untouched delegated mail even for a
downgrade. Reconcile any submitted or uncertain attempts before reverting.
Staff can withdraw an unwanted unsigned offer without a notice using its
**live** version. Withdrawal cannot recall an already submitted email.

```jsonl
{"name":"agent.revoke","input":{"id":"GRANT_ID"}}
{"name":"proposal.withdraw","input":{"id":"OFFER","version":3,"reason":"End of lab","notice":false}}
```

Resolve review requests separately. Preserve migrations, the ledger,
receipts, files, agreements and audit history on the retained store.
Use the preceding Worker only after revoking every delivery grant.
Business exports omit the local operation table, credentials and outbox.
Never replay a restored operation as a new send.
