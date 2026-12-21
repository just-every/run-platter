# Private agreement question history

2026-12-21 05:23:28 UTC · `cloud/sl-platter-history-1` · base
`f3172b79422d81aeefdc2fed535bfbcb3ea6a5b5`

[Manager call and limits](AGENT-ACCESS.md#reconcile-closed-payment-questions)

## Built Worker evidence

Five added tests in `tests/agreement-questions.test.mjs` keep all ten
previous journeys intact. They use native MCP and the buyer's verified
page on local synthetic D1 stores through 0129.

- A USD 500 signing with a USD 125 deposit has an earlier pricing
  discussion and a signed question. A USD 50 receipt applied entirely to
  a milestone leaves USD 450 outstanding and USD 125 unallocated on the
  deposit. Only the signed question enters history. Its old reply gets
  409, as does its ID paired with a fresh stamp. The fresh question alone
  is actionable. Full settlement closes a later open question. Both an
  acknowledged answer and one awaiting acknowledgement stay out of
  history. The shared comparison now checks watcher settings and authority
  alongside money, signatures, shares, mail and outbox records.
- A full deposit return brings net recorded cash back to zero. Neither
  earlier question revives. The buyer can ask again.
- Three questions share a timestamp. Paging returns each once in ID order.
  Changing grant, size, position, allocation, refund status or discussion
  invalidates the continuation. Deleting a question removes its basis.
- Discovery and direct calls enforce both read scopes. Anonymous, session
  and REST calls fail. Tests cover mixed arguments, stale revision and version, a different
  assignee, folder loss, expiry, revocation and owner version change.
- Tracking erasure leaves retained questions intact. The signed client
  cannot be erased. Missing or malformed evidence, wrong creation actor,
  earlier timestamps and mismatched buyer or share fail closed. Stop
  invalidates access.

The history read uses the normal MCP access audit. It returns no answer
stamp, receipt data or contact fields. The 0129 basis is evidence saved
at submission. Earlier questions without it are outside this read. The
existing queue and answer rules still apply. FOLLOW-004 remains partial.
No browser layout, live provider, bank activity, dispatch, hosted policy,
deployment or archive import was tested.

## Commands

Run from `$HOME/run-platter` with the supplied Linux child reaper. The
first block used the clean base checkout. The frozen install, base build
and ten original tests exited 0.

```sh
date -u '+%Y-%m-%d %H:%M:%S UTC'
npm install --prefix "$HOME/.toolchain" --registry=https://registry.npmjs.org --no-audit --no-fund node@22.20.0
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack" npm_config_ignore_scripts=false
node -v
corepack pnpm@10.12.4 --version
"$HOME/reap" corepack pnpm@10.12.4 install --frozen-lockfile
export TMPDIR="$HOME/tmp"
mkdir -p "$TMPDIR"
"$HOME/reap" corepack pnpm@10.12.4 run build:app
mkdir -p "$HOME/history-base"
cp -R dist "$HOME/history-base/"
"$HOME/reap" node --test --test-concurrency=1 tests/agreement-questions.test.mjs
```

With the added tests against the base build, this probe exited 1 with
JSON-RPC −32602 (unknown argument). The probe passed on the topic Worker.
The first typecheck reported unknown D1 batch result types. Explicit
row types resolved those errors.

```sh
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^FOLLOW-004 closed questions reconcile' tests/agreement-questions.test.mjs
```

The two intermediate topic probes each passed two tests.

```sh
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^FOLLOW-004 closed questions (stay|page)' tests/agreement-questions.test.mjs
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='closed questions require' tests/agreement-questions.test.mjs
```

Use the same environment for the final topic build. Save the local drill
below before running its command. The build reported the existing dynamic
import warnings. The source lock command listed existing branding warnings.
The final commands exited 0. The three focused groups passed 15, 18 and
4 tests respectively with zero skips. The 15 agreement tests passed again
after adding the watcher and unauthenticated transport assertions.
Contract generation updated ACCEPTANCE.md and left docs/CLAIMS.md unchanged.

```sh
"$HOME/reap" corepack pnpm@10.12.4 run build:app
"$HOME/reap" corepack pnpm@10.12.4 run typecheck
"$HOME/reap" node --test --test-concurrency=1 tests/agreement-questions.test.mjs
"$HOME/reap" node --test --test-concurrency=1 tests/followup-agent.test.mjs tests/followup-access.test.mjs tests/followup-questions.test.mjs tests/followup-private-access.test.mjs tests/settlement-period.test.mjs
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^(AI-003 MCP client|FOLLOW-002 MCP|FOLLOW-004 verified|client questions are limited)' tests/platter.test.mjs tests/mail.test.mjs
"$HOME/reap" node --test "$HOME/retained-history.test.mjs"
node src/base/contract-docs.mjs write
node src/base/contract-docs.mjs check
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git diff --check
git diff --cached --check
```

## Retained-store undo

Pause callers, retries and jobs. Drain writes and back up. Discard history
pages and cursors and retire temporary grants. Run the base Worker on the
same store and bindings with dispatch detached. Keep migration 0129, its
evidence, questions, erasures, audit and revocations intact. Verify the
original buyer page, the private due queue and stopped access before
resuming. Disable history calls while using the base Worker. Never replay answers.

The local drill created both questions on the base Worker and switched
to the topic, back to the base and forward again. Both builds showed the
same buyer history and only the fresh question in private due detail. The
base refused the new argument. The topic returned only the closed question.
The compared tables stayed identical across switches. After Stop both
builds refused the grant with HTTP 401. The drill exited 0 without outbound
requests.

<details>
<summary>Save as <code>$HOME/retained-history.test.mjs</code></summary>

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { harness } from './run-platter/tests/harness.mjs'
import { applyMigrations } from './run-platter/tests/d1-template.mjs'
import { allocationAgreement, allocationInput, receiptInput } from './run-platter/tests/payment-allocation-fixture.mjs'
import { agent } from './run-platter/tests/settlement-journey.mjs'
import { privateScopes, reference, guard, tool } from './run-platter/tests/followup-agent-lab.mjs'

test('Retain both questions and revocation through local history rollback', async t => {
 const root = await mkdtemp(join(tmpdir(), 'history-'))
 const base = 'history-base', topic = 'run-platter'
 let h, attempts = 0
 t.after(async () => {
  try { await h?.close() } finally { await rm(root, { recursive: true, force: true }) }
  assert.equal(attempts, 0)
 })
 async function open(name, options) {
  const dist = join(process.env.HOME, name, 'dist')
  await h?.close()
  h = await harness({ root, entry: join(dist, 'server/index.js'), assetsDirectory: join(dist, 'client'),
   cf: false, outboundService: () => { attempts++; assert.fail('Unexpected network') }, ...options })
 }
 await open(base, { unclaimed: true })
 await applyMigrations(h.db)
 await open(base)
 const { origin, auth, owner } = h
 const { id, path, cookie } = await allocationAgreement(h, {
  packages: [{ id: 'main', label: 'Delivery', price: '500' }], depositPercent: 25,
 })
 const grant = await h.cmd('agent.create', { label: 'Local history', scopes: privateScopes })
 const api = () => agent(h, grant)
 const { acceptance } = await api().tool('read_proposal', { id })
 const ask = text => h.send(path + '/action?name=question.create',
  { revision: 1, section: 'pricing', acceptedAt: acceptance.acceptedAt, text }, cookie)
 assert.equal((await ask('Before receipt')).status, 200)
 const receipt = await h.cmd('payment.record', { ...receiptInput(id, 'wire', '50'), receivedOn: '2020-01-15' })
 await h.cmd('payment.allocate', await allocationInput(h, id, receipt.id, '50'))
 assert.equal((await ask('After allocation')).status, 200)
 const inspect = async () => {
  const [row] = (await api().tool(tool, { period: 'due' })).rows
  return api().tool('read_proposal', guard(row))
 }
 const detail = await inspect()
 assert.deepEqual(detail.questions.map(q => q.text), ['After allocation'])
 const input = { ...reference(detail), closedQuestions: true }
 const tables = ['p_agent_keys','p_questions','p_agreement_question_basis','p_question_answers',
  'p_followup_changes','p_acceptances','p_signature_facts','p_shares','p_approvals','p_mail',
  'p_payment_records','p_payment_allocations','p_collection_intents','p_refunds','p_notification_outbox']
 const snapshot = async () => JSON.stringify((await h.db.batch(tables.map(table =>
  h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid')))).map(r => r.results))
 const retained = await snapshot()
 for (const name of [topic, base, topic]) {
  await open(name, { origin, auth, owner })
  assert.deepEqual(await inspect(), detail)
  if (name === base) assert.equal((await api().call('read_proposal', input)).value.error.code, -32602)
  else assert.deepEqual((await api().tool('read_proposal', input)).closedQuestions.map(q => q.text), ['Before receipt'])
  const page = await h.send(path, undefined, cookie)
  assert.equal(page.status, 200)
  assert.ok(page.text.includes('Before receipt') && page.text.includes('After allocation'))
  assert.ok(await snapshot() === retained)
 }
 await h.cmd('agent.stop', { confirm: true })
 const stopped = await snapshot()
 for (const name of [base, topic]) {
  await open(name, { origin, auth, owner })
  assert.equal((await api().call('read_proposal', input)).status, 401)
  assert.ok(await snapshot() === stopped)
 }
})
```

</details>
