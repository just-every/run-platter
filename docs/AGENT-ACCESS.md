# Agent access

The owner chooses what each integration may do. Use a separate key for
each agent, booking writer and settlement reader. Keep credentials out of
source files, shared documents, logs and shell history.

## Create a key

1. Sign in as the owner and open **Agent access**.
2. Enter a **Key label** and check only the permissions needed.
3. For drafting, choose **Always require review** or **Follow workspace approval policy**.
4. Set an optional UTC expiry. Leave it blank for ongoing access.
5. Choose **Create key** and save the once-shown value in the client's private configuration.

To stop one client, choose **Revoke key**. To stop all your agent and REST
clients, confirm **Stop agent access**. This permanently revokes those keys.
To rotate or narrow a grant, revoke it and issue a replacement. Revoke first
when withdrawing authority. No operation edits, extends or revives a key.

### Issue through the owner session

Use the installation's same-origin session, Origin header and JSON. For an
agent or MCP key, POST to `/api/platter/command`. For example, this grant lets
the assistant read and prepare drafts under the company's approval rules.

```json
{"name":"agent.create","input":{"label":"Proposal assistant","scopes":["proposals.read","proposals.write"],"review":"policy","expiresAt":null}}
```

| Agent permission | Access |
| --- | --- |
| `proposals.read` | Proposal and client context, templates, follow-ups, engagement and booking lookup |
| `proposals.write` | Structured or template preparation and revision for the same client |
| `requests.write` | Request review of an exact visible revision |
| `clients.write` | Add a client contact without creating an account or sending an invitation |
| `catalog.read` | Catalog prices and SKUs without internal costs |
| `discovery.write` | Prepare a priced draft from timestamped catalog requests |
| `settlements.read` | Read recorded agreement balances and receipt evidence |

The original label-only command creates a preparation key with the first three
permissions and required review. Name scopes explicitly for a customized grant.
For a settlement-only reader, select just `settlements.read`. To find the
proposal first, use a separate proposal reader or also grant `proposals.read`.

For REST, POST to `/api/platter/v1/keys` with the same label, scopes and
optional expiry and review fields, without the command wrapper. For example,

```json
{"label":"Status reader","scopes":["proposals.read"],"expiresAt":null}
```

REST and agent keys are separate. REST scope names and endpoints are in
`/api/platter/v1/reference` and `/api/platter/v1/openapi.json`. Use `clients.read`
for client IDs and names, `templates.read` for templates and starters, and
`catalog.read` for catalog prices. `proposals.write` alone grants none of
those reads. Payment and agreement reads require their own scopes.

Both issuers accept a future integer `expiresAt` in epoch milliseconds.
Access ends **at** that instant. Omit the field or use JSON null for no
deadline. Existing keys keep their original deadlines and rights. Keys bind
the active owner's account version and stay out of business backups.
Use `agent.revoke` with the key ID, or POST to `/api/platter/v1/keys/{id}/revoke`
for REST. The owner command `agent.stop` with `{"confirm":true}` revokes
all the owner's current keys. A new grant always requires the owner.

Native Stop leaves drafts, approvals and outstanding review requests in place.
Expiry also leaves pending requests open. Resolve them separately. Stop does
not pause the workspace or manage hosted grants. For team-limited proposals
and templates, delegated keys require the owner's current team membership,
even where the owner can open the folder directly as an administrator.

## Connect your agent

Use your installed app's origin, with an `Authorization: Bearer` header containing the key. Send command bodies with `Content-Type: application/json`. These are HTTP endpoints on your installation, not the public run site:

```text
GET /api/platter/agent/context
POST /api/platter/agent/command
```

The context response provides the available proposal and client context. Send a JSON command body to prepare a draft, choosing a real `clientId` from that context:

```json
{
  "name": "proposal.prepare",
  "input": {
    "clientId": "...",
    "title": "Brand photography",
    "scope": "Studio shoot and edited photographs",
    "optionOne": "Essentials",
    "priceOne": "2400.00",
    "optionTwo": "Campaign",
    "priceTwo": "4200.00",
    "depositPercent": "25"
  }
}
```

To revise a draft, use `proposal.revise` with the same fields plus its `id` and current `version` from context. A revision clears prior approval. Sent and accepted offers are frozen.

## Review before sending

Every matching approval rule still applies. With no match, the workspace
default applies. Only when the default is off **and** the owner selected
`review: "policy"` can a delegated draft proceed without an extra approval.
The default `review: "required"` retains review even then. A later edit cannot
discard a review requirement from an earlier agent revision. A restored
draft missing its original grant also requires review. An empty approval
plan creates no approval record. The offer remains a draft.

Check the client, scope, prices and deposit before [sending](PROPOSALS.md#approve-the-revision).
Agents cannot change signers, approve, send, sign, record payments, refund,
manage access or export invoices. Existing delivery choices still apply.
A proposal read gives the acceptance decision and amounts without the
signer's submitted name, email or form values. Client contact data remains
part of proposal context.

## MCP assistants (AI-003)

Configure a Streamable HTTP MCP connection to your installed origin at
`/api/platter/agent/mcp`, using the same private Bearer key created above.
The endpoint uses stateless JSON-RPC over HTTP POST and supports MCP protocol
versions `2025-03-26` and `2025-06-18`. Initialize with your client's information,
then list tools. Only tools granted to this key appear. Requests use `Content-Type: application/json` and
`Accept: application/json, text/event-stream`; subsequent requests carry the
negotiated `MCP-Protocol-Version` header. Responses are JSON; there is no SSE
subscription (GET returns 405). See the [MCP transport specification](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports).

| Tool | What it does |
| --- | --- |
| `create_client` | Adds a client contact with a name and email. |
| `read_catalog` | Lists SKUs, names, units, recurrence and prices. |
| `prepare_from_notes` | Matches timestamped requirements to catalog items. An optional operation key supports safe retry and receipt lookup. |
| `search_proposals` | Searches title, scope and client, optionally by status. Returns existing clients for drafting. An [exact booking search](#follow-a-private-booking-origin) returns only proposal IDs and origin versions. |
| `platter.followups.list` | Lists open sales actions for visible proposals, optionally filtered by sales owner ID and due period. |
| `search_templates` | Finds built-in starters and the key owner's personal templates. |
| `prepare_from_template` | Prepares a draft from a selected template and version. |
| `read_proposal` | Reads status, revision, version and the current offer without invitation credentials. |
| `read_engagement` | Reads recorded mail outcome and acceptance; labels view and section analytics unavailable. Provider acceptance never means delivery or reading. |
| `read_settlements` | Reconciles visible accepted agreements, deposit exports, receipts and refunds. Returns balances in cents by currency without client details. |
| `prepare_proposal` | Prepares the current structured two-option draft for an existing client. |
| `revise_proposal` | Saves a version-guarded draft revision, clearing previous approval. |
| `request_send` | Queues an exact draft/approved revision for the owner, without approval or mail. |

Tool argument schemas come from `tools/list`. Draft fields match the HTTP example
above, except MCP uses a number for `depositPercent` (for example `25`). Reading
analytics remain unavailable. For ordinary searches, pass `nextOffset` as
`offset` until null. Each page returns up to 100 proposals and 100 clients.
Results are live, so refresh if records change while paging.

### Recover a catalog draft after a lost response

1. Use a key with `discovery.write`. Check that `tools/list` advertises
   `operationKey` and `recoverOnly` for `prepare_from_notes`. Before submitting,
   generate and durably save a fresh random UUID for this one preparation.
   Keep it with the original arguments in private storage. The JSON-RPC ID
   only pairs a request with a response.
2. Submit the four discovery fields and that operation key. Substitute a
   real client ID, catalog SKU and your saved UUID for `example-op-1`.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"prepare_from_notes","arguments":{"operationKey":"example-op-1","discoveryClientId":"client_1","discoveryTitle":"Studio","discoveryDeposit":25,"discoveryNotes":"[04:12] Requirement: 2 x DAY"}}}
```

3. If the response is lost, use the **same agent credential** on the same
   installation. Look up the receipt without creating a proposal or resending notes.

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"prepare_from_notes","arguments":{"operationKey":"example-op-1","recoverOnly":true}}}
```

4. On success parse `result.content[0].text` as JSON. Save the original
   `id`, `revision` and `version`. Check `unmatchedRequests` against your
   private notes by timestamp, kind and reason. Agent receipts omit the
   text. The classification also describes that original revision. For
   current terms, client, approval and version use `read_proposal` with
   `proposals.read`. Recovery never changes a revision, approval or send request.

A missing or inaccessible receipt (404 in the tool error) can mean a write
is still in flight, failed, or is outside current visibility. Retry the exact
original arguments with the same operation key and credential to finish the
operation if needed. Simultaneous identical submissions converge on one
receipt. Changed client, title, notes (including whitespace) or deposit with
a used key gives a conflict (409). Reconcile before changing anything.
Use a new key only to intentionally create another proposal. Keys are
case-sensitive, 1–128 ASCII letters, digits, hyphens or underscores, starting
with a letter or digit. Never put notes or personal details in a key.

The owner, issuing credential, original client and live folder access matter.
Moving the proposal to a different client hides the receipt and keeps the
operation key occupied. Expiry,
revocation and Stop end recovery under that grant. A replacement credential
has a separate namespace and can create another draft with the same operation
key. Ask the owner to reconcile instead. A business export retains proposal
history but omits local operation records and credentials.

Pause submissions during an upgrade or rollback. Version 0.1.13 cannot
recover receipts. Never retry through an older native command or drop the key.
After a restore or a credential change, reconcile with the owner before
preparing anything again.

Without an operation key every submission creates a separate draft. After a
timeout, search visible proposals and check with the owner before resubmitting.
Similar content cannot establish which call succeeded. Adding a key later
cannot recover an unkeyed call. The native agent commands for drafting from
notes and adding a contact are `proposal.prepare-discovery` and `client.save`.

### Request a send review

The owner opens **Agent access → Agent send requests**, follows the proposal link,
checks the exact revision and follows its approval rules before deciding whether to send. Requesting alone
changes neither the offer nor its approvals or mail. Repeating an active request
returns the same request. Editing the proposal makes the old request visibly stale.
The owner can dismiss it, or mark it fulfilled only after that same revision was
actually sent. Requests and their opaque key provenance travel in business archives;
the credentials themselves never do.

## Find due follow-ups and confirm an acceptance

Call `platter.followups.list` with `{}` for the ordered queue. To find work due
through today, take the `overdue` and `today` rows. Each row uses the sales
owner’s time zone. The top-level `today` uses the key owner’s time zone.
For a narrower list, supply `{"period":"today","owner":"<sales owner ID>"}`.
Both filters are optional. Use `upcoming` for future dates or `unrecorded`
as the owner for unassigned proposals. Counts and currency totals reflect
the filtered rows. Reading details and drafts stay private. An unavailable
engagement reason tells you nothing about whether the client read the offer.

Use a row’s `id` with `read_proposal` to inspect the offer. Acceptance closes
the sales action. A later renewal can have its own action. To find accepted
quotes again, call `search_proposals` with `{"status":"accepted"}` and read the
proposal by ID. Use `acceptance.optionId`, `totalCents`, `currency` and
`depositCents` from the saved acceptance. Queue totals estimate pipeline
value. The owner can export the deposit invoice and see its ID again under
`invoice`. Neither acceptance nor export proves payment. Check **Recorded
revenue** for money received.

## Reconcile accepted agreements

After initialization, find `read_settlements` in `tools/list`. Call it with
`{}` to list visible priced agreements and totals per currency. To check one
agreement, use its returned proposal ID in the same tool.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": { "name": "read_settlements", "arguments": { "id": "<proposal id>" } }
}
```

Read `agreements` and `totals` from the JSON in `result.content[0].text`.
The key must allow settlement reads, its owner must have payment access, and the agent's current proposal folder
visibility applies. A scoped REST key cannot call MCP.

An exported invoice contributes no cash. Each receipt lists its method, amount,
date and refunds. A [confirmed offline return](PROPOSALS.md#record-a-returned-check-wire-or-ach-credit)
appears in that receipt's `refunds` with status `succeeded` and its actual date
in `refundedOn`. Only a human finance operator can record one. Call
`read_settlements` again with the same proposal ID to check the new balance.
Only succeeded refunds reduce `netReceivedCents`. A second
request with the same confirmed Stripe refund ID appears as `needs_review`.
Review `uncertainRefundCents` separately. `outstandingCents` is the unpaid agreement
price after crediting net receipts and excluding card surcharges.
`depositShortfallCents` shows how much more cash would cover the deposit.
It does not assign money to an invoice or installment. Overpayments stay with
their own agreements.

These are all-time recorded amounts. For a period, use the **Recorded revenue**
report. The receipt range applies separately to each receipt and confirmed
refund, including both endpoints. A refund alone can give a period negative net
cash. Stripe dates use the charge or refund object's creation timestamp in UTC.
A null date means the date is unknown. Undated amounts appear only with both
receipt bounds empty. The tool reads only events recorded in Platter. It never
contacts Stripe or changes a payment.

## Follow a private booking origin

Use the installed Platter origin throughout. Keep credentials separate. The
following calls use synthetic IDs. Substitute the actual proposal ID, booking
pair and server versions. Use JSON and send the appropriate Bearer credential
through private client configuration.

### Find proposals and read the exact proposal and settlement

With a suitably scoped Platter MCP key, POST each request to `/api/platter/agent/mcp` using
the [MCP headers](#mcp-assistants-ai-003). Initialize once, send the notification
and use the negotiated version on subsequent calls.

```json
{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"booking-lab","version":"1"}}}
```

```json
{"jsonrpc":"2.0","method":"notifications/initialized"}
```

Parse `result.content[0].text` from each tool call as JSON. If you only know
the upstream installation and booking, start with the exact, case-sensitive
pair. Leave out `query` and `status`.

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_proposals","arguments":{"installationId":"desk_A716","bookingId":"bk_A401","limit":1}}}
```

Each entry in `proposals` contains only `id` and `originVersion`. Repeat with
the same pair and `afterId` set to the returned `nextAfterId` until it is null.
Pages use ascending proposal ID order and default to 50 results (1–100).
Each call checks current visibility and the latest link before paging. Only
a current integration entry qualifies. A human replacement, retirement or
client change ends the match. Text in the offer or signer input cannot qualify.
An empty page says nothing about inaccessible proposals or upstream records.

If no proposal matches, verify the booking independently and check for
unlinked drafts before creating one. Use a drafting key for `prepare_proposal`,
`prepare_from_template` or `prepare_from_notes`. Give the returned ID, revision
and version to the [bound booking writer](#write-from-the-booking-installation)
and repeat the search. For notes, [save an operation key before submission](#recover-a-catalog-draft-after-a-lost-response).
For other preparations or unkeyed calls, reconcile an uncertain result before retrying.

For each result call `read_proposal`. Check that `origin.current` still has
the same pair, `originVersion`, source `integration` and expected writer
`actorId`. Pages and reads are live. If evidence changes, repeat discovery.
For a priced acceptance, call `read_settlements` separately and recheck the
origin there before relying on the figures.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_proposal","arguments":{"id":"<proposal-id>"}}}
```

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read_settlements","arguments":{"id":"<proposal-id>"}}}
```

Compare the proposal's `id`, `revision` and `acceptance` to the returned
`agreements[0]`. The settlement exists only for a priced acceptance. Both
exact reads include `origin` when history exists. Ordinary text searches and settlement lists
omit private links. The usual live folder and settlement checks still
apply. Neither MCP nor the agent command endpoint can write booking links.

Read `origin.current.installationId` and `origin.current.bookingId` as a pair.
An absent origin or null current means there is no active link. Use
`origin.version` and the ordered `origin.history` to detect corrections between
reads. Each entry records the proposal revision and version at entry, the
origin version, action, actor ID and role, source, server time in epoch
milliseconds and whether acceptance was already on file. A link follows
revisions of that proposal for the same client. A client change ends that
continuity. Duplicates start unlinked. A correction after acceptance cannot
change the signed record or the amount received.

### Write from the booking installation

An owner can bind a dedicated REST writer at issuance. POST the following
to `/api/platter/v1/keys` using the owner's same-origin session and Origin
header. This uses the existing draft-writing scope. Keep this credential in
the booking integration. Never give it to a settlement reader.

```json
{"label":"Booking connector","scopes":["proposals.write"],"bookingInstallationId":"desk_A716"}
```

With that writer, POST to `/api/platter/v1/proposals/<proposal-id>/origin`.
Send the exact current proposal revision and version and the previous
`origin.version`, starting at zero. A separate `proposals.read` REST key
can GET the same path for those values. An unbound writer cannot link a booking.

```json
{"action":"link","revision":1,"version":1,"originVersion":0,"installationId":"desk_A716","bookingId":"bk_A401"}
```

For a correction, POST again with the replacement ID and current versions.
For example, if the proposal stayed at version 1 and the first write succeeded,
use the next body. The last body then retires the link while retaining history.

```json
{"action":"link","revision":1,"version":1,"originVersion":1,"installationId":"desk_A716","bookingId":"bk_C909"}
```

```json
{"action":"retire","revision":1,"version":1,"originVersion":2,"installationId":"desk_A716"}
```

Replaying an identical write acknowledges its original version. On a 409,
reread before making a new decision. Finish any pending negotiation first.
Only a person can correct an active link to another installation. A proposal
editor can also POST to `/api/platter/command` with a same-origin session.
For example, to record human testimony on a fresh draft, use

```json
{"name":"proposal.origin","input":{"id":"<proposal-id>","action":"link","revision":1,"version":1,"originVersion":0,"installationId":"desk_A716","bookingId":"bk_H711"}}
```

The integration would then use `originVersion: 1` to replace that entry.
Identifiers are case-sensitive, 1–128 ASCII letters,
digits, underscores or hyphens, starting with a letter or digit. Never
supply a URL, invitation, secret, contact detail or free text.

### Check the evidence

`human` records a signed-in editor's testimony. `integration` records an
authenticated submission by the owner-bound REST key for that installation.
The actor ID identifies the operator or the key's audit ID. The source is
assigned by Platter. Even a bound writer can supply a wrong booking ID.
Platter neither contacts the other system nor certifies its records.

Resolve the installation ID through your own trusted configuration. Use
separate upstream read authority to check the exact booking, then check
any linked qualified reply in its own system. If access or evidence is
missing, leave that step unknown. A booking marked held does not prove
attendance. A matching reply, booking, agreement and receipt cannot
establish what caused the sale.

For USD 2,400 at 25%, check `totalCents=240000` and `depositCents=60000`.
After export, `exportedDepositCents=60000` and `netReceivedCents=0`.
Only a confirmed USD 600 receipt brings net to 60000 and outstanding to
180000 in this example. Reconcile later returns in the same settlement.

Business archives retain history and audit attribution. REST bindings and
credentials stay local. After restore the owner must issue a fresh bound
writer. Before upgrade, back up the installation and apply
`0125_proposal_origins.sql` after 0124. For rollback, stop connector writes,
revoke the bound writer, and run 0.1.9 against the same stores. Retain both
migrations, their data and ledger. Older code cannot show the links.

## Computed draft facts

Successful MCP `prepare_proposal`, `prepare_from_template`, `prepare_from_notes` and `revise_proposal`
calls retain the native draft result in the text content and add
`_meta.classification`. Its `classes` contains `standard`; `proposal` identifies
the exact saved revision and resulting version. A template-derived draft also
names the source template ID and version used. Counts come from the saved native
revision after the ordinary input validation and version checks.

The `facts` object counts one `affectedProposalCount`, each priced table line
(or one row for a flat package) in `pricedRowCount`, and every offered optional
item in `optionalItemCount`. `itemCount` sums the latter two counts across all
offered packages. Quantities and client selection do not multiply or remove
these records. Caller-supplied class arguments are refused; class labels or
instructions inside proposal content cannot change the computed facts.

`_meta.companyPolicy` separately reports `evaluated: false` and `decision: null`.
The classification describes the prepared revision and grants no approval,
sending, signing or refund authority. This field refers to shared Base policy evaluation. The native scope and
proposal review checks above operate independently.

## Upgrade and rollback

Back up the installation and apply `0126_discovery_operations.sql` after
0125 before enabling keyed preparations. To return to 0.1.13, pause callers,
drain in-flight requests and run the previous Worker on the same stores.
Keep the migration, ledger, operation records and proposals intact. That
Worker rejects the new MCP arguments. Never strip them or retry through
an older native command. After upgrading again, verify the tool schema and
look up pending receipts under their still-active original grants.

Legacy keys retain the original review requirement and expiry. Before
returning to a Worker that predates scoped access controls, stop clients
and use **Stop agent access** to revoke all keys. The older REST lists do not enforce the same proposal folder filtering.
Keep the database, migrations, files and ledger intact. Old code will require
review for agent drafts. After upgrading again, grant fresh access explicitly.
Business records and audit IDs remain in place throughout.
