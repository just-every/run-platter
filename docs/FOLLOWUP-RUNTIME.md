# FOLLOW-002 runtime check

2026-12-21T06:11:37Z · Prepared 0.1.24 at `fe8cbcec1a95db040be884a4b728e9d1c36cba67` · Verify 50734185400, runtime 156555082401, case 17.

## Where the time went

On the unchanged build the focused browser test timed out at 240.002 s during the second owner reconciliation, after the team change. Both widths had already finished the sales actions. The desktop store retained the USD 6,800 draft after its action closed. The queue was empty before the two-zone check. Reporting then started on a separate store with its own clock.

The report checks four readers at each of three stages. For each of those 12 comparisons it makes four requests per owner selection across five selections. It checks the queue and the unfiltered, due and non-due pipelines. Each of those 240 reads used to build the entire app state, including editor, mail and collection details for each visible proposal. Scheduling also built that state and discarded the result. The timeout was cumulative. In the baseline's first stage alone, 80 API reads took 72.30 s and 12 page inspections took 17.88 s. The test body continued to run after Node recorded the timeout. The process exited 1. The original deadline remains 240 s.

The local timing run used Node's monotonic clock at the start of each stage, around each HTTP read and around each browser inspection. Times are seconds, including cold setup where applicable.

| Phase | Prepared | Batched reads |
| --- | ---: | ---: |
| Desktop and phone through start of separate reporting store | 59.99 | 58.57 |
| Reporting setup and 30 proposals | 18.67 | 20.70 |
| Team setup and 19 schedules | 34.17 | 1.42 |
| Initial 80 queue and pipeline reads | 72.30 | 6.73 |
| Next 80 reads after membership change | 79.57 | 6.53 |
| Final 80 reads after handoff | 105.13 | 7.64 |
| All 36 page inspections | 62.51 | 59.98 |

The rows omit intermediate business snapshots, handoff requests and cleanup. Late baseline work after the timeout overlapped other local work. The first-stage comparison finished before that overlap. Total time inside the 240 report requests fell from 257.00 s to 20.90 s. An intermediate version that omitted unrelated app data passed in 225.45 s. Batching brought the complete measured case to 170.71 s. The four New York and Honolulu cron samples began at 41.106, 41.322, 41.529 and 41.722 s into that process. The two-zone screen was ready at 43.455 s.

For diagnostics only, the following command used a temporary local Node import to add timestamp logs to the test modules. It left the Worker and all assertions untouched. The ordinary command below needs no hook.

```sh
PLATTER_BROWSER_SHARD=lifecycle "$HOME/reap" node --import "$HOME/time-follow.mjs" --test --test-name-pattern='^MOB-001 / FOLLOW-002 desktop and phone schedule' tests/site.test.mjs
```

The API now shares the app's scoped working proposals, approval evaluation, expiry and queue logic. Approval inputs and expiry history are read in batches per request. Each request rechecks the actor, scope and clock. Scheduling still checks send permission, revision, version, withdrawal and acceptance. Commands needing an open action look up the selected proposal. Browser checks read related DOM fields together.

## What the checks establish

- At 1440 and 390 px, a fresh draft has an unscheduled action. Scheduling makes it overdue. Exactly one intercepted mail request contains the sales owner's address, subject, action, date and unavailable engagement. The action stays open. Completion and dismissal remove it from the due report. A second explicit reopening changes from upcoming at 2027-03-10 23:59:59.999 UTC to today at March 11 00:00 UTC. The same ID and USD 6,800.00 appear in the filtered pipeline. Final completion leaves six exact history entries with the original actor and trigger times, and no additional mail.
- On March 12 the two readers see the recorded owners' periods just before and at 05:00 UTC in New York and 10:00 UTC in Honolulu. The existing checks retain sent-time and ID ties, missing historical send times, USD 36,000 and AUD 7,000 queue totals, and USD 42,800 and AUD 7,000 pipeline totals including the closed draft.
- The fresh March 10 noon UTC report has 30 proposals, 19 open actions and 13 due. The owner sees 3 due AUD offers totaling 6,500 and 10 due USD offers totaling 22,820. Team changes move the manager from 5 due USD offers totaling 11,360 to 2 AUD totaling 4,500 and 2 USD totaling 4,620. The successor sees the full report. The former owner sees 3 due USD offers totaling 6,840. Both widths check ordered IDs, ownership, due dates, actions, periods, money, owner choices and overflow on all 36 pages. The API checks also compare reporting day and lifecycle status. The original refusal, revocation and business-state comparisons remain.

## Local commands

Use the builder's Linux child reaper. The first build and copy precede the edits. The second build uses the edited source. All project commands run from `$HOME/run-platter`.

```sh
date -u
npm install --prefix "$HOME/.toolchain" --registry=https://registry.npmjs.org --no-audit --no-fund node@22.20.0
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack" npm_config_ignore_scripts=false
node -v
corepack pnpm@10.12.4 --version
"$HOME/reap" corepack pnpm@10.12.4 install --frozen-lockfile
mkdir -p "$HOME/tmp"
export TMPDIR="$HOME/tmp" PLATTER_CHROMIUM_PATH=/usr/bin/chromium
"$HOME/reap" corepack pnpm@10.12.4 run build:app
mkdir -p "$HOME/prepared-24"
cp -R dist "$HOME/prepared-24/"
"$HOME/reap" corepack pnpm@10.12.4 run typecheck
"$HOME/reap" corepack pnpm@10.12.4 run build:app
PLATTER_BROWSER_SHARD=lifecycle "$HOME/reap" node --test --test-name-pattern='^MOB-001 / FOLLOW-002 desktop and phone schedule' tests/site.test.mjs
"$HOME/reap" node --test --test-concurrency=1 tests/followup-access.test.mjs tests/followup-agent.test.mjs tests/followup-questions.test.mjs tests/followup-private-access.test.mjs
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^(FOLLOW-005 / REPORT-001 / FOLLOW-002|FOLLOW-002 / FOLLOW-009|AGENT-004 owner queue|PRICE-003 recurring fees|TEAM-001 / APPROVE-003 / APPROVE-001|APPROVE-001 gross value|SEND-004 / SEND-013|FOLLOW-005 / EDIT-016 / REPORT-005)' tests/platter.test.mjs
node src/base/contract-docs.mjs check
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git diff --check
git diff --cached --check
```

Node 22.20.0 and pnpm 10.12.4 matched both pins. The frozen install ran the permitted esbuild and workerd scripts. The build passed with existing dynamic import warnings. An intermediate typecheck found an implicit parameter type in the approval read. Preserving the typed approval result fixed it. The final typecheck passed.

The final browser case without timing hooks passed in 187.68 s on Chromium 154.0.8037.57. All 14 focused built Worker cases and all nine selected contract cases passed, with no skips or cancellations. The contract group includes team permissions, approval refusals at UTC midnight, approval rules, calendar expiry, recurring values, email drafts, the queue, filtered CSV and the 30-proposal report. Contract documents, source lock and whitespace checks exited 0.

These checks use synthetic local stores, the compiled Worker and Chromium on loopback. Mail is intercepted at the network edge. Local durations vary with machine load. The fixture uses real scheduled events in March 2027. The Worker takes the later of wall time and its latest observed scheduled time, so the fixed dates assume the wall clock still precedes March 10, 2027. No full suite, hosted Verify rerun, live provider, real notification, deployment or signed-release verification was performed. Contract statuses are unchanged.

## Retained-store undo

Follow [the 0.1.23 rollback procedure](AGENT-ACCESS.md#partial-payments-after-0123). Pause writers, dispatch, retries, watchers and scheduled work, drain and back up the stores and reconcile outstanding work. Keep the same bindings, stores, 0129 and its ledger, decisions, grants, revocations, evidence and history. Run signed 0.1.23 in isolation. Keep writes closed until compatible code and reconciliation are in place. Questions after a receipt remain history only. Never replay mail or other effects.

The local drill used the parent source build, without a release artifact or signature check. One synthetic D1 store through 0129 starts on the prepared build. The edited build completes, reschedules, dismisses and reopens the action. Both the 0.1.23 parent and edited build read the same five actions, overdue row and USD 6,800 due total. The nine compared tables remain identical. The drill exited 0 with zero outbound attempts.

```sh
mkdir -p "$HOME/retained-23"
git archive 607f3b1de72019f647876f8b25e50e5933f2d044 | tar -x -C "$HOME/retained-23"
(
 cd "$HOME/retained-23" &&
 cmp pnpm-lock.yaml "$HOME/run-platter/pnpm-lock.yaml" &&
 "$HOME/reap" corepack pnpm@10.12.4 install --frozen-lockfile &&
 "$HOME/reap" corepack pnpm@10.12.4 run build:app
)
"$HOME/reap" node --test "$HOME/retained-follow.test.mjs"
```

<details>
<summary>Local drill saved as <code>$HOME/retained-follow.test.mjs</code></summary>

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { harness } from './run-platter/tests/harness.mjs'
import { applyMigrations } from './run-platter/tests/d1-template.mjs'

test('Retained 0129 store keeps reopened sales work through local 0.1.23 readback', async t => {
 const root = await mkdtemp(join(tmpdir(),'retained-follow-'))
 let h, attempts = 0
 t.after(async () => {
  try { await h?.close() } finally { await rm(root,{force:true,recursive:true}) }
  assert.equal(attempts,0)
 })
 const open = async (version,options={}) => {
  await h?.close()
  const dist=join(process.env.HOME,version,'dist')
  h=await harness({ root,entry:join(dist,'server/index.js'),assetsDirectory:join(dist,'client'),
   origin:'https://127.0.0.1',cf:false,outboundService:()=>{attempts++;throw Error('No network')},...options })
 }
 await open('prepared-24',{unclaimed:true})
 await applyMigrations(h.db)
 await open('prepared-24')
 const {auth,owner}=h
 const client=await h.cmd('client.save',{name:'Example',email:'buyer@example.test'})
 const {id}=await h.cmd('proposal.prepare',{clientId:client.id,title:'Synthetic shoot',scope:'Studio time',
  optionOne:'Basic',priceOne:'2400',optionTwo:'Full',priceTwo:'6800',depositPercent:'25'})
 const schedule=action=>h.cmd('followup.schedule',{id,action,dueDate:'2000-03-10'})
 await schedule('Call')
 await open('run-platter',{auth,owner})
 await h.cmd('followup.complete',{id,action:'Called'})
 await schedule('Confirm')
 await h.cmd('followup.dismiss',{id,reason:'Confirmed'})
 await schedule('Reopened')
 const kept=async()=>JSON.stringify((await h.db.batch(['p_proposals','p_revisions','p_followups','p_followup_actions',
  'p_agreement_question_basis','p_notification_outbox','p_mail','p_followup_changes','p_audit']
  .map(name=>h.db.prepare('SELECT * FROM '+name+' ORDER BY rowid')))).map(r=>r.results))
 const original=await kept()
 for(const version of ['retained-23','run-platter']){
  await open(version,{auth,owner})
  const queue=await h.send('/api/platter/followups',undefined,owner)
  assert.equal(queue.status,200)
  assert.deepEqual(queue.value.rows.map(r=>[r.id,r.action,r.period]),[[id,'Reopened','overdue']])
  const due=await h.send('/api/platter/pipeline?dueFollowup=yes&sort=dueDate',undefined,owner)
  assert.equal(due.status,200)
  assert.deepEqual(due.value.totals,[{count:1,currency:'USD',valueCents:680000}])
  assert.equal((await h.state()).followupActions.length,5)
  assert.ok(original===await kept())
 }
})
```

</details>
