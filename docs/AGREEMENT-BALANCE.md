# Asking about a remaining balance

2026-12-21 04:38:41 UTC · `cloud/sl-platter-balance-1` · base
`607f3b1de72019f647876f8b25e50e5933f2d044` (Platter 0.1.23)

## What changed

On the base Worker, a verified buyer could sign for USD 500 and ask about
payment. After a recorded USD 50 wire, both the stamped reply and a new
question returned 409. The new Worker still refuses that reply. It accepts
a new question while the signed price has an outstanding balance.

The test applies the whole wire to a milestone. A separate settlement reader
finds USD 450 outstanding and USD 0 of the wire left to apply. The full USD 125
deposit remains unallocated. Recorded credit is USD 75 short of the deposit.
See the [field guide and manager calls](AGENT-ACCESS.md#answer-a-payment-question-after-signing).
These records cannot verify bank activity or checkout availability.

Migration 0129 stores the ordered receipt evidence with each new signed
question in a separate table. The buyer session check, balance check, question,
evidence and creation audit commit together. The private queue, question
inbox, answer and acknowledgement use the same evidence comparison.
The original 0127 marker still detects concurrent discussion edits. Earlier
signed questions have no basis row and match only an empty receipt history.

## Built Worker assertions

Four tests join the original six in `tests/agreement-questions.test.mjs`.
The form helper accepts custom question text and the direct offer fixture
accepts milestone terms. The existing assertions remain in place.

- Receipt and allocation each invalidate earlier private detail and replies
  with 409, including questions with identical timestamps. A fresh stamp
  cannot target the closed IDs. After the offer deadline the buyer submits
  the rendered form. Two competing calls produce one visible answer and one
  409. The answer awaits acknowledgement in both private queues. Signing
  terms, money records, invitations, mail and notification queues stay
  unchanged through the exchange with a comment watcher enabled. Full
  payment closes new submissions and pending replies. History stays visible.
- A replaced link returns 410 and its session fails on the new link.
  Revocation and Stop deny writes. Tracking erasure removes views and
  retains the discussion. The signed client cannot be erased. A later receipt
  closes an outstanding acknowledgement.
- Credit matches the exact settlement for the revision and currency across
  card fees, overpayment, duplicated confirmations, uncertain returns and a
  later confirmed return. An unchanged cash total alone cannot keep a stamp
  current when refund status changes.
- A recorded offline return races a question and an answer. The audit order
  must place any accepted reply before the return. Only a question committed
  after the return may still be waiting.

## Local commands and results

Use the Linux child reaper at `$HOME/reap` from the builder setup. All runs
used synthetic stores. Run the first block on the clean base checkout.

```sh
date -u
npm install --prefix "$HOME/.toolchain" --registry=https://registry.npmjs.org --no-audit --no-fund node@22.20.0
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack" npm_config_ignore_scripts=false
node -v
corepack pnpm@10.12.4 --version
"$HOME/reap" corepack pnpm@10.12.4 install --frozen-lockfile
mkdir -p "$HOME/tmp"
export TMPDIR="$HOME/tmp"
"$HOME/reap" corepack pnpm@10.12.4 run build:app
"$HOME/reap" node --test --test-concurrency=1 tests/agreement-questions.test.mjs
mkdir -p "$HOME/balance-base"
cp -R dist "$HOME/balance-base/"
```

Install, build and the six original tests exited 0. With the added test
against the base build, the following command exited 1 on the fresh question
(409 instead of 200). An initial change exceeded D1's expression depth.
Grouping refunds before computing credit resolved the error. The same
test passed on the updated Worker.

```sh
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^FOLLOW-004 partial payment' tests/agreement-questions.test.mjs
```

Run the following on the updated checkout with the same environment.
Save the drill below before using its command. The three focused groups
passed 10, 10 and 6 tests respectively with zero skips. Build, typecheck,
migration specification, contract, source lock and whitespace checks exited
0. The build reported existing dynamic import warnings. Contract generation
updated ACCEPTANCE.md and left docs/CLAIMS.md unchanged.

```sh
"$HOME/reap" corepack pnpm@10.12.4 run delivery:spec
"$HOME/reap" corepack pnpm@10.12.4 run build:app
"$HOME/reap" corepack pnpm@10.12.4 run typecheck
"$HOME/reap" corepack pnpm@10.12.4 run check:deployment-spec
"$HOME/reap" node --test --test-concurrency=1 tests/agreement-questions.test.mjs
"$HOME/reap" node --test --test-concurrency=1 tests/followup-questions.test.mjs tests/followup-private-access.test.mjs tests/settlement-period.test.mjs
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^(AI-003 MCP client|AGENT-003 |FOLLOW-002 MCP|FOLLOW-004 verified|client questions are limited)' tests/platter.test.mjs tests/mail.test.mjs
"$HOME/reap" node --test "$HOME/retained-balance.test.mjs"
node src/base/contract-docs.mjs write
node src/base/contract-docs.mjs check
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git diff --check
git diff --cached --check
```

## Retained-store undo

Follow [upgrade and rollback](AGENT-ACCESS.md#upgrade-and-rollback).
The local drill below starts on the base Worker through 0128, applies 0129
and reuses the same synthetic D1 store, bindings and verified session. The
old question remains readable before the receipt and closes after it. The
new question receives one answer. After Stop, the drill switches to the
base and back again without dropping data or reapplying migrations.
Both Workers show the original question, new question and answer. Only
the updated Worker shows the ask and acknowledgement forms. Both refuse
the stopped grant with HTTP 401. The compared tables stay identical.
The drill exited 0 with no outbound attempt.

<details>
<summary>Save as <code>$HOME/retained-balance.test.mjs</code> for the two local builds</summary>

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { harness } from './run-platter/tests/harness.mjs'
import { applyMigrations } from './run-platter/tests/d1-template.mjs'
import { allocationAgreement, allocationInput, receiptInput } from './run-platter/tests/payment-allocation-fixture.mjs'
import { agent } from './run-platter/tests/settlement-journey.mjs'
import { privateScopes, guard, tool } from './run-platter/tests/followup-agent-lab.mjs'

test('Keep agreement history, current evidence and revocation across retained-store rollback', async t => {
 const root = await mkdtemp(join(tmpdir(), 'balance-'))
 const base = 'balance-base', topic = 'run-platter'
 let h, attempts = 0
 t.after(async () => {
  try { await h?.close() } finally { await rm(root, { recursive: true, force: true }) }
  assert.equal(attempts, 0)
 })
 async function open(name, options) {
  const dist = join(process.env.HOME, name, 'dist')
  await h?.close()
  h = await harness({ root, entry: join(dist,'server/index.js'), assetsDirectory: join(dist,'client'),
   cf: false, outboundService: () => { attempts++; assert.fail('Unexpected network') }, ...options })
 }
 await open(base, { unclaimed: true })
 await applyMigrations(h.db, '0128_agent_deliveries.sql')
 await open(base)
 const { origin, auth, owner } = h
 const { id, path, cookie } = await allocationAgreement(h, {
  packages: [{ id:'main', label:'Delivery', price:'500' }], depositPercent:25,
 })
 const key = await h.cmd('agent.create', { label:'Local replies', scopes:[...privateScopes,'questions.answer'] })
 const { acceptance } = await agent(h,key).tool('read_proposal',{id})
 const ask = text => h.send(path+'/action?name=question.create',
  {revision:1,section:'pricing',acceptedAt:acceptance.acceptedAt,text}, cookie)
 const inspect = async () => {
  const [row] = (await agent(h,key).tool(tool,{period:'due'})).rows
  return agent(h,key).tool('read_proposal',guard(row))
 }
 const reply = detail => ({ ...guard(detail), acceptedAt:detail.acceptedAt,
  questionId:detail.questions[0].id, text:'Platter records USD 50 applied to the milestone.' })
 assert.equal((await ask('Before receipt')).status,200)
 const old = await inspect()
 const migration = await readFile('migrations/core/0129_agreement_question_basis.sql','utf8')
 await h.db.batch(migration.split(';').filter(x=>x.trim()).map(sql=>h.db.prepare(sql)))
 await open(topic, {origin,auth,owner})
 assert.deepEqual(await inspect(),old)
 const receipt = await h.cmd('payment.record',receiptInput(id,'wire','50'))
 await h.cmd('payment.allocate',await allocationInput(h,id,receipt.id,'50'))
 assert.ok((await agent(h,key).call('platter.questions.answer',reply(old))).value.result.content[0].text.endsWith('(409)'))
 assert.equal((await ask('After receipt')).status,200)
 const fresh = await inspect()
 assert.deepEqual(fresh.questions.map(q=>q.text),['After receipt'])
 await agent(h,key).tool('platter.questions.answer',reply(fresh))
 await h.cmd('agent.stop',{confirm:true})
 const kept = async () => JSON.stringify((await h.db.batch(['p_agent_keys','p_questions','p_agreement_question_basis',
  'p_question_answers','p_followup_changes','p_acceptances','p_signature_facts','p_shares','p_approvals','p_mail',
  'p_payment_records','p_payment_allocations','p_collection_intents','p_refunds','p_notification_outbox']
  .map(table=>h.db.prepare('SELECT * FROM '+table+' ORDER BY rowid')))).map(r=>r.results))
 const retained=await kept()
 for (const name of [base,topic]) {
  await open(name,{origin,auth,owner})
  assert.equal((await agent(h,key).call(tool,{})).status,401)
  const page=await h.send(path,undefined,cookie)
  assert.equal(page.status,200)
  for(const text of ['Before receipt','After receipt',reply(fresh).text]) assert.ok(page.text.includes(text))
  assert.equal(page.text.includes('name=question.create'),name===topic)
  assert.equal(page.text.includes('name=question.acknowledge'),name===topic)
  assert.ok(await kept()===retained)
 }
})
```

</details>

These checks cover local HTTP, rendered HTML, MCP and D1. They provide no
browser layout, cross-version archive import, hosted policy, deployment,
real provider, dispatch or bank evidence. FOLLOW-004 remains partial.
