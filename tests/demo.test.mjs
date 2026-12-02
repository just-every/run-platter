import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cp, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { adapter } from '../scripts/installer/local.mjs'

test('company setup tells the installer when its currency cannot be used for new proposals', async () => {
 const directory = await mkdtemp(join(tmpdir(), 'platter-company-currency-'))
 try {
  await cp('src', join(directory, 'src'), { recursive: true })
  const path = join(directory, 'src/branding.json')
  await writeFile(path, JSON.stringify({ name: 'Harborlight Studio', primaryColor: '#1F2121', currency: 'CAD' }))
  const messages = []
  await adapter.hooks.prepare({ root: directory, input: { APP_NAME: 'Harborlight Studio', PRIMARY_COLOR: '#1F2121' },
   store: { step() {}, report(message) { messages.push(message) } } })
  assert.ok(messages.some(message => message.includes('CAD') && message.includes('USD')),
   'the installer must know the supplied currency and the currency Platter will actually quote')
  assert.equal(JSON.parse(await readFile(path, 'utf8')).currency, 'CAD', 'the shared company metadata is retained')
 } finally {
  await rm(directory, { recursive: true, force: true })
 }
})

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

test('company setup writes durable content before returning from the native claim', async () => {
 const h = await harness({ entry: 'src/server.ts', firstRun: company, unclaimed: true })
 try {
  const profileCount = async () => (await h.db.prepare('SELECT count(*) AS n FROM p_company_profile').first()).n
  assert.equal((await h.send('/health')).status, 200)
  assert.equal(await profileCount(), 0)
  assert.equal((await h.send('/auth/bootstrap', { token: h.auth.SETUP_TOKEN, displayName: 'Local owner' })).status, 303)
  assert.equal(await profileCount(), 1, 'setup must finish before its temporary Worker stops')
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
  assert.ok(welcome.text.includes('mailto:' + company.email))
  assert.ok(welcome.text.includes('href="' + company.website + '"'))
  assert.equal((await h.send('/api/platter/state')).status, 401)
  const otherOrigin = await h.mf.dispatchFetch('https://elsewhere.example/')
  assert.equal(otherOrigin.status, 404)
  assert.ok(!(await otherOrigin.text()).includes(company.email))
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
  await symlink(resolve('node_modules'),join(directory,'node_modules'),'dir')
  const env={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'}
  const inputs=JSON.parse(await readFile('OPERATIONS.json','utf8')).requiredEnvironment
  for(const key of [...inputs,'RER_LOCAL_OPERATION','RER_LOCAL_STATE_PATH'])delete env[key]
  const preflight = async () => {
   try {
    return await promisify(execFile)(process.execPath,[resolve('node_modules/@runeditrun/rer/global/rer.mjs'),'deploy','--non-interactive','--no-queue','--json'],{cwd:directory,env,maxBuffer:2e6})
   } catch (error) {
    return error
   }
  }
  const failure = result => result.stdout.trim().split('\n').map(line => JSON.parse(line)).find(event => event.event === 'error')
  const noEffects = async () => {
   assert.ok(!await stat(join(directory,'dist')).catch(()=>null),'refusal stops before the build')
   assert.ok(!await stat(join(directory,'.rer/deploy')).catch(()=>null),'no deployment record or private deployment secrets were created')
  }
  const defaults = await preflight()
  assert.equal(defaults.code,4,defaults.stdout+' '+defaults.stderr)
  assert.equal(failure(defaults).code,'seed_defaults')
  await noEffects()

  const brandingPath = join(directory,'src/branding.json'), firstRunPath = join(directory,'src/first-run.json')
  const branding = JSON.parse(await readFile(brandingPath,'utf8')), firstRun = JSON.parse(await readFile(firstRunPath,'utf8'))
  await writeFile(brandingPath,JSON.stringify({...branding,name:'Northstar Studio'}))
  await writeFile(firstRunPath,JSON.stringify({...firstRun,content:{about:'Photography for retailers',offers:[{name:'Product photography'}]}}))
  const result = await preflight()
  assert.equal(result.code,3,result.stdout+' '+result.stderr)
  const error = failure(result)
  assert.equal(error.code,'missing_input')
  for(const name of inputs)assert.ok(error.message.includes(name),'the refusal identifies the missing '+name)
  await noEffects()
 }finally{await rm(directory,{recursive:true,force:true})}
})
