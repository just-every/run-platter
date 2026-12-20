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
| `proposals.read` | Proposal and client context, templates, follow-ups, accepted renewal dates, engagement, first-send cohorts and booking lookup |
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
| `platter.followups.list` | Pages through [visible follow-ups due through today](#find-due-follow-ups-and-confirm-an-acceptance) or another period, optionally by sales owner ID. |
| `search_templates` | Finds built-in starters and the key owner's personal templates. |
| `prepare_from_template` | Prepares a draft from a selected template and version. |
| `read_proposal` | Reads the current visible offer without invitation credentials. Optionally require a matching revision and version. |
| `read_engagement` | Reads recorded mail outcome and acceptance; labels view and section analytics unavailable. Provider acceptance never means delivery or reading. |
| `read_agreement_renewals` | Lists [accepted renewal dates](#find-renewal-dates-after-acceptance), last covered days and dated reviews, including when notices are off. |
| `read_proposal_cohort` | Lists [proposals first sent in a UTC date range](#check-proposals-first-sent-last-month), their current decisions and agreed cents by currency. |
| `read_funded_proposal_cohort` | [Counts first sends with recorded money](#count-first-sends-with-recorded-money) through a cutoff and compares current balances. Requires both read grants. |
| `read_settlements` | Returns lifetime balances for visible priced agreements and optional [period cash totals](#check-recorded-cash-for-a-period) in cents by currency without client details. |
| `prepare_proposal` | Prepares one or more packages for an existing client. |
| `revise_proposal` | Saves a version-guarded draft revision, clearing previous approval. |
| `request_send` | Queues an exact draft/approved revision for the owner, without approval or mail. |

Tool argument schemas come from `tools/list`. Draft fields match the HTTP example
above, except MCP uses a number for `depositPercent` (for example `25`). Reading
analytics remain unavailable. For ordinary searches, pass `nextOffset` as
`offset` until null. Each page returns up to 100 proposals and 100 clients.
Results are live, so refresh if records change while paging.

### Use the public tool map

Start with [agent-surface.json](../agent-surface.json). Its `tools` array maps
the local bearer endpoint above. Each `name` is the exact string to use in
`tools/call`. The static resource `platter://registry` also documents held and
unavailable jobs. Use only names returned by `tools/list` for this grant,
even when a job and a tool share a name. Discovery gives no authority.

* One active agent key must contain **every** entry in `requiredScopes`.
  `scope` renders those names separated by spaces. Issue the individual
  entries together. For example, `read_funded_proposal_cohort` needs both
  `proposals.read` and `settlements.read` even to appear. Two keys cannot be
  combined for a call.
* Check `tools/list` with the intended key for the current inputs. Only the
  owner issues keys. An owner or staff session alone cannot use MCP. A tool
  can stay listed while a record disappears from the owner's delegated team
  or folder access. Settlement reads also require current payment access.
* `readOnly` concerns business state. Successful reads still leave audit
  entries. `classes` describes the local operation. A contact creates no
  account, and a review request makes no commitment. Draft results separately
  report [computed facts](#computed-draft-facts). No class grants approval.
* `capabilities` lists the core duties required together by Base. Read
  `capabilityStatus` and `authority` for their limits. This endpoint has no
  signed Business authentication, company-policy execution, Business Pause
  or general replay guarantee. Native Stop revokes local keys permanently.

#### From discovery to an outcome

In the disposable lab below, use a `proposals.read` key and the
[MCP headers](#mcp-assistants-ai-003). POST each line separately to
`/api/platter/agent/mcp`. Check for HTTP errors, JSON-RPC `error` and
`result.isError` before decoding a tool's `result.content[0].text` as JSON.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"platter-lab","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_proposals","arguments":{"status":"accepted"}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"read_proposal","arguments":{"id":"reissue","revision":2,"version":1}}}
```

Use the ID, revision and version from the same search row. Here `reissue`
is a previously accepted offer. A 409 means the offer changed. Rediscover
it with the guards intact. Hidden and unknown IDs both give 404. For
open work, [page the due queue](#reproduce-a-missed-case-locally) and use
its three fields the same way.

Read `acceptance` to confirm the selected offer and currency. To check
recorded receipts, initialize and list again with a separate
`settlements.read` key. Confirm the schema advertises `id` and `receivedTo`.

```json
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"read_settlements","arguments":{"id":"reissue","receivedTo":"2024-03-31"}}}
```

Match the returned agreement ID, revision, currency and total. Here
`period.totals[0].netReceivedCents` is 5000 USD cents. The lifetime net is
zero after two April returns. A permitted person can compare that row with
`GET /api/platter/pipeline?view=recorded-revenue&receivedTo=2024-03-31`.
Neither acceptance nor recorded cash verifies bank settlement.

**For a new draft**, the map's `draft` and `revision` steps use
`proposals.write`. Inspect the result with `proposals.read`. Only if the
owner granted `requests.write`, call `request_send` with that exact ID and
revision. Repeating an active request under the same key returns one pending
request. The lab's `outcome` step reads `read_engagement` with
`proposals.read` and finds a draft with no delivery or acceptance. Review
resolution belongs to the owner. Approval and sending need separate native
authority, signing belongs to the signer, and payment actions need their own
authority. No MCP tool performs any of those acts.

#### Reproduce the map and journey

From the source root with the pinned Node runtime and frozen dependencies,
run the following. The first command checks the generated bytes as well as
the contract documents. After editing [product metadata](../src/platter/agent-registry.ts),
use `node scripts/contract-docs.mjs write` to regenerate both.

```sh
node scripts/contract-docs.mjs check
corepack pnpm@10.12.4 run build:app
corepack pnpm@10.12.4 run typecheck
node --test tests/agent-surface.test.mjs
```

The test uses temporary stores with outbound requests blocked. It resolves
`$from` pointers in prior decoded results and executes the map's `journey`
under narrow grants. The writes include a contact, three independent drafts,
a revision and an owner-review request. Use this journey only in the lab.
Its notes draft runs once without a retry key. For recoverable submissions
[save a fresh operation key before writing](#recover-a-catalog-draft-after-a-lost-response).

The pinned Base `rer check` requires seed-prefixed names. It rejects the
15 unprefixed wire names. Only `platter.followups.list` has the prefix.
Do not invent aliases. Full Base conformance remains held.

**Retained-store undo.** Pause clients and retries, revoke temporary grants
and revert the metadata and map on the same stores and bindings. No migration
or reset is needed. Keep the ledger, operations, revocations, approvals,
requests, revisions, signatures, payment history and audit. Reconcile
uncertain writes with the owner, discard cursors and rediscover before
resuming. A rollback cannot cancel a pending request or revive a key.

### Send one fixed-price service

Use `prepare_proposal` with **one package** when the service and price are
known. One required discovery line by itself still produces two choices.
Equal prices leave the buyer with two different option IDs.

#### Prepare the offer

Work on the seller's installation. Confirm the owner, sending mailbox and
existing client ID against the intended client and recipient. For a local
fixture the owner can use `client.save` with
`{"name":"Example Buyer","email":"buyer@example.test"}` and `catalog.save`
with `{"sku":"CONSULT","name":"Consultation","unit":"hour","unitPrice":"100.00"}`.
Use an isolated store with intercepted mail for exercises.

With `catalog.read`, call `read_catalog` with `{}`. Check USD and exactly one
matching CONSULT with unit hour, recurrence `one-off` and `unitCents: 10000`.
Keep the item’s `version` for comparison. Use a `proposals.write` grant with
required review. This is the whole MCP call for a known price and client.

```json
{
  "jsonrpc":"2.0","id":1,"method":"tools/call",
  "params":{"name":"prepare_proposal","arguments":{
    "clientId":"<client-id>","title":"Consultation",
    "scope":"One 60-minute consultation. Written report excluded.",
    "depositPercent":25,
    "packages":[{"id":"one","label":"CONSULT","price":"100.00"}]
  }}
}
```

Save the returned proposal ID, revision and version. On an uncertain result,
reconcile before retrying. A second prepare can create another draft.
The package label identifies the quoted service to the buyer. It does not
enforce a live catalog price. Recheck the catalog and any workspace terms,
tax, expiry or payment settings before approval. This example puts the
service conditions in scope and requests a USD 25 deposit within the USD 100.

**If starting from notes**, use `prepare_from_notes` with `discovery.write`
and save a fresh `operationKey` with the exact inputs before submitting.
Replace the example key below. If the response is lost, use
[receipt recovery](#recover-a-catalog-draft-after-a-lost-response) with that
key and the same credential. Recovery returns the original draft receipt,
even after revision.

```json
{"discoveryClientId":"<client-id>","discoveryTitle":"Consultation","discoveryDeposit":25,"discoveryNotes":"[01:02] Requirement: 1 x CONSULT","operationKey":"example-op-2"}
```

Resolve unmatched requests first. Here revision 1 has Core scope and
Expanded scope at 10000 cents each. Keep that proposal ID. With `proposals.write`, call `revise_proposal`
with the same arguments as the single-package preparation above **plus**
these fields, using the current version. Supply the replacement tables
explicitly so no old lines carry over.

```json
{
  "id":"<proposal-id>","version":1,
  "pricingTables":[{"optionId":"one","name":"Catalog items","lines":[
    {"name":"Consultation","quantity":"1","unit":"hour","unitPrice":"100.00"}
  ]}]
}
```

#### Approve and send separately

Call `read_proposal` with `{"id":"<proposal-id>"}` using `proposals.read`.
Match `client_id`, title, scope, revision, currency, `deposit_bps` 2500 and
one option `one` labeled CONSULT at 10000 cents with no extras. Check the
hour line if using notes. An agent can request review using `request_send`
with ID and revision if granted `requests.write`.

The human approver checks the current revision and follows all approval
steps. The sender then checks approval, recipient and exact wording. These
are separate owner-session POST bodies for `/api/platter/command` in the
direct, single-approver example. Read the current version again after
approval. A revision changes the offer and clears approval.

```json
{"name":"proposal.approve","input":{"id":"<proposal-id>","revision":1,"version":1}}
```

```json
{"name":"proposal.send","input":{"id":"<proposal-id>","version":2,"mailSubject":"Consultation — revision 1","mailMessage":"Example Studio to Example Buyer. CONSULT x 1, USD 100.00, deposit USD 25.00. One 60-minute consultation. Written report excluded."}}
```

The notes example approved revision 2 at version 2 and sent at version 3
with revision 2 in the subject. Always use live values. On 409 reread and
reconcile. An exact replay of approval or send with the old version also
returns 409. Do not resend. Approval covers the revision. The sender
must independently check the free text against it. Platter appends the
private invitation to that text. Omitting both mail fields sends the title,
review instructions and link without the price for this example.

Compare the owner's invitation history on that proposal and revision
(actor, recipient, subject and message) to the local intercept's From, To,
subject and exact text. Keep the send response, private link, verification
code and session out of agent data and logs. History proves queueing.
The intercept proves the payload submitted locally. Neither proves inbox
delivery or reading.

#### Check the buyer's decision

The buyer opens the invitation, reviews the scope and amounts and verifies
the recipient mailbox. Check the one available option and selected total
and deposit. Only the buyer chooses whether to enter a name and consent
to acceptance, decline with a reason, or leave the offer open.
The verified buyer page and its data use the private invitation context.
Compare the displayed revision, terms, option and amounts there. The
acceptance form relies on that context, without a separate revision input.
Decline checks the submitted revision and rejects a mismatch with 409.

| Buyer action | Scoped readback for this proposal |
| --- | --- |
| Wait, even after verification | `status: sent`, no acceptance. Mail acceptance is a separate event. |
| Decline | `pipelineStatus: declined`, `status: withdrawn`. The closed page returns 410, including on replay. |
| Accept | `status: accepted`. Match `acceptance.revision`, `optionId: one`, USD, `totalCents: 10000`, `depositCents: 2500` and `acceptedAt`. Repeating acceptance returns the same decision. |

Use a separate `settlements.read` grant for `read_settlements` with the
same ID. Match the agreement by ID, revision, acceptance time, currency
and amounts. With no payment there are no receipts, zero net received,
10000 cents outstanding and 2500 cents deposit shortfall. A 404 before
acceptance or after decline is also possible for an inaccessible record.
Check visibility and proposal status separately. Recorded balances cannot
confirm processor cash or bank settlement.

Run `node --test tests/single-offer.test.mjs` after `pnpm run build:app`
to reproduce with temporary stores. For a retained store revoke the grant
or use Stop, resolve open requests separately and have the seller withdraw
any unwanted unsigned offer. Keep accepted agreements and audit history.
Reverting this guide and test requires no store changes.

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

Start with `platter.followups.list` and `{"period":"due"}` under
`proposals.read`. This includes **overdue and today**. A today-only search
misses earlier work. No proposal ID is needed. The tool lists work for the
grant's current visibility. An owner-bound agent grant does not impersonate
a signed-in manager. Filtering by sales owner cannot grant team or folder access.

* Read each row's `dueDate`, `ownerToday`, `timeZone` and `period` together.
  The top-level `today` uses the key owner's zone. An owner without a personal
  zone uses the installation zone. A saved date has `scheduled: true`. Other
  dates use the proposal's creation day in its sales owner's zone.
* Omit `period` for all open work, or use `overdue`, `today` or `upcoming`
  separately. Add `owner` with a returned `ownerId`, or `unrecorded` for
  unassigned work. Use the returned order. Within a date a bounce comes
  before a waiting question, then approaching expiry, renewal review and
  unavailable engagement. A question may have an answer awaiting acknowledgement.
  Agents have no reading evidence, even when staff have enabled tracking.
  No reason establishes delivery, reading or intent.
* **Upgrading from 0.1.19?** Remove any reliance on the free-text `action`
  field. Even `{}` now returns only the first page. A client that drops a
  continuation silently misses work beyond that page.
* The default page has up to 50 rows. Choose `limit` from 1 to 100.
  Pass `nextCursor` back as `cursor` under the same grant, filters and limit
  until null. On tool error 409 discard all pages and restart without a cursor.
  A changed visible result or local day can invalidate a page. Private notes
  are outside this comparison. Refresh before relying on a completed list.
* `count` and `totals` cover the whole filtered queue on **every** page.
  Count actions once. Keep currencies separate. These are pipeline estimates.
  Acceptance ends the sales action. Distinguish multiple stored reviews for
  one agreement by `termEnd`. For dates without reviews use
  [read_agreement_renewals](#find-renewal-dates-after-acceptance).
* Inspect one offer with `read_proposal` using the row's `id`, `revision` and
  `version`. This separate proposal read can contain client details.
  A changed revision or version gives 409. An unknown or hidden ID gives 404.
  Rediscover in both cases. An ID alone still reads the latest visible offer.
  A withdrawn proposal may remain readable as history after it leaves the queue.
  Only staff manage the work. Completion can leave a question or bounce correction open.

### Reproduce a missed case locally

With frozen dependencies, run these commands in the checkout. The test creates
and removes an isolated store. It uses the local auth outbox for sign-in and
runs the product calls on the built Worker with outbound traffic blocked.

```sh
corepack pnpm@10.12.4 run build:app
node --test --test-name-pattern='manager finds' tests/followup-agent.test.mjs
```

The fixture clock is 2096-03-10 09:59:59.999 UTC. In Honolulu it is March 9.
The manager and seller share a team. The seller dismissed revision 1 of
`earlier` and prepared revision 2. As the manager, compare the ordered rows
in `GET /api/platter/followups`. In the lab's privately configured MCP client
POST each line to `/api/platter/agent/mcp` with the [MCP headers](#mcp-assistants-ai-003).
Parse each tool response's `result.content[0].text` as JSON.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"followup-lab","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"platter.followups.list","arguments":{"period":"today"}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"platter.followups.list","arguments":{"period":"due","limit":1}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"platter.followups.list","arguments":{"period":"due","limit":1,"cursor":"<nextCursor from call 4>"}}}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"read_proposal","arguments":{"id":"earlier","revision":2,"version":2}}}
```

Call 3 finds only `today`. Call 4 counts two actions worth 104000 USD cents
in total. Its first row is due March 8 with reason `question`. Substitute
its continuation in call 5 to get March 9's scheduled action. Call 6 shows the negotiated
revision 2 alongside `sentRevision: 1`. Match the manager's proposal before
staff act. In this fixture only, the **seller session** posts this JSON to
`/api/platter/command` with the installation Origin.

```json
{"name":"followup.complete","input":{"id":"earlier","action":"Private staff log"}}
```

Replay call 5 and expect 409. Repeat call 4 without a cursor. Only `today`
remains, and the question is still in the seller's inbox. At Honolulu midnight
`today` becomes overdue and `later` becomes due.

**Retained-store undo.** No migration from 0.1.19. Back up before upgrading. To undo, pause callers and retries, retire held calls through owner review, revoke temporary or overly broad grants, drain writes, freeze and back up the stores. Run signed 0.1.19 on the same stores and bindings. Keep the ledger through 0126, operations and their keys, grants, revocations, decisions, revisions, signatures, delivery history, receipts, returns and audit. Reconcile uncertain outcomes against history. Never resend.

Discard cursors and check `tools/list` before resuming. Keep affected callers paused on 0.1.19. Its unpaged queue can return saved action text and miss waiting questions. It lacks `due` and cannot enforce revision or version guards. Never strip those guards to retry.

For accepted quotes, search with `search_proposals` and `{"status":"accepted"}`
and inspect a visible proposal by ID. Check `acceptance.optionId`, `totalCents`,
`currency` and `depositCents`. The owner can export the deposit invoice and
see its ID under `invoice`. Neither acceptance nor export proves payment.
Check **Recorded revenue** separately.

## Find renewal dates after acceptance

A signature closes the ordinary sales action. Use `read_agreement_renewals`
with the existing `proposals.read` grant to find accepted terms even if
renewal notices were always off. Both `renewalFrom` and `renewalTo` are
required. Use real calendar dates in `YYYY-MM-DD` form, earliest first.
Both days count. Platter compares the recorded renewal day directly,
without converting it to the reader's time zone.

Send each line separately by POST to `/api/platter/agent/mcp` with the
[MCP headers](#mcp-assistants-ai-003). Keep the existing credential in the
client's private configuration. After initialization use the negotiated
protocol version. Read the JSON in `result.content[0].text` for each tool call.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"renewal-lab","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"platter.followups.list","arguments":{}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"read_agreement_renewals","arguments":{"renewalFrom":"2096-02-29","renewalTo":"2096-03-01"}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"read_agreement_renewals","arguments":{"renewalFrom":"2096-02-29","renewalTo":"2096-02-29"}}}
```

* **Count agreements** with `counts.agreements`. Each row identifies one
  visible proposal, its accepted `revision` and the chosen `optionId`.
  Rows sort by earliest matching day, then ID.
* **Count dates** with `counts.terms`. Each agreement contributes one
  term per distinct `renewsOn` in the window. `termEnd` is its last covered
  day, one calendar day earlier. `recurrences` lists each distinct start,
  interval and installment count behind that date. Lines and optional
  quantities cannot multiply the count.
* **Check the review** in each term's `followup`. An exact agreement and
  date pair can show `open` or `closed` with its original `dueDate`.
  `not_recorded` means no matching review was found. `ambiguous` means
  the stored review could not be reliably matched or dated. Check with
  the owner. Platter has no verified link to a successor proposal, so
  `renewalProposal` is `unknown`. A closed review proves no renewal,
  churn, collection or payment outcome.
* **Inspect `unresolved` separately.** These are visible evidence gaps
  across all dates. A missing current acceptance, invalid snapshot or
  conflicting selection cannot establish a date. `no_recurring_evidence`
  can include a one-off price or incomplete legacy data. `invalid_term`
  flags a missing, invalid or inconsistent fee date or recurrence.
  Other valid terms on that agreement still count. Never add these IDs to
  the totals. Signature-only documents have no priced terms.

### Reproduce the renewal read locally

With the pinned runtime and frozen dependencies, run
`corepack pnpm@10.12.4 run build:app` and
`node --test tests/agreement-renewals.test.mjs`. The lab uses a temporary
store, development outbox and blocked outbound requests. It verifies a local
signer, accepts the selected package twice, then changes the source template.
The accepted ID disappears from the sales queue. For that agreement the
first date call above returns one agreement and two terms.

| Last covered day | Renewal day | Selected evidence |
| --- | --- | --- |
| 2096-02-28 | 2096-02-29 | Two identical monthly lines and a weekly line |
| 2096-02-29 | 2096-03-01 | One selected annual extra with quantity three |

The one-day call includes only the first row. Extending the range through
March 31 adds one more term on that same agreement. The unchosen package,
omitted extra and later template dates never appear. Compare the dates as
the owner in `GET /api/platter/state` under `renewalNotices.terms` and the
open work in `GET /api/platter/followups`. The separate review test uses
retained synthetic review rows and closes one through the owner's command.

The lab compares business records before and after nine reads, including
the frozen agreement and schedule, proposal versions, review rows, notice
settings, grants, runs, requests, mail and outbox counts. No notice runs
or renewal actions appear. The normal audit entry remains for each read.
As the owner check `GET /api/platter/audit?action=mcp.read_agreement_renewals`.
Restricted folders also remove dates, review evidence and unresolved IDs.
Expiry, revocation and Stop end discovery and calls.

**Undo on retained stores.** Pause callers and retries, drain in-flight
requests and restore the previous Worker on the same stores and bindings.
Keep migrations, ledger, business records, audit entries, scopes, expiry,
revocations and owner settings intact. No backfill or compensating action is
needed. Check `tools/list` and keep renewal calls paused while the tool is
absent. An unknown tool gives no evidence about upcoming terms.

## Check proposals first sent last month

Use `read_proposal_cohort` with `proposals.read`. Choose the first and last
calendar dates of the month **in UTC**. For example, in March 2024 use the
following request after [MCP initialization](#mcp-assistants-ai-003).

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_proposal_cohort","arguments":{"firstSentFrom":"2024-02-01","firstSentTo":"2024-02-29"}}}
```

Parse `result.content[0].text` as JSON. Both dates are required and inclusive.
Dates must be real, ordered `YYYY-MM-DD` values. Timestamps, local date formats,
relative dates and extra parameters give JSON-RPC error `-32602`.

* **When sent.** `period.startAt` is inclusive and `period.endBefore` is the
  midnight after the final day, excluded. All timestamps are epoch milliseconds.
  Each proposal ID appears once, by its first recorded `proposal.sent`
  transition across all revisions. `firstSend` gives the event ID, revision
  and exact time. `invitationsQueued` counts retained invitation messages
  across recipients and retries. Rehearsals, queue entries, mail provider
  acceptance and fresh links cannot establish the first send. Platter's
  sent state proves neither inbox delivery nor reading.
* **What happened next.** `observedAt` is the installation clock at the read.
  `rows` and `counts` show the live offer at that observation, including
  decisions **after** the month. A pending revision leaves the previous
  offer in force or withdrawn until reissue. An unsigned offer is `open`,
  `expired` at its deadline or `withdrawn`. A withdrawal alone establishes
  no loss. Check `recordedOutcome` for an explicit decision. A recorded
  win alone cannot establish a signature.
* **How much.** Check `acceptance.revision`, `acceptedAt`, `optionId`,
  `currency` and `totalCents`. `acceptedTotals` adds the saved agreed cents
  per currency, without conversion. Signatures on unpriced documents count
  toward `accepted` and `unpricedAcceptedCount` with a null amount. An
  accepted status without a matching agreement by `observedAt` is
  `unknown`. This tool gives no payment evidence.
* **Gaps.** `undated` lists visible sent or accepted IDs whose first send
  event is missing or whose retained history cannot establish the first
  revision. Its count is independent of the window. Exclude these IDs from
  dated totals and report the gap. Never date them by creation, expiry,
  mail or acceptance. A repeat read checks current visibility and outcomes
  again. It cannot reconstruct the pipeline as it stood at month end.

Use a returned ID with `read_proposal` for the title or `read_engagement`
for the recorded mail and acceptance facts. Ordinary `search_proposals`
pages describe current status and can include an unsent revision.

### Reproduce the February example

With the pinned toolchain and frozen dependencies, run
`corepack pnpm@10.12.4 run build:app` and
`node --test tests/proposal-cohort.test.mjs`. This runs the requests in
temporary local installations with outbound traffic blocked. The following
are separate MCP POST bodies for the synthetic history in the test.

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read_proposal_cohort","arguments":{"firstSentFrom":"2024-02-29","firstSentTo":"2024-02-29"}}}
```

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"read_engagement","arguments":{"id":"last"}}}
```

```json
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"search_proposals","arguments":{"status":"accepted"}}}
```

Compare request 1 with the owner's `GET /api/platter/pipeline` by ID.
The native pipeline includes other months and estimates unsigned value.
The lab advances the installation clock to 2099-01-01 00:00 UTC to check
expiry exactly at the deadline. Request 4 finds seven current accepted
statuses. One belongs to January, one lacks a send date and one lacks an
agreement, leaving four February acceptances.

| February result | IDs | Hand check |
| --- | --- | --- |
| Open | `last` | Sent at 23:59:59.999 UTC on leap day. The day-only query returns just this row. Mail says accepted and the agreement is null. |
| Accepted, priced | `late`, `second`, `aud` | USD 125.25 + 99.99 = 225.24 and AUD 70.01. The first send for `late` is at February 1 midnight. Revision 2 is sent and accepted in March. |
| Accepted, unpriced | `unpriced` | One signature without a monetary total. |
| Withdrawn | `withdrawn`, `override`, `decline` | One plain withdrawal, one explicit won override and one decline. |
| Expired or unknown | `expired`, `missing-decision` | One at the observed deadline and one missing its agreement. |
| Outside | `outside`, `march` | January first send with February reissue, and March midnight. |
| Undated | `legacy`, `partial` | Missing transition and only a later revision retained. |

That gives 1 + 4 + 3 + 1 + 1 = **10 proposals**. Restricting `late`, `aud`,
`legacy`, `last`, `unpriced` and `override` to a team outside the grant
leaves **5 proposals**, one USD 99.99 agreement and one undated ID.
Adding the sponsor to that team restores the original result. In a separate
local Worker journey, three queued invitations and two sent revisions produce one
agreement for USD 2,000.00 + 4 × 75.25 = 2,301.00, even on acceptance retry.

**Rollback on a retained store.** Stop cohort callers and restore the prior
Worker against the same store. No migration or backfill is needed. Keep the
audit entries, existing grants, revocations and business records. Revoke
any temporary reader through Agent access. A rollback requires no resend,
approval, signature or payment action.

## Count first sends with recorded money

Use `read_funded_proposal_cohort` to ask how many proposals first sent in
February had a priced acceptance and recorded money by March 31. Use one
agent grant with **both** `proposals.read` and `settlements.read`. The owner
can issue a dedicated reader through [Agent access](#create-a-key). The
equivalent owner-session POST to `/api/platter/command` uses this body.

```json
{"name":"agent.create","input":{"label":"Local cohort reconciliation","scopes":["proposals.read","settlements.read"]}}
```

Use the [MCP connection](#mcp-assistants-ai-003) and check `tools/list` after
initialization. A proposal-only reader can still check first sends. A
settlement-only reader can still check receipts. Neither can list or run the
joined tool. The key owner needs current payment access. Current team folder
restrictions apply even if the owner sees more in the native pipeline.

Send this JSON-RPC body to `POST /api/platter/agent/mcp`.

```json
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"read_funded_proposal_cohort","arguments":{"firstSentFrom":"2024-02-01","firstSentTo":"2024-02-29","cutoff":"2024-03-31"}}}
```

All three dates are required, inclusive and in UTC. Use real `YYYY-MM-DD`
dates with `firstSentFrom` ≤ `firstSentTo` ≤ `cutoff`. Invalid dates,
timestamps and extra arguments return `-32602`. Read the JSON in
`result.content[0].text`.

1. **Start with `current.counts.proposals`.** Each visible proposal belongs
   to its first recorded send, even after correction and reissue. Check
   `undated.rows` for incomplete send history outside this denominator.
2. **Read `throughCutoff.counts`.** `pricedAccepted` counts agreements
   signed by the end of the cutoff day. `unpricedAccepted` counts signatures
   without a price. Only priced acceptances can have `funding`.
   `withReceipt` counts each agreement with a dated positive receipt once,
   even if the money was returned. `positiveNet` counts those with a
   positive balance after dated confirmed returns. `fullyReturned` means
   positive gross and zero net. `partiallyReturned` means a confirmed
   return and positive net. These are balances of the included entries.
3. **Reconcile by ID and currency.** Each `totals` row gives agreed
   `totalCents`, `receivedCents`, `refundedCents` and `netReceivedCents`.
   Keep currencies separate. In `rows`, compare `firstSend` with
   `acceptance.revision` and `acceptedByCutoff`. A later agreement has
   `funding.throughCutoff: null` even with a backdated receipt. Check
   `funding.receipts` for receipt IDs, amounts, effective dates and returns.
   `firstDatedReceipt` is the earliest known positive receipt across all
   dates, including later ones. Same-day ties use the lowest ID. An undated
   receipt can make the actual first day unknowable.
4. **Check what changed.** `currentStatus` and `current` are live. Current
   balances include all retained receipts and confirmed returns, even
   undated ones. Check `undatedReceivedCents` and `undatedRefundedCents`.
   A dated return still counts on its own day when the receipt date is
   missing, so reconstructed net can be negative. `uncertainRefundCents`
   includes pending, reserved and duplicate confirmations under review.
   `disputeCents` adds the face amounts of current dispute records,
   including closed cases. Check each status. Neither review amount reduces
   net. These flags can overlap a positive balance.

`observedAt` is the installation clock in epoch milliseconds.
`cutoffComplete` is false while the requested day is still open or in the
future. `datedThrough` stops at the observed UTC day. The reconstruction
uses `acceptedAt`, `receivedOn` and confirmed `refundedOn`. A receipt dated
before acceptance can count once both facts qualify. The dates alone
cannot establish the order in which decisions were made. Receipt
`recordedAt` and refund `completedAt` show local entry or response times.
Later entries and corrections can change the answer for a past cutoff.
Platter cannot recover what was known then or the earlier dispute state.
This read makes no claim about cause, bank settlement, invoicing, earned
revenue or independent verification of money.

### Reproduce the joined report locally

With the pinned runtime and frozen dependencies, run
`corepack pnpm@10.12.4 run build:app` and
`node --test tests/funded-cohort.test.mjs`. The test uses a temporary
installation with outbound traffic blocked. It runs the call above, compares
the first-send and settlement reads and checks the same IDs in the owner's
`GET /api/platter/pipeline?view=recorded-revenue&receivedTo=2024-03-31`.
For one agreement, compare lifetime and dated cash with this MCP call.

```json
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"read_settlements","arguments":{"id":"reissue","receivedTo":"2024-03-31"}}}
```

Run the joined read again with the cutoff one day later.

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"read_funded_proposal_cohort","arguments":{"firstSentFrom":"2024-02-01","firstSentTo":"2024-02-29","cutoff":"2024-04-01"}}}
```

Eight proposals first went out in February. One additional ID, `legacy`,
lacks a first-send date. The current eight include `open`, `unpriced` and
six priced acceptances. The original fixture gives these distinct counts.

| Observation | Priced | With receipt | Positive net | USD net cents | AUD net cents |
| --- | ---: | ---: | ---: | ---: | ---: |
| Through March 31 | 5 | 3 | 3 | 8150 | 3000 |
| Through April 1 | 6 | 5 | 4 | 7650 | 3000 |
| Current lifetime | 6 | 6 | 5 | 9350 | 3000 |

* `reissue` has two receipts on revision 2 totalling 5000 USD cents.
  Both came back April 1. `partial` retains 3500 − 500 = 3000 AUD cents.
* `review` has 4000 − 600 = 3400 dated USD cents. A further 300 confirmed
  return has no date. Check 1100 uncertain and 800 in dispute records.
  `no-date` contributes a dated return of 250 against an undated 2000.
* On April 1, `later` qualifies with 2000 and `late-receipt` adds 2500.
  In a separate repeat-read test a newly entered March 31 receipt of 1234
  moves March's receipt count from three to four and USD net to 9384.

**Undo on a retained store.** Pause joined callers, revoke any temporary
grant and restore the preceding Worker on the same store. Keep the data,
audit history, access decisions and migrations. No backfill or business
action is needed. Check discovery before resuming joined calls.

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

### Check recorded cash for a period

For March, send this [MCP request](#mcp-assistants-ai-003) with a
`settlements.read` grant. Add `id` to check just one agreement.

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read_settlements","arguments":{"receivedFrom":"2024-03-01","receivedTo":"2024-03-31"}}}
```

Use calendar dates in `YYYY-MM-DD` form. Both endpoints count. Omit either
bound for an open end, shown as `null` in the response. Invalid dates, blank
strings and reversed ranges give JSON-RPC error `-32602`. Omit both bounds
for the original response without a `period`.

Read **`period.totals`** for the answer. Each visible currency has its own
row, even with zero activity. Use cents throughout and keep currencies separate.
The top-level `agreements` and `totals` always cover all time, including
undated receipts and confirmed refunds. The range never changes outstanding
balances, deposit shortfalls or overpayments.

| Field in a period row | How to interpret it |
| --- | --- |
| `receivedCents` | Receipts dated in the range. A deposit request or exported invoice contributes zero. |
| `refundedCents` | Confirmed returns dated in the range, even for an earlier or undated receipt. |
| `netReceivedCents` | Receipts minus confirmed returns. A refund-only month can be negative. |
| `uncertainRefundCents` | Zero for a bounded range because unresolved returns have no confirmed date. |
| `undated` | Amounts excluded from the range across the same visible agreements. Check `receivedCents`, `refundedCents` and `uncertainRefundCents` here before drawing conclusions. |

A null event date means unknown. Never assign an undated amount to a month
based on when someone entered it. If two confirmations carry the same Stripe
refund ID, only the first reduces cash. The duplicate stays under review
alongside other unresolved amounts in `undated.uncertainRefundCents`.
Stripe dates use the recorded charge or refund creation timestamp in UTC.
This read cannot verify bank or processor settlement, contact a provider,
export an invoice or change a payment. Successful reads retain the usual audit entry.

To compare, open **Recorded revenue** as a permitted person. Leave booking
dates empty and use the same receipt dates. The equivalent signed-in request is
`GET /api/platter/pipeline?view=recorded-revenue&receivedFrom=2024-03-01&receivedTo=2024-03-31`.
Compare cash for the same proposal IDs and currency. An owner may see more
than the agent. Folder changes apply on every read, including to undated
amounts. An inaccessible ID gives the same 404 as an unknown agreement.

After building the app, run `node --test tests/settlement-period.test.mjs`
to reproduce the comparison on temporary synthetic records. In March the
USD row has 0 received, 1700 refunded and −1700 net. Its undated amounts
are 2500 received, 300 confirmed refunds and 1900 under review or pending.
The USD lifetime net stays 16000. AUD has zero March activity and 8000
lifetime net.

For rollback, pause period requests and run the preceding Worker against the
same stores. Keep the data, migrations, grants and audit history. No data
conversion is needed. That Worker rejects date arguments. Never substitute
an all-time result for a period. Check `tools/list` before resuming date queries.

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
