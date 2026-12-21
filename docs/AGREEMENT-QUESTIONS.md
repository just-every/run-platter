# Signed agreement question check

2026-12-21 02:31:06 UTC

Native Platter 0.1.22 on `cloud/sl-platter-payhelp-1`, based on
`9451e94b489269861439265eb966d90697917736`.
See [manager calls, limits and retained-store undo](AGENT-ACCESS.md#answer-a-payment-question-after-signing).

## Same buyer journey on both Workers

Each run used a fresh local D1 store, native review, a public submission,
the captured verification code and the verified buyer's private page.
The buyer signed a single USD 500 option. The Worker clock passed the public
form deadline. Both runs showed USD 500 outstanding via a separate settlement
reader. The buyer asked “How do I pay in full?” on that original page.

| Observation | Base | Topic |
| --- | --- | --- |
| Expired public form | 410 | 410 |
| Verified agreement | 200 | 200 |
| Payment question form | Absent | Present |
| Native question submission | 409 | 200 |
| Matching private due rows | 0 | 1 |
| Explicit three-scope grant request | 400 | 200 |

The initial direct-offer probe (`"$HOME/reap" node "$HOME/payhelp-before.mjs"`,
exit 0) also found no answer tool on the base (JSON-RPC −32602). On the topic build, the signer saw the seller's exact
answer in **Agreement question history**. Neither a different buyer nor a
verified viewer on the same revision saw it. Acknowledgement cleared the
waiting row. The tests compare the signed terms, original share, decisions,
invitations, money records and mail and notification queues before and after.
The seller writes only an in-thread answer and audit evidence. Native change
markers update in the same transaction.

## Reproduce locally

These commands use the supplied Linux child reaper at `$HOME/reap`.
[Run locally](../RUN-LOCALLY.md#run-in-a-linux-container-without-child-reaping)
describes the repository equivalent.
The checks used the following commands from the checkout. The frozen install,
both builds and typecheck exited 0. The build reported existing dynamic import
warnings. No version, schema, dependency or workflow changed.

```sh
npm install --prefix "$HOME/.toolchain" --registry=https://registry.npmjs.org --no-audit --no-fund node@22.20.0
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack" npm_config_ignore_scripts=false
node -v
corepack pnpm@10.12.4 --version
"$HOME/reap" corepack pnpm@10.12.4 install --frozen-lockfile
mkdir -p "$HOME/tmp"
export TMPDIR="$HOME/tmp"
"$HOME/reap" corepack pnpm@10.12.4 run build:app
"$HOME/reap" corepack pnpm@10.12.4 run typecheck
```

<details>
<summary>Repeat the expired-form comparison</summary>

Save this observation script as `$HOME/form-observation.test.mjs`. It reports
status codes and counts. It does not print addresses, credentials or content.

```js
import assert from 'node:assert/strict'
import test from 'node:test'
const { managerLab, fields, privateScopes } = await import(process.cwd() + '/tests/followup-agent-lab.mjs')

test('Observe the original verified agreement after public expiry', async t => {
 const { h, client, list, tick, issue, read } = await managerLab(t)
 const source = await h.cmd('proposal.prepare', { ...fields(client), packages: [{ id: 'one', label: 'Service', price: '500' }] })
 const template = await h.cmd('template.save', { id: source.id, version: 1, name: 'Service' })
 const review = await h.cmd('template.start', { id: template.id, version: template.version, clientId: client })
 await h.cmd('proposal.approve', { id: review.id, version: review.version, revision: 1 })
 const form = await h.cmd('template.public.publish', { id: template.id, version: template.version, reviewId: review.id,
  cap: 3, expiresOn: '2096-03-11', consent: true })
 const person = { name: 'Buyer', email: 'buyer@example.test', company: 'Example' }
 assert.equal((await h.send(form.path, person)).status, 303)
 const mail = (await h.state()).outbox.find(m => m.subject.startsWith('Your proposal:'))
 const id = mail.proposal_id, path = new URL(mail.body.split('\n').at(-1)).pathname
 const action = (name, data, session) => h.send(path + '/action?name=' + name, data, session)
 assert.equal((await action('code.request', {})).status, 200)
 const message = (await h.state()).outbox.find(m => m.subject.includes('verification code'))
 const { cookie } = await action('code.verify', { code: message.body.match(/\b\d{6}\b/)[0] })
 assert.ok(cookie)
 assert.equal((await action('accept', { name: person.name, optionId: 'one', consent: true }, cookie)).status, 200)
 await tick(Date.parse('2096-03-11T00:00Z'))
 const closed = await h.send(form.path)
 assert.equal(closed.status, 410)
 const { acceptance, revision } = await read({ id }, 'read_proposal')
 const [balance] = (await read({ id }, 'read_settlements', await issue(['settlements.read']))).agreements
 assert.deepEqual([acceptance.currency, acceptance.totalCents, balance.outstandingCents], ['USD', 50000, 50000])
 const page = await h.send(path, undefined, cookie)
 const ask = await action('question.create', { revision, acceptedAt: acceptance.acceptedAt, section: 'pricing',
  text: 'How do I pay in full?' }, cookie)
 const due = (await list()).rows.filter(r => r.id === id)
 const grant = await h.send('/api/platter/command', { name: 'agent.create', input: { label: 'Probe',
  scopes: [...privateScopes, 'questions.answer'] } }, h.owner)
 console.log(JSON.stringify({ form: closed.status, agreement: page.status, questionForm: page.text.includes('name=question.create'),
  ask: ask.status, due: due.length, answerGrant: grant.status }))
})
```

Use an empty destination for the base export. Both observation runs exited 0.

```sh
mkdir "$HOME/payhelp-base"
git archive 9451e94b489269861439265eb966d90697917736 | tar -x -C "$HOME/payhelp-base"
ln -s "$HOME/run-platter/node_modules" "$HOME/payhelp-base/node_modules"
(cd "$HOME/payhelp-base" && "$HOME/reap" corepack pnpm@10.12.4 run build:app)
(cd "$HOME/payhelp-base" && "$HOME/reap" node --test "$HOME/form-observation.test.mjs")
"$HOME/reap" node --test "$HOME/form-observation.test.mjs"
```

</details>

## Focused checks

The four groups ran 20, 16, 7 and 12 tests respectively. Each command
exited 0 with zero skips. The last six-test rerun checks the example answer
used in the manager guide. It also exited 0. Contract generation and checks,
source lock regeneration and verification, and whitespace checks exited 0.
The contract remains partial. Regeneration changed ACCEPTANCE.md and left
docs/CLAIMS.md unchanged.

```sh
"$HOME/reap" node --test --test-concurrency=1 tests/agreement-questions.test.mjs tests/followup-agent.test.mjs tests/followup-access.test.mjs tests/followup-questions.test.mjs tests/followup-private-access.test.mjs
"$HOME/reap" node --test --test-concurrency=1 tests/settlement-period.test.mjs tests/proposal-delivery.test.mjs tests/proposal-delivery-pending.test.mjs tests/proposal-delivery-replay.test.mjs
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^(REPORT-004 built MCP (preserves|follows|reconciles|and)|ACCESS-001 durable grants|ACCESS-001 built booking)' tests/site-documents.mjs
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^(AI-003 MCP client|AGENT-003 |FOLLOW-002 MCP|FOLLOW-002 / FOLLOW-009|FOLLOW-004 verified|client questions are limited|SEND-009 a single-signer|SEND-005 personal|PROP-001 / PROP-002 exact|TEAM-001 / APPROVE-003 / APPROVE-001 Worker refusals)' tests/platter.test.mjs tests/mail.test.mjs
"$HOME/reap" node --test --test-concurrency=1 tests/agreement-questions.test.mjs
node src/base/contract-docs.mjs write
node src/base/contract-docs.mjs check
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git diff --check
git diff --cached --check
```

- `tests/platter.test.mjs` adds the expected FOLLOW-004 tool mapping to the
  independent registry comparison. The previous grant's tool list and all
  existing refusal assertions remain intact.
- `tests/agreement-questions.test.mjs` adds six built-Worker journeys. They
  cover the rendered buyer form, public closure and session expiry, isolated
  recipients, clock ties, opt-in scopes and schema, assignment, hidden folders,
  stale content and revision, duplicate and competing answers, tracking
  erasure, client retention, deleted questions, key expiry, revocation, Stop,
  renewals and retained receipt evidence. The scheduled comment watcher is
  enabled during the no-notification check.
- An initial acknowledgement query exceeded D1's expression depth and failed
  the new case and two prior tests. The agreement check now runs as a separate
  guard in the same batch. All three passed on rerun. An exploratory stdin
  invocation stalled and was stopped. Running the comparison as a test file
  completed on both builds.

All data was synthetic. The delivery and settlement exercises used local
stores and intercepted network edges. These checks cover HTTP, rendered HTML
and MCP. They provide no browser-layout, live provider, bank, deployment or
hosted policy evidence.

## Local rollback drill

With the exported base build above, `"$HOME/reap" node --test "$HOME/retained-agreement.test.mjs"`
exited 0. The drill posted an answer on a fresh synthetic agreement, used
Stop, closed the topic Worker, and opened the same D1 store under the base
Worker and then the topic Worker again. The original verified page showed
the question and answer on both builds. The revoked grant received HTTP 401
on both. Shares, decisions, acceptance, signature facts, questions, answers,
follow-up markers, grants, mail, notification outbox, receipts and collection
intents matched the pre-rollback records. No network attempt occurred.
Scheduled jobs stayed detached. The base Worker cannot suppress comment
watchers for these new questions. Follow the [retained-store precautions](AGENT-ACCESS.md#answer-a-payment-question-after-signing)
before changing Workers.

<details>
<summary>Local drill script for the two builds</summary>

Save as `$HOME/retained-agreement.test.mjs` and run from the checkout.

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { harness } from './run-platter/tests/harness.mjs'
import { applyMigrations } from './run-platter/tests/d1-template.mjs'
import { allocationAgreement } from './run-platter/tests/payment-allocation-fixture.mjs'
import { agent } from './run-platter/tests/settlement-journey.mjs'
import { privateScopes, guard, tool } from './run-platter/tests/followup-agent-lab.mjs'

test('Retain agreement and Stop across local .22 rollback with notification jobs detached', async t => {
 const root = await mkdtemp(join(tmpdir(), 'agreement-restore-'))
 let h, attempts = 0
 t.after(async () => {
  try { await h?.close() } finally { await rm(root,{recursive:true, force:true}) }
  assert.equal(attempts,0)
 })
 async function open(name, options) {
  const base = join(process.env.HOME,name,'dist')
  await h?.close()
  h = await harness({root,entry:join(base,'server/index.js'),assetsDirectory:join(base,'client'),
   cf:false, outboundService:()=>{attempts++;assert.fail('Unexpected outbound request')}, ...options})
 }
 await open('run-platter',{unclaimed:true})
 await applyMigrations(h.db)
 await open('run-platter')
 const {origin,auth,owner}=h
 const {id,path,cookie}=await allocationAgreement(h,{packages:[{id:'main',label:'Service',price:'500'}],depositPercent:25,paymentTerms:null})
 const key=await h.cmd('agent.create',{label:'Retained reply', scopes:[...privateScopes,'questions.answer']})
 const {acceptance}=await agent(h,key).tool('read_proposal',{id})
 const input={revision:1,section:'pricing',acceptedAt:acceptance.acceptedAt,text:'How do I pay in full?'}
 assert.equal((await h.send(path+'/action?name=question.create',input,cookie)).status,200)
 const [row]=(await agent(h,key).tool(tool,{period:'due'})).rows
 const [q]=(await agent(h,key).tool('read_proposal',guard(row))).questions
 const text='The signed agreement shows a total of USD 500.'
 await agent(h,key).tool('platter.questions.answer',{...guard(row),acceptedAt:row.acceptedAt,questionId:q.id,text})
 await h.cmd('agent.stop',{confirm:true})
 const kept=async()=>JSON.stringify((await h.db.batch(['p_agent_keys','p_questions','p_question_answers','p_acceptances','p_signature_facts','p_shares','p_mail','p_notification_outbox','p_payment_records','p_collection_intents','p_approvals','p_followup_changes'].map(table=>h.db.prepare('SELECT * FROM '+table)))).map(r=>r.results))
 const retained=await kept()
 for (const name of ['payhelp-base','run-platter']) {
  await open(name,{origin,auth,owner})
  assert.equal((await agent(h,key).call(tool,{})).status,401)
  const page=await h.send(path,undefined,cookie)
  assert.equal(page.status,200)
  assert.ok(page.text.includes(text) && page.text.includes(input.text))
  assert.equal(page.text.includes('Ask about payment'),name==='run-platter')
  assert.ok(await kept()===retained)
 }
})
```

</details>
