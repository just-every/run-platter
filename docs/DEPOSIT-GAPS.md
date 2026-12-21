# Signed deposit discovery on the built Worker

Prepared 0.1.24 at `267adfd9f1b55ff616347d495777259e564f3f87`.
See [manager calls and field definitions](AGENT-ACCESS.md#find-signed-deposit-gaps).
This adds one optional view to the existing MCP read. No change to grants,
schema, stored business data, jobs or release status. Successful tool calls
continue to write the normal audit entry.

## Observations and new assertions

The tests exercise local Worker HTTP commands, verified buyer acceptance
and MCP calls. All people, mailboxes and ledger entries are synthetic. The
new journeys fail on outbound requests. Retained fixtures supply historical
conditions such as missing receipt history and pending refunds.

* The same `search_proposals` call with `{"status":"accepted"}` returned
  identical JSON before and after funding USD 600 of signed work with its
  USD 180 deposit. Passing the offer deadline kept the signed gap visible.
  The receipt alone left 18000 cents to apply. Full application removed the
  row. Returning USD 30 and then USD 150 reopened 3000 and 18000 cents.
* For USD 500 with USD 50 on a milestone, the remaining deposit, shortfall
  and balance were 12500, 7500 and 45000 cents. Applying another USD 60
  to the deposit and USD 40 to the milestone from one wire changed them to
  6500, 0 and 35000. Returning USD 10 from that wire produced null, 0 and
  36000 with `unattributed_return`. The comparison uses exact
  `read_settlements` calls as test evidence. Managers can scan in one call
  per page and inspect only exceptions.
* The tests compare settlement limits, application, cash and balances.
  Older offline history stays unknown. A pending return on a linked deposit
  leaves the credit comparison intact and requires review. A dispute also
  flags review. The projection omits private text even with private access.
* Paging binds the grant, owner filter, limit and visible ordered output.
  A new application without a balance change invalidated the page.
  Hidden receipts left both count and cursor unchanged. Reassigning folder
  access changed visibility. Accepted sales assignment is frozen. An early
  fixture tried to reassign it and hit the native freeze trigger (exit 1).
  The final test asserts that refusal and covers recorded and unrecorded
  owners. Expiry, revocation and loss of issuer authority end access.
  Restoring the owner role does not revive the old credential.
* Existing assertions remain intact. The ordinary list and exact settlement
  read each worked with their original single scope.

The server checks the sponsor and batches live authority, scoped cash,
accepted terms and allocations together. It groups by agreement and uses
the exact read's refund deduplication boundary. Paging limits response size.
Each page still processes all visible priced agreements and their evidence.
No production volume or remote D1 performance claim follows. A cursor
detects changes to the matching projection. Other writes can leave it valid.
It cannot reserve funds or hold a snapshot across requests.

## Undo on the same store

Follow the [isolation and reconciliation sequence](AGENT-ACCESS.md#upgrade-and-rollback).
Discard pages and restore the saved base
Worker and assets with the same bindings and stores. Keep the ledger,
credentials, revocations and audit. Run discovery again. The base rejects
the new argument with JSON-RPC -32602. Keep those callers paused. Use exact
settlement reads for selected IDs. No reset, migration reversal, reissue or
payment replay is needed.

The explicit undo journey creates and migrates one empty local store, then
signs and records the USD 500 milestone case on the base. It switches to the
candidate, back to the saved base, then to the candidate again. With the
same grant it compares accepted search, ordinary due queue and exact
settlement throughout. It checks identical proposal, acceptance, receipt,
allocation, refund, follow-up and mail rows and the same funding result on
both candidate starts. It closes each Worker before opening the next.

## Local verification

Mon Dec 21 07:23:41 UTC 2026

Node 22.20.0 came from `engines.node` and `.node-version`. The checkout had
no `.nvmrc` or `.tool-versions`. Corepack reported pnpm 10.12.4 as pinned.
The following commands ran from the checkout root with the supplied Linux
child reaper. The base build was saved before editing.

```sh
npm install --prefix "$HOME/.toolchain" --registry=https://registry.npmjs.org --no-audit --no-fund node@22.20.0
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack" npm_config_ignore_scripts=false
node -v
corepack pnpm@10.12.4 --version
~/reap corepack pnpm@10.12.4 install --frozen-lockfile
~/reap corepack pnpm@10.12.4 run build
mkdir -p ~/tmp
cp -r dist ~/base-dist
export TMPDIR=$HOME/tmp
~/reap node --test --test-name-pattern='exact receipt applications' tests/settlement-period.test.mjs

# Candidate
~/reap corepack pnpm@10.12.4 run typecheck
~/reap corepack pnpm@10.12.4 run build
~/reap node --test --test-concurrency=1 tests/deposit-gaps.test.mjs tests/followup-access.test.mjs tests/settlement-period.test.mjs tests/funded-cohort.test.mjs
~/reap node tests/deposit-gaps-undo.mjs "$HOME/base-dist"
~/reap node --test --test-name-pattern='^FOLLOW-002 MCP|^AI-003 MCP client' tests/platter.test.mjs
~/reap node --test tests/deposit-gaps.test.mjs
node src/base/contract-docs.mjs check
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git diff --check
git diff --cached --check
```

All commands in the block exited 0. The baseline exact case passed.
The candidate group passed 14/14 with zero skips, the selected MCP contract
cases passed 2/2 and the retained-store script passed. After adding private
grant, dispute and issuer changes to the second new case, the final direct
run passed 2/2. During development the earlier direct run of that file
exited 1 on the frozen assignment described above. The corrected case passed
with `~/reap node --test --test-name-pattern='funding pages' tests/deposit-gaps.test.mjs`
(exit 0). Source authoring reported brand literal advisories and the source
check verified 1118 files. No full suite, CI, provider or deployment checks.
