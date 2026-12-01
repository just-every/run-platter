import assert from 'node:assert/strict'
import { harness } from './harness.mjs'

const pagePath = '/app/reports/content-performance'
const apiPath = '/api/platter/reports/content-performance'
const rush = {id:'rush',label:'Rush delivery',unitPrice:'35',min:1,max:3,quantity:1,editable:true}
const {unitPrice: _unitPrice, ...rushItem} = {...rush,unitCents:3500}
const packages = [
 {id:'essentials',label:'Essentials',price:'100',optionalItems:[rush]},
 {id:'growth',label:'Growth',price:'200',optionalItems:[rush]},
]
const day = 86_400_000

async function staff(h, role, teams) {
 const email = `report-${role}@example.test`
 assert.equal((await h.send('/auth/invite',{email,displayName:role,role:'member',returnTo:'/app'},h.owner)).status,202)
 const cookie = await h.signIn(email)
 const { id } = await h.db.prepare('SELECT id FROM oa_operators WHERE email=?').bind(email).first()
 await h.cmd('member.set',{operatorId:id,version:0,role,teams})
 return { id, cookie }
}

async function retainedDecisions(h, {owner, sales, client, agency, studio, acme, credentials, brochure, at}) {
 const db = h.db
 const acmeProposals = [...Array.from({length:12},(_,i)=>i),18,19,20,21,22,23,24,25]
 const libraryBlock = (id, item) => ({id,type:item.kind==='section'?'text':item.kind,title:item.title,text:item.content})
 for (let i = 1; i < 100; i++) {
  const id = `content-report-${i}`
  const revision = 2
  const won = i < 18 || (i >= 40 && i < 62)
  const signed = won && i !== 17
  const reopened = i === 25
  const selectedOption = i < 12 ? 'growth' : 'essentials'
  const selectedItems = i < 6 ? [rushItem] : i === 12 ? [{...rushItem,label:'Support'}] : []
  const options = [{id:'essentials',label:'Essentials',cents:10_000,
   ...(i === 1 ? {optionalItems:[rushItem]} : i === 12 ? {optionalItems:[{...rushItem,label:'Support'}]} : {})}]
  if (i < 30) options.push({id:'growth',label:'Growth',cents:20_000,...(i < 25 ? {optionalItems:[rushItem]} : {})})
  const useAcme = acmeProposals.includes(i)
  const libraryUses = useAcme ? [['acme',acme]] : i === 30 || i === 40 ? [['credentials',credentials]] : i === 35 ? [['brochure',brochure]] : []
  if (i === 11) libraryUses.push(['acme-second',acme])
  const snapshot = {id,client_id:client.id,title:`Content fixture ${i}`,scope:'Synthetic report offer',revision,deposit_bps:2500,currency:'USD',options,
   document:{version:1,blocks:libraryUses.map(([block,item])=>libraryBlock(block,item))}}
  const staleOptions = [{id:'old-package',label:'Superseded package',cents:100}]
  const prior = {...snapshot,revision:1,options:staleOptions,document:{version:1,blocks:snapshot.document.blocks}}
  const next = {...snapshot,revision:3,options:staleOptions,document:{version:1,blocks:[]}}
  const working = reopened ? next : snapshot
  const strings = [working.title,working.scope,working.revision,signed?'accepted':reopened?'draft':'sent',JSON.stringify(working.options),JSON.stringify(working.document)]
  const writes = [
   db.prepare(`INSERT INTO p_proposals(id,client_id,title,scope,version,revision,status,deposit_bps,options,document,prepared_by,created_at,currency,sales_owner_id)
    VALUES(?,?,?,?,4,?,?,2500,?,?,?,?,'USD',?)`).bind(id,client.id,...strings,owner.email,at,i < 40 ? sales.id : owner.id),
   db.prepare('INSERT INTO p_template_sources VALUES(?,?,1)').bind(id,i < 40 ? agency.id : studio.id),
  ]
  for (const version of [prior,snapshot,...(reopened ? [next] : [])]) {
   writes.push(db.prepare(`INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency)
    VALUES(?,?,?,?,?,'USD')`).bind(id,version.revision,JSON.stringify(version),owner.email,at-1000))
  }
  if (signed) {
   const option = options.find(option=>option.id===selectedOption)
   const selection = selectedItems.map(item=>({id:item.id,label:item.label,quantity:2,unitCents:3500,totalCents:7000}))
   const total = option.cents + 7000 * selection.length
   // The agreement retains only its selected package and optional items.
   const agreement = {...snapshot,options:[option],...(selection.length ? {selection:{optionId:option.id,items:selection}} : {})}
   writes.push(db.prepare(`INSERT INTO p_acceptances(proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency)
    VALUES(?,?,?,?,?,?,?,?,?,?,'USD')`).bind(id,revision,JSON.stringify(agreement),'Fixture signer',client.email,option.id,total,total/4,at,'Agreed'))
  } else if (i !== 26) {
   writes.push(db.prepare('INSERT INTO p_outcome_records VALUES(?,?,?,?,?,?,?,?)')
    .bind(id,revision,won?'won':i%2?'declined':'lost',owner.id,'owner',owner.email,at,'Fixture decision'))
  }
  if ([1,18,26].includes(i)) {
   // A stale decision, a duplicate on the same revision, and a legacy-only loss.
   writes.push(db.prepare('INSERT INTO p_outcomes VALUES(?,?,?,?,?,?,?,?)')
    .bind(id,i===1?1:revision,'lost',owner.id,'owner',owner.email,at-1000,'Legacy decision'))
  }
  for (const [block,item] of libraryUses) {
   writes.push(db.prepare('INSERT INTO p_library_uses VALUES(?,?,?,0,1,?,?,?)').bind(id,block,item.id,item.title,item.content,item.kind))
  }
  const measure = (suffix, sourceRevision, readings, viewedAt = at - 300_000) => {
   const viewId = `${id}-${suffix}`
   writes.push(db.prepare(`INSERT INTO p_views(id,proposal_id,revision,recipient,verified,viewed_at,device) VALUES(?,?,?,?,1,?,'desktop')`)
    .bind(viewId,id,sourceRevision,client.email,viewedAt))
   for (const [key, elapsed] of Object.entries(readings)) {
    writes.push(db.prepare('INSERT INTO p_tracking_reading VALUES(?,?,?)').bind(viewId,key,elapsed))
   }
  }
  const reading = (suffix, sourceRevision, block, elapsed, viewedAt) =>
   measure(suffix,sourceRevision,{['block:'+block]:elapsed},viewedAt)
  if (i === 11) {
   reading('first',revision,'acme',20_000)
   reading('repeat',revision,'acme',40_000)
   reading('other-block',revision,'acme-second',50_000)
   reading('superseded',1,'acme',3_600_000)
  } else if (useAcme) {
   reading('measured',revision,'acme',10_000 * acmeProposals.indexOf(i))
  }
  if (i === 30) reading('expired',revision,'credentials',400_000,at-91*day)
  if (i === 40) reading('measured',revision,'credentials',35_000)
  if (i === 1) {
   measure('pricing',revision,{proposal:50_000,'package:growth':30_000,'package:essentials':10_000,
    'add-on:growth:rush':15_000,'add-on:essentials:rush':25_000})
   measure('previous-pricing',1,{proposal:90_000,'package:growth':90_000,'add-on:growth:rush':90_000})
  }
  if (i === 2) {
   // A new view has a proposal timer and a section reading. Legacy views of
   // the same revision still contribute their single visible-section totals.
   measure('pricing',revision,{proposal:60_000,pricing:55_000,'package:growth':50_000,'add-on:growth:rush':45_000})
  }
  if (i === 35) {
   // Retained provenance for a block that is absent from the decision revision.
   writes.push(db.prepare('INSERT INTO p_library_uses VALUES(?,?,?,0,1,?,?,?)').bind(id,'removed',acme.id,acme.title,acme.content,acme.kind))
   reading('removed',revision,'removed',3_600_000)
  }
  await db.batch(writes)
 }
}

export async function contentPerformanceJourney(h) {
 const owner = {id:(await h.state()).actor.id,email:h.auth.OWNER_EMAIL}
 const setup = await h.mf.dispatchFetch(h.origin+'/setup',{method:'POST',redirect:'manual',
  headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes'})
 assert.equal(setup.status,303)
 assert.equal((await h.send(apiPath)).status,401)
 assert.equal((await h.send(apiPath+'.csv')).status,401)
 const signedOut = await h.send(pagePath)
 assert.equal(signedOut.status,303)
 assert.equal(new URL(signedOut.headers.get('location'),h.origin).searchParams.get('returnTo'),pagePath)
 const report = async (cookie = h.owner) => {
  const result = await h.send(apiPath,undefined,cookie)
  assert.equal(result.status,200,result.value?.error)
  assert.equal(result.headers.get('cache-control'),'no-store')
  return result.value
 }
 assert.deepEqual(await report(),{decided:0,templates:[],packages:[],addOns:[],libraryItems:[]})

 const east = await h.cmd('team.create',{name:'East'})
 const sales = await staff(h,'sales',[east.id])
 const manager = await staff(h,'manager',[east.id])
 const viewer = await staff(h,'viewer',[east.id])
 const editor = await staff(h,'content_editor',[])
 const billing = await staff(h,'billing',[])
 const admin = await staff(h,'admin',[])
 const client = {id:(await h.cmd('client.save',{name:'Fixture client',email:'report-client@example.test'})).id,email:'report-client@example.test'}
 const source = await h.cmd('proposal.prepare',{clientId:client.id,title:'Undecided source',scope:'Fixture offer',depositPercent:'25',packages})
 const agency = await h.cmd('template.save',{id:source.id,version:1,name:'Agency retainer'})
 const studio = await h.cmd('template.save',{id:source.id,version:1,name:'Studio launch'})
 const saveItem = async (title,kind) => {
  const fields = {title,kind,content:'Synthetic library content'}
  return {...fields,...await h.cmd('library.save',fields)}
 }
 const acme = await saveItem('Acme case study','case_study')
 const credentials = await saveItem('Credentials <sample>','bio')
 const brochure = await saveItem('Unmeasured brochure','section')

 // Run one complete public proposal journey alongside the retained 99.
 const proposal = await h.cmd('template.start',{id:agency.id,version:1,clientId:client.id})
 const insert = await h.cmd('library.insert',{id:proposal.id,version:1,itemId:acme.id,itemVersion:1,mode:'detached',consent:true})
 await h.cmd('proposal.approve',{id:proposal.id,version:insert.version,revision:insert.revision})
 const { shareUrl } = await h.cmd('proposal.send',{id:proposal.id,version:insert.version+1})
 const path = new URL(shareUrl).pathname
 await h.cmd('tracking.settings',{enabled:'yes',consent:'yes',alerts:'no',quietMinutes:30,retentionDays:90})
 const view = await h.send(path+'?optionId=growth')
 const viewId = view.text.match(/data-engagement-view="([^"]+)"/)?.[1]
 assert.ok(viewId)
 assert.match(view.text,/data-engagement-detail="package:growth"/)
 assert.match(view.text,/data-engagement-detail="add-on:growth:rush"/)
 for (const section of ['package:absent','add-on:growth:absent','add-on:absent:rush']) {
  assert.equal((await h.send(path+'/engagement',{viewId,section,milliseconds:0,optionId:'growth'})).status,400)
 }
 const tracked = await h.send(path+'/engagement',{viewId,readings:{
  ['block:'+insert.blockId]:0,proposal:0,'package:growth':0,'add-on:growth:rush':0
 },optionId:'growth'})
 assert.equal(tracked.status,200)
 assert.equal((await h.send(path+'/action?name=code.request',{})).status,200)
 const mail = await h.db.prepare("SELECT body FROM p_mail WHERE proposal_id=? AND subject LIKE '%verification code%'").bind(proposal.id).first()
 const verified = await h.send(path+'/action?name=code.verify',{code:mail.body.match(/\b\d{6}\b/)[0]})
 assert.equal(verified.status,200)
 assert.equal((await h.send(path+'/action?name=accept',{name:'Fixture signer',optionId:'growth',items:[{id:'rush',quantity:2}],consent:true},verified.cookie)).status,200)
 assert.equal((await h.send(apiPath,undefined,verified.cookie)).status,401,'Client verification grants no staff report access')
 assert.equal((await h.send(apiPath+'.csv',undefined,verified.cookie)).status,401)
 await h.cmd('template.save',{id:source.id,version:1,name:'Renamed template',templateId:agency.id,templateVersion:1})
 await retainedDecisions(h,{owner,sales,client,agency,studio,acme,credentials,brochure,at:Date.now()})

 const expected = {
  decided:100,
  templates:[
   {name:'Agency retainer',won:18,lost:22,winRate:0.45,measured:20,medianMilliseconds:95_000},
   {name:'Studio launch',won:22,lost:38,winRate:22/60,measured:1,medianMilliseconds:35_000},
  ],
  packages:[
   {name:'Essentials',won:40,lost:60,offered:100,chosen:27,takeUp:0.27,measured:1,medianMilliseconds:10_000},
   {name:'Growth',won:18,lost:12,offered:30,chosen:12,takeUp:0.4,measured:3,medianMilliseconds:30_000},
  ],
  addOns:[
   {name:'Rush delivery',won:18,lost:7,offered:25,chosen:6,takeUp:0.24,measured:3,medianMilliseconds:40_000},
   {name:'Support',won:1,lost:0,offered:1,chosen:1,takeUp:1,measured:0,medianMilliseconds:null},
  ],
  libraryItems:[
   {name:'Acme case study',won:12,lost:8,measured:20,medianMilliseconds:95_000},
   {name:'Credentials <sample>',won:1,lost:1,measured:1,medianMilliseconds:35_000},
   {name:'Unmeasured brochure',won:0,lost:1,measured:0,medianMilliseconds:null},
  ],
 }
 assert.deepEqual(await report(),expected)
 assert.deepEqual(await report(admin.cookie),expected)
 const download = async (cookie = h.owner) => {
  const result = await h.send(apiPath+'.csv',undefined,cookie)
  assert.equal(result.status,200)
  assert.equal(result.headers.get('cache-control'),'no-store')
  assert.equal(result.headers.get('content-disposition'),'attachment; filename="platter-content-performance.csv"')
  return result.text
 }
 assert.equal(await download(),[
  'Category,Name,Won,Lost,Win rate,Offered,Chosen,Take-up,Measured proposals,Median reading time,Decided proposals',
  'Template,Agency retainer,18,22,45.0%,,,,20,1 min 35 s,',
  'Template,Studio launch,22,38,36.7%,,,,1,35 s,',
  'Package,Essentials,40,60,,100,27,27.0%,1,10 s,',
  'Package,Growth,18,12,,30,12,40.0%,3,30 s,',
  'Add-on,Rush delivery,18,7,,25,6,24.0%,3,40 s,',
  'Add-on,Support,1,0,,1,1,100.0%,0,No recorded reading time,',
  'Library item,Acme case study,12,8,,,,,20,1 min 35 s,',
  'Library item,Credentials <sample>,1,1,,,,,1,35 s,',
  'Library item,Unmeasured brochure,0,1,,,,,0,No recorded reading time,',
  'Total,,,,,,,,,,100',
  ''
 ].join('\r\n'))
 await h.cmd('tracking.hold',{id:'content-report-30',held:'yes',reason:'Fixture legal hold'})
 assert.deepEqual((await report()).libraryItems[1],
  {name:'Credentials <sample>',won:1,lost:1,measured:2,medianMilliseconds:217_500})
 const page = await h.send(pagePath,undefined,h.owner)
 assert.equal(page.status,200)
 assert.match(page.text,/Content and pricing performance/)
 assert.match(page.text,/100 decided proposals/)
 assert.match(page.text,/Agency retainer[\s\S]*?45\.0% win rate/)
 assert.match(page.text,/Growth[\s\S]*?40\.0% take-up/)
 assert.match(page.text,/Rush delivery[\s\S]*?24\.0% take-up/)
 assert.match(page.text,/Acme case study[\s\S]*?12 won · 8 lost[\s\S]*?1 min 35 s/)
 assert.match(page.text,/Credentials &lt;sample&gt;/)
 assert.match(page.text,/No recorded reading time/)
 assert.ok(page.text.includes(`href="${apiPath}.csv"`))
 assert.match(page.text,new RegExp(`href="${pagePath}" aria-current="page"`))
 assert.match((await h.send('/app',undefined,viewer.cookie)).text,new RegExp(`href="${pagePath}"`))
 assert.doesNotMatch((await h.send('/app',undefined,billing.cookie)).text,new RegExp(`href="${pagePath}"`))
 const noBilling = await h.send(pagePath,undefined,billing.cookie)
 assert.equal(noBilling.status,403)
 assert.doesNotMatch(noBilling.text,/Agency retainer/)
 assert.equal((await h.send(apiPath,undefined,billing.cookie)).status,403)
 assert.equal((await h.send(apiPath+'.csv',undefined,billing.cookie)).status,403)
 assert.equal((await h.send(apiPath,{},h.owner)).status,405)

 const eastReport = await report(sales.cookie)
 assert.equal(eastReport.decided,39)
 assert.deepEqual(eastReport.templates,[{name:'Agency retainer',won:17,lost:22,winRate:17/39,measured:20,medianMilliseconds:105_000}])
 for (const person of [manager,viewer]) assert.deepEqual(await report(person.cookie),eastReport)
 assert.equal((await report(editor.cookie)).decided,0)
 for (const person of [editor,sales]) await h.cmd('proposal.share',{id:proposal.id,operatorId:person.id,shared:true})
 assert.equal((await report(sales.cookie)).decided,40)
 const editorReport = await report(editor.cookie)
 assert.equal(editorReport.decided,1)
 assert.deepEqual(editorReport.templates,[{name:'Agency retainer',won:1,lost:0,winRate:1,measured:1,medianMilliseconds:0}])
 assert.deepEqual(editorReport.libraryItems,[{name:'Acme case study',won:1,lost:0,measured:1,medianMilliseconds:0}])
 assert.doesNotMatch(await download(editor.cookie),/Studio launch|Credentials/)
 assert.match(await download(editor.cookie),/Total,,,,,,,,,,1\r\n$/)
 await h.cmd('proposal.share',{id:proposal.id,operatorId:editor.id,shared:false})
 assert.equal((await report(editor.cookie)).decided,0)
 assert.doesNotMatch(await download(editor.cookie),/Agency retainer/)
 await h.cmd('tracking.erase',{id:proposal.id,confirm:'erase'})
 assert.deepEqual((await report()).libraryItems[0],
  {name:'Acme case study',won:12,lost:8,measured:19,medianMilliseconds:100_000})

 const other = await harness({auth:{OWNER_EMAIL:'owner@other.example'}})
 try {
  assert.equal((await other.send(apiPath,undefined,h.owner)).status,401)
  assert.equal((await other.send(apiPath+'.csv',undefined,h.owner)).status,401)
  assert.deepEqual((await other.send(apiPath,undefined,other.owner)).value,
   {decided:0,templates:[],packages:[],addOns:[],libraryItems:[]})
  assert.equal((await h.send(apiPath,undefined,other.owner)).status,401)
 } finally {
  await other.close()
 }
}
