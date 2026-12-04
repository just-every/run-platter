import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
const company = {
 name: 'Harborlight Studio',
 about: 'Photography for independent retailers',
 timeZone: 'America/New_York',
 email: 'studio@harborlight.example',
 website: 'https://harborlight.example',
 offers: [
  { name: 'Product photography', description: 'Pack shots for stores', price: 1200 },
  { name: 'Product photography', description: 'On-location lifestyle photographs', price: 2400 },
 ],
}

test('company setup writes durable content and a private draft before returning from the native claim', async () => {
 const draft = {
  client: { name: 'Alder Retail', email: 'purchasing@alder.example' },
  title: 'Alder spring catalogue',
  scope: 'Photograph the new product range.',
  depositPercent: 0,
  packages: [{ id: 'studio', label: 'Studio package' }],
  pricingTables: [{ optionId: 'studio', name: 'Production', lines: [
   { name: 'Studio photography', quantity: '2', unit: 'day', unitPrice: '650.00' },
   { name: 'Editing', quantity: '1', unit: 'project', unitPrice: '300.00' },
  ] }],
 }
 const h = await harness({ entry: 'src/server.ts', firstRun: company, unclaimed: true,
  auth: { FIRST_PROPOSAL: Buffer.from(JSON.stringify(draft)).toString('base64url') } })
 try {
  const profileCount = async () => (await h.db.prepare('SELECT count(*) AS n FROM p_company_profile').first()).n
  assert.equal((await h.send('/health')).status, 200)
  assert.equal(await profileCount(), 0)
  const claim = await h.send('/auth/bootstrap', { token: h.auth.SETUP_TOKEN, displayName: 'Local owner' })
  assert.equal(claim.status, 303)
  assert.equal(await profileCount(), 1, 'setup must finish before its temporary Worker stops')
  const saved = await h.db.prepare('SELECT * FROM p_proposals').first()
  assert.equal(saved.title, draft.title)
  assert.equal(saved.status, 'draft')
  assert.equal(saved.deposit_bps, 0)
  const [option] = JSON.parse(saved.options)
  assert.equal(option.cents, 160000)
  assert.deepEqual(option.tables[0].lines.map(line => line.name), ['Studio photography', 'Editing'])
  for (const table of ['p_shares', 'p_public_signing_links', 'p_mail']) {
   assert.equal((await h.db.prepare('SELECT count(*) AS n FROM '+table).first()).n, 0)
  }
  const welcome = await h.send('/')
  assert.ok(!welcome.text.includes(draft.title) && !welcome.text.includes(draft.client.email))
  assert.equal((await h.send('/api/platter/state')).status, 401)
  const owner = claim.cookie
  assert.ok(owner)
  const loaded = (await h.state(owner)).proposals.find(proposal => proposal.id === saved.id)
  assert.equal(loaded.clientName, draft.client.name)
  assert.equal(loaded.shareToken, undefined)
  await h.cmd('proposal.revise', { ...draft, id: saved.id, clientId: loaded.client_id, version: 1, title: 'Updated private draft' }, owner)
  await h.send('/health')
  assert.deepEqual((await h.db.prepare('SELECT title,status FROM p_proposals').all()).results,
   [{ title: 'Updated private draft', status: 'draft' }])

 } finally {
  await h.close()
 }
})

test('company setup uses the current owner when the original claimant left', async () => {
 const h = await harness({ entry: 'src/server.ts', firstRun: company, unclaimed: true })
 try {
  await h.db.batch([
   h.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES ('original','previous@harborlight.example','Previous owner','owner','inactive',1),('current','current@harborlight.example','Current owner','owner','active',2)"),
   h.db.prepare("INSERT INTO oa_bootstrap(singleton,claim_id,claimed_at) VALUES (1,'original',1)"),
  ])
  const welcome = await h.send('/')
  assert.equal(welcome.status, 200)
  assert.equal((await h.db.prepare('SELECT completed_by FROM oa_first_run').first())?.completed_by, 'current')
  assert.ok(welcome.text.includes(company.about))
 } finally {
  await h.close()
 }
})

test('company setup keeps its public name with the portable profile', async () => {
 const h = await harness({ entry: 'src/server.ts', firstRun: company })
 try {
  const welcome = await h.send('/')
  assert.equal(welcome.status, 200)
  const profile = await h.db.prepare('SELECT * FROM p_company_profile').first()
  assert.equal(profile?.name, company.name)
  assert.ok(welcome.text.includes('<h1>' + company.name + '</h1>'), 'the public name comes from the company profile')
 } finally {
  await h.close()
 }
})

test('company setup serves concurrent first requests and applies the content once', {timeout: 25_000}, async () => {
 const h = await harness({ entry: 'src/server.ts', firstRun: company })
 try {
  const responses = await Promise.all(Array.from({length: 12}, () => h.mf.dispatchFetch(h.origin + '/', {
   signal: AbortSignal.timeout(10_000),
  })))
  for (const response of responses) {
   assert.equal(response.status, 200)
   assert.ok((await response.text()).includes(company.about))
  }
  assert.equal((await h.db.prepare("SELECT count(*) AS n FROM p_audit WHERE action='first_run.applied'").first()).n, 1)
 } finally {
  await h.close()
 }
})

test('company setup keeps separate offers with the same name and leaves private proposal work gated', async () => {
 const h = await harness({ entry: 'src/server.ts', firstRun: company })
 try {
  const welcome = await h.send('/')
  assert.equal(welcome.status, 200)
  assert.ok(welcome.text.includes(company.about))
  assert.ok(welcome.text.includes('Product photography'))
  assert.ok(!welcome.text.includes(company.email) && !welcome.text.includes(company.website))
  assert.equal((await h.send('/api/platter/state')).status, 401)
  const otherOrigin = await h.mf.dispatchFetch('https://elsewhere.example/')
  assert.equal(otherOrigin.status, 404)
  assert.ok(!(await otherOrigin.text()).includes(company.about))
  assert.equal((await h.send('/app', undefined, h.owner)).status, 200)
  const state = await h.state()
  assert.deepEqual(state.libraryItems.filter(item => item.title === 'Product photography').map(item => item.content).sort(),
   company.offers.map(offer => offer.description).sort())
  assert.equal(state.libraryItems.length, 3)
  assert.deepEqual(state.proposals, [])
  assert.equal((await h.db.prepare('SELECT time_zone FROM p_installation_settings').first()).time_zone, company.timeZone)
  assert.equal((await h.db.prepare("SELECT count(*) AS n FROM p_audit WHERE action='first_run.applied'").first()).n, 1)
 } finally {
  await h.close()
 }
})

test('the demo opens on a lived-in studio and a send completes as mocked success',async()=>{
 const h=await harness({entry:'tests/demo-worker.ts',auth:{RER_DEMO:'1'}})
 try{
  const state=await h.state()
  assert.equal(state.clients.length,15);assert.equal(state.proposals.length,18);assert.deepEqual(state.outbox,[])
  const by=s=>state.proposals.filter(p=>p.status===s)
  assert.deepEqual(['draft','approved','sent','accepted'].map(s=>by(s).length),[4,2,4,8])
  assert.equal(by('accepted').filter(p=>p.acceptance&&p.invoice).length,6);assert.ok(state.proposals.some(p=>p.preparedByName==='Agent'&&p.status==='draft'))
  const pecan=state.proposals.find(p=>p.title==='Pecan Street Bakery · packaging refresh');assert.equal(pecan.acceptance.name,'Lucy Tran');assert.equal(pecan.acceptance.depositCents,230000)
  const page=await h.send('/app',undefined,h.owner);assert.equal(page.status,200);assert.equal(page.text.match(/<[a-z]+[^>]*\sdata-rer-name/g).length,1);assert.match(page.text,/<title>Proposals · Platter Demo<\/title>/);assert.doesNotMatch(page.text,/Demo Demo|Local development mail/)
  const ready=by('approved')[0];const share=await h.cmd('proposal.send',{id:ready.id,version:ready.version})
  const shared=await h.send(new URL(share.shareUrl).pathname,undefined,h.owner);assert.equal(shared.status,200,shared.text);assert.match(shared.text,new RegExp(ready.title))
  assert.equal((await h.state()).proposals.find(p=>p.id===ready.id).delivery,'accepted')
  const draft=by('draft')[0];await h.cmd('proposal.approve',{id:draft.id,version:draft.version,revision:draft.revision})
  const csv=await h.send(`/api/platter/invoices/${pecan.invoice.id}.csv`,undefined,h.owner);assert.equal(csv.status,200);assert.match(csv.text,/Lucy Tran|Pecan Street Bakery/)
  assert.equal((await h.state()).proposals.length,18,'the seed runs once')
 }finally{await h.close()}
})


test('hosting preflight refuses incomplete account access before any build or deployment', {timeout:30000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'platter-preflight-'))
 try{
  for(const name of ['package.json','pnpm-lock.yaml','OPERATIONS.json','RUN-LOCALLY.md','ACCEPTANCE.md','SEED-COMMAND-CONTRACT.md','OPERATIONS.md','.node-version','wrangler.jsonc','deploy.json','rer-setup.json','scripts','src','migrations'])await cp(name,join(directory,name),{recursive:true})
  await cp('examples/northwind-freight/branding.json',join(directory,'src/branding.json'))
  await symlink(resolve('node_modules'),join(directory,'node_modules'),'dir')
  const env={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'}
  const inputs=JSON.parse(await readFile('OPERATIONS.json','utf8')).requiredEnvironment
  for(const key of [...inputs,'RER_LOCAL_OPERATION','RER_LOCAL_STATE_PATH'])delete env[key]
  const runPreflight=()=>promisify(execFile)(process.execPath,[resolve('node_modules/@runeditrun/rer/global/rer.mjs'),'deploy','--non-interactive','--no-queue'],{cwd:directory,env,maxBuffer:2e6})
  await assert.rejects(runPreflight(),error=>{
   assert.equal(error.code,3)
   assert.ok((error.stdout+'\n'+error.stderr).split('\n').includes('run rer setup --answers first'))
   return true
  })
  const installer=join(directory,'.seed','installer')
  await mkdir(installer,{recursive:true,mode:0o700})
  await writeFile(join(installer,'setup-answers.json'),'{}\n',{mode:0o600})
  // With setup recorded, the hook still explains absent account input before building.
  await assert.rejects(runPreflight(),result=>{
   assert.equal(result.code,3,result.stdout+' '+result.stderr)
   const output=result.stdout+' '+result.stderr
   for(const name of inputs)assert.ok(output.split('\n').some(line=>line.includes(name)&&line.length>name.length+12),'the preflight explains each absent account input: '+output)
   assert.match(output,/rer deploy --dry-run/,'the refusal gives a command that can check the completed configuration without uploading')
   return true
  })
  assert.ok(!await stat(join(directory,'dist')).catch(()=>null),'missing inputs stop before the build')
  assert.ok(!await stat(join(directory,'.rer/deploy')).catch(()=>null),'no deployment record or private deployment secrets were created')
 }finally{await rm(directory,{recursive:true,force:true})}
})
