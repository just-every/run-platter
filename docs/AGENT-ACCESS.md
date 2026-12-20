# Agent access

Give an agent access to proposal context and draft preparation. You remain responsible for approving the exact offer, sending it and exporting its invoice.

## Create a key

1. Sign in to your installed Platter app as the owner.
2. Open **Agent access**.
3. Enter a **Key label**, such as Proposal assistant, and choose **Create key**.
4. Copy the once-shown key into your agent client's private configuration.

The key is shown only once, expires after 30 days and can be revoked immediately with **Revoke key**. Use a separate labelled key for each agent you want to manage independently. Keep keys out of source files, shared documents and shell history.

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

Open the prepared proposal in your browser and check its client, scope, prices and deposit. Follow [approve and send](PROPOSALS.md#approve-the-revision) to commit the offer.

Agent keys cannot approve or send proposals, manage access, erase clients, import clients, or export invoices. Browser members can also prepare drafts; owner actions retain the approval author, revision and time.

Keys are bound to the active owner and current account version. They do not travel in [backups](BACKUP-RESTORE.md). After a restore, create new keys for agents that still need access.

## MCP assistants (AI-003)

Configure a Streamable HTTP MCP connection to your installed origin at
`/api/platter/agent/mcp`, using the same private Bearer key created above.
The endpoint uses stateless JSON-RPC over HTTP POST and supports MCP protocol
versions `2025-03-26` and `2025-06-18`. Initialize with your client's information,
then list tools. Requests use `Content-Type: application/json` and
`Accept: application/json, text/event-stream`; subsequent requests carry the
negotiated `MCP-Protocol-Version` header. Responses are JSON; there is no SSE
subscription (GET returns 405). See the [MCP transport specification](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports).

| Tool | What it does |
| --- | --- |
| `search_proposals` | Searches title, scope and client, optionally by status; returns existing clients for drafting. |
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
analytics remain unavailable. Keys keep their existing draft-only authority, expiry,
owner binding and immediate revocation. No tool approves, sends, signs or refunds.

The owner opens **Agent access → Agent send requests**, follows the proposal link,
reviews the exact revision, then explicitly approves and sends it. Requesting alone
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
The key owner must have payment access, and the agent's current proposal folder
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

## Computed draft facts

Successful MCP `prepare_proposal`, `prepare_from_template` and `revise_proposal`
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
sending, signing or refund authority. Other action classes and company-policy
execution remain unfinished.
