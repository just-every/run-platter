# EDIT-016 search runtime

2026-12-21T06:43:12Z · Verify 50741006379, archive_restore job 156576307427 · Prepared 0.1.24 at `8acf2d88e60093b4ae94d231c1582c97e800343b`.

## Diagnosis

The hosted run exhausted the 120 s journey deadline. The unchanged journey passed locally in 97.50 s. Its literal search found the three expected proposals in 50 ms. The expensive part followed that search. The owner loaded the full workspace six times to read the source proposal, two live membership versions and the three versions needed for filing. These requests alone took 76.65 s. In the local job, archive CLI work can run concurrently with search. These measurements identify the local cost and do not measure hosted runner load.

For an owner viewing a plain unsigned draft, state used nine database statements for engagement, eight for SMS, six for collection and its settings, two for costs, one each for signatures and media and two for suggestions. That repeated even for empty histories. The new reads use the current request's visible IDs and working revisions. Those groups take 22 statements for the 500-proposal fixture, including the defaults read. Other workspace reads and live checks on populated records are additional. This count comes from the query paths, independently of the wall times.

- Engagement stays owner-only. Reading events, choices and attachment opens stay grouped by view. SMS history uses only visible sendable proposals and still checks live authority. Queue and pipeline requests keep their separate scoped reads.
- Pricing uses the working revision. Recipient signatures use the original revision during negotiation. Collection still uses the signed policy and matching intent revision. Failure details, internal costs and media retain their role checks. New grouping columns are removed from fields that did not previously include them.
- There is no cross-request cache. The search, PDF extraction, folder and team scope predicates, writes and migrations are unchanged.

## Local timings

Times are seconds except for the phrase request. The timer surrounds dispatch, response text and JSON parsing in the harness. The test's own phrase timer and both deadlines stayed in place. Proposal preparation includes just the 500 command requests. Overall time also includes setup, acceptance, PDF creation and upload, template work, permissions and cleanup.

| Run | Prepare 500 | Phrase (ms) | Six owner state reads | Whole case |
| --- | ---: | ---: | ---: | ---: |
| Prepared, test Worker | 11.051 | 50 | 76.648 | 97.495 |
| Engagement and SMS batched | 12.106 | 49 | 31.337 | 53.416 |
| All groups batched, test Worker | 14.297 | 62 | 3.223 | 28.410 |
| Prepared, built Worker | 10.681 | 56 | 74.672 | 98.199 |
| Edited, built Worker | 13.100 | 43 | 3.747 | 29.688 |

The six compiled reads fell from 11.512, 16.369, 12.808, 11.156, 11.102 and 11.725 s to 0.472, 0.656, 0.634, 0.698, 0.791 and 0.496 s. The uninstrumented search command on the edited source passed in 24.962 s with a 112 ms phrase request. Times vary with load.

## Evidence

No repository test, assertion, deadline or suite selection changed. All 500 proposals were prepared serially through HTTP. The exact IDs include a signed scope, terms and text extracted from an uploaded Helvetica PDF. The three rows total USD 10,800.00. The case checks price-line text, exclusion of invitation credentials, personal and shared templates, metadata filters, unauthenticated and oversized queries, folder hiding, detail refusal, live grants and revocation.

The compiled check uses `dist/server/index.js` with `dist/client` and a fresh synthetic D1 store. Local sign-in mail is suppressed by the compiled Worker. An initial harness experiment with the invitation on that Worker exited 1 at the development mailbox assertion. The working drill uses the repository's test mailbox for both staff invitation and sign-in, then reopens the same store on the compiled Worker. All proposal, PDF, template, team and search requests go to the compiled Worker. The drill rejects any outbound request and saw zero attempts.

Chromium Headless Shell 153.0.8010.12 passed the desktop and phone pipeline, template search, CSV, filter reset and folder journey in 35.97 s. The FOLLOW-002 action, notification and reporting journey passed at both widths in 95.82 s within its original 240 s deadline.

All 24 selected HTTP and mail cases passed. They exercise role and folder scope, pricing and approval, views and erasure, delivery history, signatures, held and completed collection, document media, tracked edits, the queue and report totals. Seven further compiled cases passed for live folder access, private reads, erasure and post-receipt balances. The local `archive_restore` partition ran the original search concurrently with archive work. Search finished in 35.55 s with a 115 ms phrase request. All five archive cases passed in the same partition. The command exited 0 with no failures or cancellations.

## Retained-store undo

Use the [0.1.23 rollback procedure](AGENT-ACCESS.md#partial-payments-after-0123). Pause writers, imports, watchers, scheduled work, dispatch and retries. Drain, freeze and back up the stores. Reconcile submissions, grants, receipts, returns and held work. Run signed 0.1.23 in isolation on the same stores and bindings. Retain 0129 and its ledger, original files, grants, revocations, decisions, evidence and history. Questions after a receipt are history only under 0.1.23. Keep writes and delayed work closed pending compatible code and reconciliation. Never replay mail or other effects.

The local drill starts with a genuine Wrangler ledger through 0129 and a synthetic owner on the prepared build. The edited build performs the journey. The prepared build, parent 0.1.23 source build and edited build then read the same store. The drill compares the exact three folder matches and USD total, zero matches and empty proposal state for the revoked member, all 500 owner proposal objects between the two 0.1.24 builds and 18 tables across all builds, including the PDF bytes, index, permissions, audit and ledger.

An initial standalone drill (`"$HOME/reap" node --test "$HOME/retained-search.test.mjs"`) put Wrangler migration setup and all three readbacks inside the 120 s case. It exited 1 at 120 s even though the body subsequently logged all three comparisons. Schema preparation took 67.13 s. The separate ledger drill below uses the same schema hook as `tests/archive.test.mjs`, with a 180 s preflight and the original 120 s test deadline for the journey plus readbacks. It passed with all 139 ledger entries through 0129 and zero outbound attempts. Node reported 129.37 s including the 72.71 s schema hook, leaving 56.65 s for the journey, readbacks and remaining overhead. The separate built journey above includes its own migrations within the 120 s deadline.

These are local synthetic tests with network effects intercepted at the test edge. No full suite, hosted Verify rerun, live provider, deployment or signed artifact verification was performed. Contract status and release metadata are unchanged.

## Commands

Run from `$HOME/run-platter` with the builder's child reaper. The first build and copy used the exact base before editing. The second build used the edited sources. Commands are grouped by purpose, with log redirection omitted. The setup and final checks below exited 0. The two diagnostic setup failures are described above.

```sh
date -u
npm install --prefix "$HOME/.toolchain" --registry=https://registry.npmjs.org --no-audit --no-fund node@22.20.0
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack" npm_config_ignore_scripts=false
node -v
corepack pnpm@10.12.4 --version
corepack pnpm@10.12.4 install --frozen-lockfile
"$HOME/reap" corepack pnpm@10.12.4 run build
mkdir -p "$HOME/tmp" "$HOME/prepared-24"
export TMPDIR="$HOME/tmp"
cp -R dist "$HOME/prepared-24/"
"$HOME/reap" node --import "$HOME/time-search.mjs" --test --test-concurrency=1 --test-name-pattern='^EDIT-016 body phrase' tests/platter.test.mjs
bash "$HOME/make-search.sh"
APP=prepared-24 "$HOME/reap" node --import "$HOME/time-search.mjs" --test "$HOME/built-search.test.mjs"

# The timing command above also ran after each of the two batching stages.
"$HOME/reap" corepack pnpm@10.12.4 run build
"$HOME/reap" corepack pnpm@10.12.4 run typecheck
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^EDIT-016\b' tests/platter.test.mjs tests/demo.test.mjs tests/mail.test.mjs
"$HOME/reap" node --import "$HOME/time-search.mjs" --test "$HOME/built-search.test.mjs"
PLAYWRIGHT_BROWSERS_PATH="$HOME/search-browser" "$HOME/reap" corepack pnpm@10.12.4 exec playwright install --only-shell chromium
PLAYWRIGHT_BROWSERS_PATH="$HOME/search-browser" PLATTER_BROWSER_SHARD=lifecycle "$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^(EDIT-016 / REPORT-001 desktop and phone|MOB-001 / FOLLOW-002 desktop and phone schedule)' tests/site.test.mjs
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^(TEAM-007 shared templates|TEAM-001 / APPROVE-003 / APPROVE-001|TEAM-001 / PRICE-006|EDIT-001 display media|EDIT-001 new sections|SIGN-004 sequential|NEG-002 / TEAM-004|deposit signatures|proposal methods copy|TRACK-00[1-4]|AGENT-004 owner queue|FOLLOW-005 / REPORT-001 / FOLLOW-002|FOLLOW-002 / FOLLOW-009|FOLLOW-005 / EDIT-016 / REPORT-005|SEND-008 explicit|SEND-008 rotated|SIGN-010 hosted recipients)' tests/platter.test.mjs tests/mail.test.mjs
"$HOME/reap" node --test --test-concurrency=1 --test-name-pattern='^(FOLLOW-002 built Worker applies|FOLLOW-002 built Worker exposes|FOLLOW-002 guarded detail|FOLLOW-004 private text|FOLLOW-004 partial payment|FOLLOW-004 partial balance|FOLLOW-004 current balance)' tests/followup-access.test.mjs tests/followup-questions.test.mjs tests/followup-private-access.test.mjs tests/agreement-questions.test.mjs
PLATTER_VERIFY_SHARD=archive_restore "$HOME/reap" node scripts/verification/run.mjs

mkdir -p "$HOME/retained-23"
git archive 607f3b1de72019f647876f8b25e50e5933f2d044 | tar -x -C "$HOME/retained-23"
(
 cd "$HOME/retained-23" &&
 cmp pnpm-lock.yaml "$HOME/run-platter/pnpm-lock.yaml" &&
 "$HOME/reap" corepack pnpm@10.12.4 install --frozen-lockfile &&
 "$HOME/reap" corepack pnpm@10.12.4 run build:app
)
bash "$HOME/make-retained.sh"
"$HOME/reap" node --test "$HOME/retained-ledger.test.mjs"

date -u +%Y-%m-%dT%H:%M:%SZ
node src/base/contract-docs.mjs check
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
git diff --check
git diff --cached --check
```

<details>
<summary>Local diagnostics used for timings and readback</summary>

These files live outside the checkout. The timing import adds only timers to the Node harness. The build script reads the original test body and moves the staff invitation and sign-in to the development mailbox on the same store. The ledger script adds comparisons after the final revocation.

```sh
cat > "$HOME/time-search.mjs" <<'EOF'
import { registerHooks } from 'node:module'
registerHooks({load(url,ctx,next){
 const result=next(url,ctx)
 if(!url.endsWith('/tests/harness.mjs'))return result
 return {...result,source:String(result.source)
 .replace("const entry = options.entry", `const start = performance.now()
 let count=0,sum=0
 const entry = options.entry`)
 .replace("const response = await mf.dispatchFetch(origin + path",`const before=performance.now()
      const response = await mf.dispatchFetch(origin + path`)
 .replace("return { status: response.status",`const end=performance.now(), took=end-before, time=Math.round(end-start)
      if (body?.name==='proposal.prepare') {
       sum+=took
       if(++count%100===0){console.log(time,'ms',count,'prepares last 100 ms',Math.round(sum));sum=0}
      } else if(path.startsWith('/api/platter/')) console.log(time,'ms',body?.name??path.split('?')[0],Math.round(took),'ms')
      return { status: response.status`)}
}})
EOF
cat > "$HOME/built-search-head.mjs" <<'EOF'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { harness } from './run-platter/tests/harness.mjs'
import { applyMigrations } from './run-platter/tests/d1-template.mjs'
const {PDFDocument, StandardFonts} = createRequire(process.cwd() + '/package.json')('pdf-lib')
async function run(fn){
 const root=await mkdtemp(join(tmpdir(),'built-search-'))
 let h, attempts=0
 const options={root,origin:'https://127.0.0.1',cf:false,outboundService:()=>{attempts++;throw Error('Unexpected network')}}
 const open=async(version,other={})=>{
  await h?.close()
  const dist=join(process.env.HOME,version,'dist')
  h=await harness({...options,entry:join(dist,'server/index.js'),assetsDirectory:join(dist,'client'),...other})
  return h
 }
 try{
  const app=process.env.APP??'run-platter'
  await open(app,{unclaimed:true})
  await applyMigrations(h.db)
  await open(app)
  const {owner,auth}=h
  const login=async email=>{
   await h.close()
   h=await harness({...options,owner,auth})
   const invite=await h.send('/auth/invite',{email,displayName:'Unshared sales member',role:'member',returnTo:'/app'},owner)
   assert.equal(invite.status,202)
   const member=await h.signIn(email)
   await open(app,{owner,auth})
   return {member,h}
  }
  await fn(h,login)
 }finally{
  try{await h?.close()}finally{await rm(root,{force:true,recursive:true})}
  assert.equal(attempts,0)
 }
}
EOF
cat > "$HOME/make-search.sh" <<'EOF'
{
 cat "$HOME/built-search-head.mjs"
 sed -n '/^const offer=/p;/^async function verified(/p' tests/platter.test.mjs
 sed -n '/^test(.*EDIT-016 body phrase/,/^}))/p' tests/platter.test.mjs | sed '\|await h.send(.*auth/invite|d; s/run(async h=>/run(async (h,login)=>/; s/const member=await h.signIn(/let member;({member,h}=await login(/; s/example.com\x27);result=/example.com\x27));result=/'
} > "$HOME/built-search.test.mjs"
EOF
cat > "$HOME/readback.mjs" <<'EOF'
  const {member,matches,folderQuery}=await fn(h,login)
  const {isDeepStrictEqual:equal}=await import('node:util')
  const tables=['p_proposals','p_revisions','p_acceptances','p_attachment_files','p_attachment_chunks',
   'p_attachment_search','p_personal_templates','p_resource_folders','p_folder_teams','p_proposal_folders',
   'p_proposal_folder_teams','p_proposal_filing','p_collaborators','p_team_members','p_members',
   'p_agreement_question_basis','p_audit','d1_migrations']
  const snapshot=async ()=>(await h.db.batch(tables.map(t=>h.db.prepare('SELECT * FROM '+t+' ORDER BY rowid')))).map(r=>r.results)
  const original=await snapshot()
  assert.equal(original.at(-1).at(-1).name,'0129_agreement_question_basis.sql')
  assert.equal(original[0].length,500)
  assert.equal(original[2].length,1)
  assert.equal(original[5].length,1)
  const before=(await h.state()).proposals
  assert.equal(before.length,500)
  assert.equal(before.filter(p=>p.attachmentText.includes('literal [50%_budget] review')).length,1)
  for(const version of ['prepared-24','retained-23','run-platter']){
   await open(version,{owner,auth})
   const found=await h.send(folderQuery,undefined,owner)
   assert.equal(found.status,200)
   assert.deepEqual(new Set(found.value.rows.map(r=>r.id)),new Set(matches))
   assert.deepEqual(found.value.totals,[{currency:'USD',count:3,valueCents:1080000}])
   const denied=await h.send(folderQuery,undefined,member)
   assert.equal(denied.status,200)
   assert.deepEqual(denied.value.rows,[])
   assert.equal((await h.state(member)).proposals.length,0)
   if(version!=='retained-23'){
    const current=(await h.state()).proposals
    assert.ok(equal(before,current),'owner proposal state changed on '+version)
   }
   const now=await snapshot()
   for(const [i,t] of tables.entries())assert.ok(equal(now[i],original[i]),t)
   console.log(version,'owner 3, revoked 0, retained tables unchanged',tables.length)
  }
EOF
cat > "$HOME/make-retained.sh" <<'EOF'
sed -e '1i import {archiveTemplate} from "./run-platter/tests/archive-template.mjs"\nconst template=archiveTemplate()\ntest.before(()=>template.prepare(),{timeout:180000})\ntest.after(()=>template.close())' \
    -e '/^ const root=await mkdtemp/c\ const temporary=await mkdtemp(join(tmpdir(),"search-undo-")),root=join(temporary,"store")' \
    -e '/^  await open(app,{unclaimed:true})/c\  await template.checkout(root)' \
    -e "/^  await applyMigrations(h.db)/c\  await open('prepared-24')" \
    -e '/^  await open(app)$/d' \
    -e '/^  const {owner,auth}=h/a\  await open(app,{owner,auth})' \
    -e '/^  await fn(h,login)$/r '"$HOME"'/readback.mjs' -e '/^  await fn(h,login)$/d' \
    -e '/^ const currentMember=/a\ return {member,matches,folderQuery}' \
    -e 's/await rm(root,/await rm(temporary,/' \
    "$HOME/built-search.test.mjs" > "$HOME/retained-ledger.test.mjs"
EOF
```

</details>
