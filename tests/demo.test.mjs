import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cp, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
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


test('hosting preflight uses the selected Worker for first-setup guidance and keeps dry run offline', {timeout:90000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'platter-preflight-'))
 try{
  const files=['package.json','pnpm-lock.yaml','OPERATIONS.json','RUN-LOCALLY.md','ACCEPTANCE.md','SEED-COMMAND-CONTRACT.md','OPERATIONS.md','.node-version','wrangler.jsonc','vite.config.ts','tsconfig.json','deploy.json','deploy-site.json','agent-surface.json','rer-setup.json','scripts','src','migrations','public']
  for(const name of files)await cp(name,join(directory,name),{recursive:true})
  await cp('examples/northwind-freight/branding.json',join(directory,'src/branding.json'))
  await symlink(resolve('node_modules'),join(directory,'node_modules'),'dir')
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(?:CLOUDFLARE_|CF_|RER_|MAIL_|OWNER_EMAIL$|FIRST_PROPOSAL$)/.test(key)))
  Object.assign(env,{CI:'true',WRANGLER_SEND_METRICS:'false'})
  const edge=join(directory,'provider-edge.mjs')
  await writeFile(edge,`
   globalThis.fetch = async (input, init = {}) => {
    const {origin,pathname} = new URL(input)
    if (process.env.FIXTURE_OFFLINE || origin !== 'https://api.cloudflare.com' || (init.method ?? 'GET') !== 'GET')
     throw Error('Unexpected provider call')
    if (pathname.endsWith('/workers/scripts/platter-fixture/settings'))
     return process.env.FIXTURE_EXISTING
      ? Response.json({success:true,errors:[],result:{bindings:[]}})
      : Response.json({success:false,errors:[{code:100,message:'missing'}]},{status:404})
    if (pathname.endsWith('/workers/scripts/platter-fixture/secrets') && process.env.FIXTURE_EXISTING)
     return Response.json({success:true,errors:[],result:[{name:'OWNER_EMAIL',type:'secret_text'}]})
    if (pathname.endsWith('/workers/subdomain'))
     return Response.json({success:true,errors:[],result:{subdomain:'fixture-account'}})
    throw Error('Unexpected provider read')
   }
  `)
  const run=(flags=[],bindings={})=>promisify(execFile)(process.execPath,['--import',edge,resolve('node_modules/@runeditrun/rer/global/rer.mjs'),
   'deploy','--environment','fixture','--non-interactive','--no-queue',...flags],{cwd:directory,env:{...env,...bindings},maxBuffer:2e6})

  await assert.rejects(run(),error=>{
   assert.equal(error.code,3)
   const output=error.stdout+'\n'+error.stderr
   for(const name of ['CLOUDFLARE_ACCOUNT_ID','CLOUDFLARE_API_TOKEN'])assert.ok(output.includes(name))
   assert.match(output,/rer deploy --dry-run/)
   assert.doesNotMatch(output,/run rer setup --answers first/)
   return true
  })
  const account={CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),CLOUDFLARE_API_TOKEN:'fixture-only'}
  await assert.rejects(run([],account),error=>{
   assert.equal(error.code,3)
   assert.ok((error.stdout+'\n'+error.stderr).split('\n').includes('run rer setup --answers first'))
   return true
  })
  // An existing Worker gets as far as the normal driver's committed-source
  // check. This fixture deliberately has no Git commit or local setup.
  await assert.rejects(run([],{...account,FIXTURE_EXISTING:'yes',MAIL_PROVIDER:'none'}),error=>{
   assert.equal(error.code,4)
   const output=error.stdout+'\n'+error.stderr
   assert.match(output,/this checkout has none\. Commit the source with Git/)
   assert.doesNotMatch(output,/run rer setup --answers first/)
   return true
  })
  assert.ok(!await stat(join(directory,'dist')).catch(()=>null),'real preflight refusals precede the build')
  assert.ok(!await stat(join(directory,'.rer/deploy')).catch(()=>null),'preflight does not create deployment state')

  const {stdout,stderr}=await run(['--dry-run'],{...account,FIXTURE_OFFLINE:'yes'})
  assert.match(stdout+stderr,/local dry run complete/)
  assert.doesNotMatch(stdout+stderr,/run rer setup --answers first/)
  assert.ok(!await stat(join(directory,'.seed/installer/setup-answers.json')).catch(()=>null))
 }finally{await rm(directory,{recursive:true,force:true})}
})
