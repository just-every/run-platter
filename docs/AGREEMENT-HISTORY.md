# Closed agreement questions on the built Worker

Mon Dec 21 07:44:03 UTC 2026

This candidate adds the private history read from
`1c539e11f0ae8dbc4875366a69489fdc7f3f1580` relative to
`f3172b79422d81aeefdc2fed535bfbcb3ea6a5b5` to the funding build
`3d2e4d821b8a7a079ba427fc74f4ec73157add11`. No grant, migration,
release or write path changed. FOLLOW-004 remains partial.

## One agreement, three reads

The combined FOLLOW-004 / REPORT-004 test in
`tests/agreement-questions.test.mjs` uses the native buyer page and MCP.
The assigned owner's agent has proposal, private follow-up and settlement
read access. A buyer signs for USD 500 and asks how to pay. The owner
records a synthetic USD 50 wire and applies it to a milestone. After the
offer deadline the buyer asks about the remaining deposit.

1. Pass the current proposal ID, revision and version to
   [read_proposal with closedQuestions](AGENT-ACCESS.md#reconcile-closed-payment-questions).
   Only the first question appears. The response has no stamp or receipt
   detail. Its count is one.
2. Use [the due queue and stamped read](AGENT-ACCESS.md#inspect-a-due-question-privately).
   Only the new question is open. A separate agent with reply authority
   gets 409 with the old stamp and also with a fresh stamp and the old ID.
3. Use [depositGaps](AGENT-ACCESS.md#find-signed-deposit-gaps) on
   `platter.followups.list`. Match the ID, revision, owner and acceptance.
   The remaining deposit is 12500 cents because the application went to the
   milestone. Recorded credit reduces the deposit shortfall to 7500 cents
   and the agreement balance to 45000 cents.

The test compares both pages including counts and cursors before and after
each ask. Within each grant, funding pages stay identical across the ask even when
the grant includes private access. Ordinary
sales follow-ups, search, proposal and exact settlement reads stay identical
across each ask. Settlement alone reads exact evidence. Proposal plus
settlement reads gaps and cannot see history. Proposal plus private access
reads history and cannot see gaps. Discovery and direct calls check both
pairs independently.

## Other assertions and limits

Five history tests cover changes to receipt, allocation and refund evidence,
full payment, returns without reopening, replies, acknowledgements, clock
ties, changed pages, erased questions and missing evidence. They check
discovery and direct calls, invalid combinations, folder loss, another
assignee, expired and revoked authority, owner changes and Stop. Signed
assignments are frozen. The funding test checks the freeze and live team
loss. Tracking erasure preserves retained questions. The signed client
cannot be erased. Existing side-effect comparisons now include watchers
and their authority.

The private read rechecks visibility and assignment in a scoped D1 batch.
Paging limits returned text. Each request still compares retained 0129
evidence for qualifying questions on that agreement. The cursor checks
the discussion marker and receipt evidence again. It reserves no snapshot.
Normal MCP audit continues. Tests used synthetic local data and network
fakes at the test edge. No production load, browser layout, archive import,
live providers, dispatch, remote infrastructure, full suite or CI checks.

## Retained-store undo

Follow the [isolation and reconciliation sequence](AGENT-ACCESS.md#upgrade-and-rollback).
Inspect deliveries and resolve native holds before retiring any grant.
Keep imports, watchers, dispatch and retries frozen outside the Worker. Restore the retained 0.1.24 Worker and assets
with the same bindings and stores, keeping 0129, evidence, erasures,
credentials, revocations and audit. Disable both optional arguments and
rediscover tools. Verify buyer history, due detail, ordinary search, exact
settlements and stopped access before resuming. Never replay money entries,
answers or deliveries.

`tests/deposit-gaps-undo.mjs` creates one store per starting build and
switches each between release and candidate without remigration. Both
show both questions to the buyer and only the fresh one in due detail.
The release rejects both new arguments with JSON-RPC -32602. The candidate
recovers the closed question and the same gap on repeated starts. Selected
business, authority, evidence and outbound tables remain identical across
reads. Both builds refuse both stopped grants with HTTP 401.

## Local commands and results

From the checkout root, using the supplied Linux reaper. All commands below
exited 0. Node and pnpm matched the pins. The retained build used the
0.1.24 release commit, the parent of the funding base. The baseline
pattern exercised the exact receipt case. The candidate groups passed
16, 25, 4 and 2 tests respectively with zero skips. Both retained-store
directions passed. The combined case also passed separately before and
after adding ordinary queue pagination. The final discovery and denial
assertions passed in the combined case and the agreement group. Vite reported dynamic import
warnings. Source authoring reported branding advisories. Contract generation updated ACCEPTANCE.md and left docs/CLAIMS.md
unchanged.

```sh
date -u
mkdir -p ~/tmp
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack" npm_config_ignore_scripts=false TMPDIR="$HOME/tmp"
npm install --prefix "$HOME/.toolchain" --registry=https://registry.npmjs.org --no-audit --no-fund node@22.20.0
node -v
corepack pnpm@10.12.4 --version
~/reap corepack pnpm@10.12.4 install --frozen-lockfile
# Before editing, at the funding base
git worktree add --detach ~/retained HEAD^
cd ~/retained
~/reap corepack pnpm@10.12.4 install --frozen-lockfile
~/reap corepack pnpm@10.12.4 run build:app
~/reap node --test --test-name-pattern='exact receipt applications|FOLLOW-004 verified' tests/settlement-period.test.mjs tests/platter.test.mjs
cd ~/run-platter
# Candidate
~/reap corepack pnpm@10.12.4 run build:app
~/reap corepack pnpm@10.12.4 run typecheck
~/reap node --test --test-name-pattern='assigned agent separates' tests/agreement-questions.test.mjs
~/reap node --test --test-concurrency=1 tests/agreement-questions.test.mjs
~/reap node --test --test-concurrency=1 tests/deposit-gaps.test.mjs tests/settlement-period.test.mjs tests/funded-cohort.test.mjs tests/followup-agent.test.mjs tests/followup-access.test.mjs tests/followup-private-access.test.mjs tests/followup-questions.test.mjs
~/reap node --test --test-concurrency=1 --test-name-pattern='^(AI-003 MCP client|FOLLOW-002 MCP|FOLLOW-004 verified|client questions are limited)' tests/platter.test.mjs tests/mail.test.mjs
~/reap node --test --test-name-pattern='^REPORT-004 built MCP (preserves 0124|follows a private booking)' tests/site-documents.mjs
~/reap node tests/deposit-gaps-undo.mjs "$HOME/retained/dist"
node src/base/contract-docs.mjs write
node src/base/contract-docs.mjs check
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git diff --check
git diff --cached --check
```
