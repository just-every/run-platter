import assert from 'node:assert/strict'

const view = 'view=sales-performance'
const api = '/api/platter/pipeline?' + view
const page = '/app?' + view
const csv = '/api/platter/pipeline.csv?' + view
const day = 86_400_000
const notRecorded = 'Not recorded'
const offer = clientId => ({ clientId, title: 'Synthetic studio offer', scope: 'Reviewed studio services',
 optionOne: 'Project', priceOne: '1000', optionTwo: 'Extended', priceTwo: '4000', depositPercent: '25' })

export async function openWorkspace(h) {
 const response = await h.mf.dispatchFetch(h.origin + '/setup', {
  method:'POST', headers:{ origin:h.origin, cookie:h.owner, 'content-type':'application/x-www-form-urlencoded' },
  body:'confirm=yes', redirect:'manual',
 })
 assert.equal(response.status, 303)
}

async function person(h, role, name, teams = []) {
 const email = name.toLowerCase().replaceAll(' ', '-') + '@example.test'
 assert.equal((await h.send('/auth/invite', { email, displayName:name, role:'member', returnTo:'/app' }, h.owner)).status, 202)
 const cookie = await h.signIn(email)
 const { id } = await h.db.prepare('SELECT id FROM oa_operators WHERE email=?').bind(email).first()
 await h.cmd('member.set', { operatorId:id, role, teams, version:0 })
 return { id, cookie }
}

async function decisionFixture(h, owner, east, west) {
 const [established, startup, restricted] = await Promise.all(['Established','Startup','Restricted segment'].map((segment, index) =>
  h.cmd('client.save', { name:'Synthetic studio ' + index, email:'studio-' + index + '@example.test', segment })))
 const draft = await h.cmd('proposal.prepare', offer(established.id))
 const template = await h.cmd('template.save', { id:draft.id, version:1, name:'Agency retainer' })
 await h.cmd('template.save', { id:draft.id, version:1, templateId:template.id, templateVersion:1, name:'Retainer (renamed)' })
 const profiles = [
  { owner:east, name:'East sales', client:established, service:'Brand', templateId:template.id, date:'2099-03-31T23:00:00Z',
   currency:'USD', value:100000, signs:[1,1,1,1,3,3,3,3], pay:[0,2,4,6], losses:[['Budget',7],['Timing',5]] },
  { owner:east, name:'East sales', client:startup, service:'Delivery', templateId:template.id, date:'2099-04-01T00:00:00Z',
   currency:'USD', value:200000, signs:Array(10).fill(6), pay:Array(5).fill(8), losses:[['Budget',3],['Fit',7]] },
  { owner:west, name:'West sales', client:startup, service:'Brand', templateId:'starter:consultancy', date:'2099-02-01T12:00:00Z',
   currency:'AUD', value:300000, signs:[null,4,4,4], pay:[1,1], override:true, losses:[['Budget',10],['',5]] },
  { owner, name:'Studio owner', client:established, service:'Delivery', templateId:'starter:consultancy', date:'2099-06-30T23:00:00Z',
   currency:'USD', value:400000, signs:Array(15).fill(10), pay:Array(15).fill(12), losses:[['Fit',5]] },
  { owner:null, name:null, client:restricted, service:'Restricted <service>', date:'2099-07-01T00:00:00Z',
   currency:'USD', value:500000, signs:[], pay:[], losses:[['No capacity',20]] },
 ]
 const db = h.db, ids = []
 const receipt = (id, key, revision, currency, receivedOn) =>
  db.prepare("INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,reference,received_on,recorded_by,recorded_at) VALUES(?,?,?,?,2500,'check','fixture',?,?,?)")
   .bind(id + '-' + key, id, revision, currency, receivedOn, owner.id, Date.parse('2100-01-01'))
 for (const [group, profile] of profiles.entries()) {
  const reasons = profile.losses.flatMap(([name,count]) => Array(count).fill(name))
  const count = profile.signs.length + Number(Boolean(profile.override)) + reasons.length
  assert.equal(count, 20)
  const at = Date.parse(profile.date), groupIds = []
  const options = JSON.stringify([{ id:'one', label:'Project', cents:profile.value }, { id:'two', label:'Extended', cents:400000 }])
  for (let i = 0; i < count; i++) {
   const id = `decision-${group}-${i}`, signed = i < profile.signs.length, override = profile.override && i === profile.signs.length
   const prepared = at - 20 * day, rev = 2
   const content = { id, client_id:profile.client.id, title:'Synthetic decision ' + id, scope:'Studio services', deposit_bps:2500, currency:profile.currency, options:JSON.parse(options) }
   const before = JSON.stringify({ ...content, revision:1 })
   const snapshot = JSON.stringify({ ...content, revision:rev })
   const writes = [
    db.prepare('INSERT INTO p_proposals(id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at,currency,sales_owner_id,sales_owner_name) VALUES(?,?,?,?,4,?,?,2500,?,?,?,?,?,?)')
     .bind(id, profile.client.id, content.title, content.scope, rev, signed ? 'accepted' : 'sent', options, 'Fixture', prepared, profile.currency, profile.owner?.id ?? null, profile.name),
    db.prepare("INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency) VALUES(?,?,?,'Fixture',?,?),(?,?,?,'Fixture',?,?)")
     .bind(id, 1, before, prepared, profile.currency, id, rev, snapshot, prepared + day, profile.currency),
    db.prepare('INSERT INTO p_proposal_services(proposal_id,service,version) VALUES(?,?,1)').bind(id, profile.service),
   ]
   if (profile.templateId) {
    writes.push(db.prepare('INSERT INTO p_template_sources VALUES(?,?,1)').bind(id, profile.templateId))
   }
   const outcome = (table, revision, kind, reason) =>
    db.prepare(`INSERT INTO ${table}(proposal_id,revision,kind,actor_id,actor_role,actor_email,occurred_at,reason) VALUES(?,?,?,?,'owner',?,?,?)`)
     .bind(id, revision, kind, owner.id, h.auth.OWNER_EMAIL, at, reason)
   if (signed) {
    const paper = group === 2 && i === 1
    const recordedAt = paper ? at + 100 * day : at
    writes.push(db.prepare("INSERT INTO p_acceptances(proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency) VALUES(?,?,?,'Synthetic signer','signer@example.test','one',?,?,?,'Yes',?)")
     .bind(id, rev, snapshot, profile.value, profile.value / 4, recordedAt, profile.currency))
    if (paper) {
     const fileId = id + '-paper'
     writes.push(db.prepare("INSERT INTO p_attachment_files VALUES(?,'signed.pdf','application/pdf',0,?,?)").bind(fileId, '0'.repeat(64), recordedAt),
      db.prepare('INSERT INTO p_paper_acceptances VALUES(?,?,?,?,?)').bind(id, fileId, profile.date.slice(0,10), h.auth.OWNER_EMAIL, recordedAt))
    }
    if (profile.signs[i] !== null) {
     writes.push(db.prepare("INSERT INTO p_expiry(proposal_id,mode,sent_at) VALUES(?,'never',?)").bind(id, at - day * profile.signs[i]))
    }
    const paymentDate = days => new Date(at + day * days).toISOString().slice(0, 10)
    if (i < profile.pay.length) writes.push(receipt(id, 'first', rev, profile.currency, paymentDate(profile.pay[i])))
    if (group === 0 && i === 1) {
     writes.push(receipt(id, 'later', rev, profile.currency, paymentDate(9)), receipt(id, 'predates', rev, profile.currency, paymentDate(-1)),
      receipt(id, 'older-revision', 1, profile.currency, paymentDate(0)), receipt(id, 'different-currency', rev, 'AUD', paymentDate(0)))
    }
    if (group === 2 && i === 2) writes.push(receipt(id, 'undated', rev, profile.currency, null))
    if (group === 0 && i === 0) writes.push(outcome('p_outcomes', rev, 'lost', 'Superseded reason'))
   } else {
    const reason = override ? 'Manual win' : reasons[i - profile.signs.length - Number(Boolean(profile.override))]
    const legacy = group === 2 && i === 19
    writes.push(outcome(legacy ? 'p_outcomes' : 'p_outcome_records', rev, override ? 'won' : i % 2 ? 'lost' : 'declined', reason))
    if (group === 2 && i === 18) writes.push(outcome('p_outcomes', rev, 'lost', 'Superseded reason'))
   }
   await db.batch(writes)
   groupIds.push(id)
  }
  ids.push(groupIds)
 }
 // A historical loss cannot be counted against a different current revision.
 await h.cmd('proposal.revise', { ...offer(established.id), id:draft.id, version:1 })
 await h.db.prepare("INSERT INTO p_outcomes VALUES(?,1,'lost',?,'owner',?,?,'Reopened')")
  .bind(draft.id, owner.id, h.auth.OWNER_EMAIL, Date.parse(profiles[0].date)).run()
 return { ids, draft, established, template }
}

function expected(decided, won, medianSignDays, signedSamples, medianPayDays, paidSamples, values, reasons) {
 return { decided, won, lost:decided-won, winRate:decided ? won/decided : null, medianSignDays, signedSamples, medianPayDays, paidSamples,
  averageValues:Object.entries(values).map(([currency,[count,cents]]) => ({ currency, count, cents })),
  lossReasons:Object.keys(reasons).sort().map(reason => ({ reason, count:reasons[reason] })),
 }
}

export async function salesPerformanceJourney(h) {
 await openWorkspace(h)
 const [eastTeam, westTeam] = await Promise.all(['East', 'West'].map(name => h.cmd('team.create', { name })))
 const owner = { id:(await h.state()).actor.id, cookie:h.owner }
 const sales = await person(h, 'sales', 'East sales', [eastTeam.id])
 const west = await person(h, 'sales', 'West sales', [westTeam.id])
 const manager = await person(h, 'manager', 'East manager', [eastTeam.id])
 const viewer = await person(h, 'viewer', 'West viewer', [westTeam.id])
 const admin = await person(h, 'admin', 'Studio admin')
 const billing = await person(h, 'billing', 'Studio billing')
 const editor = await person(h, 'content_editor', 'Studio editor')
 const { ids, draft, established, template } = await decisionFixture(h, owner, sales, west)

 const read = async (filters = '', cookie = h.owner) => {
  const response = await h.send(api + filters, undefined, cookie)
  assert.equal(response.status, 200, response.text)
  return response.value
 }
 const total = expected(100,38,6,36,12,26,{AUD:[5,320000],USD:[33,266667]},{Budget:20,Fit:12,'No capacity':20,[notRecorded]:5,Timing:5})
 const east = expected(40,18,6,18,8,9,{USD:[18,155556]},{Budget:10,Fit:7,Timing:5})
 const westOnly = expected(20,5,4,3,1,2,{AUD:[5,320000]},{Budget:10,[notRecorded]:5})
 const studio = expected(20,15,10,15,12,15,{USD:[15,400000]},{Fit:5})
 const restricted = expected(20,0,null,0,null,0,{},{'No capacity':20})
 const brand = expected(40,13,3,11,1.5,6,{AUD:[5,320000],USD:[8,100000]},{Budget:17,[notRecorded]:5,Timing:5})
 const delivery = expected(40,25,10,25,12,20,{USD:[25,320000]},{Budget:3,Fit:12})
 const consultancy = expected(40,20,10,18,12,17,{AUD:[5,320000],USD:[15,400000]},{Budget:10,Fit:5,[notRecorded]:5})
 const groupings = {
  owner:{ 'East sales':east, 'West sales':westOnly, 'Studio owner':studio, [notRecorded]:restricted },
  template:{ 'Agency retainer':east, Consultancy:consultancy, 'No template recorded':restricted },
  service:{ Brand:brand, Delivery:delivery, 'Restricted <service>':restricted },
  segment:{
   Established:expected(40,23,10,23,12,19,{USD:[23,295652]},{Budget:7,Fit:5,Timing:5}),
   Startup:expected(40,15,6,13,8,7,{AUD:[5,320000],USD:[10,200000]},{Budget:13,Fit:7,[notRecorded]:5}),
   'Restricted segment':restricted,
  },
  quarter:{ '2099-Q1':brand, '2099-Q2':delivery, '2099-Q3':restricted },
 }
 for (const [groupBy, rows] of Object.entries(groupings)) {
  const report = await read('&groupBy=' + groupBy)
  assert.deepEqual(report.overall, total)
  assert.deepEqual(Object.fromEntries(report.rows.map(({ key, label, ...metrics }) => [label, metrics])), rows, groupBy)
 }
 const filtered = await read('&groupBy=service&quarter=2099-Q1')
 assert.deepEqual(filtered.overall, brand)
 assert.deepEqual(filtered.rows, [{ key:'Brand', label:'Brand', ...brand }])
 assert.deepEqual(filtered.quarters, ['2099-Q3','2099-Q2','2099-Q1'])
 const exported = await h.send(csv + '&groupBy=service&quarter=2099-Q1', undefined, admin.cookie)
 assert.equal(exported.status, 200)
 assert.deepEqual(exported.text.trimEnd().split('\r\n').slice(1), [
  'Overall,40,13,27,32.5%,3,11,1.5,6,AUD 3200.00 (5) · USD 1000.00 (8),Budget (17) · Not recorded (5) · Timing (5)',
  'Brand,40,13,27,32.5%,3,11,1.5,6,AUD 3200.00 (5) · USD 1000.00 (8),Budget (17) · Not recorded (5) · Timing (5)',
 ])
 assert.ok((await h.send('/api/platter/audit?action=report.export&subject=sales-performance', undefined, h.owner)).value.rows.some(row => row.actor_id === admin.id))
 assert.deepEqual((await read('', admin.cookie)).overall, total)
 assert.equal((await read('&groupBy=template', admin.cookie)).rows.find(row => row.label === 'Agency retainer').decided, 40)
 const salesTemplates = await read('&groupBy=template', sales.cookie)
 assert.deepEqual(salesTemplates.rows, [{key:'restricted', label:'Restricted template', ...east}])
 const templateFolder = await h.cmd('folder.save', { kind:'template', name:'Sales templates', teams:[westTeam.id], shareConsent:true })
 await h.cmd('template.save', { id:draft.id, version:2, templateId:template.id, templateVersion:2,
  name:'Retainer (renamed)', shared:true, folderId:templateFolder.id, shareConsent:true })
 assert.deepEqual(await read('&groupBy=template', sales.cookie), salesTemplates)
 await h.cmd('folder.save', { id:templateFolder.id, version:1, name:'Sales templates', teams:[eastTeam.id], shareConsent:true })
 assert.deepEqual((await read('&groupBy=template', sales.cookie)).rows, [{key:template.id, label:'Agency retainer', ...east}])
 assert.deepEqual((await read('', sales.cookie)).overall, east)
 assert.deepEqual((await read('', manager.cookie)).overall, east)
 assert.deepEqual((await read('', viewer.cookie)).overall, westOnly)
 assert.deepEqual((await read('', west.cookie)).overall, westOnly)
 const hiddenQuarter = await read('&groupBy=service&quarter=2099-Q3', sales.cookie)
 assert.deepEqual(hiddenQuarter.quarters, ['2099-Q2','2099-Q1'])
 assert.deepEqual(hiddenQuarter.overall, expected(0,0,null,0,null,0,{},{}))
 assert.deepEqual(hiddenQuarter.rows, [])

 await h.cmd('proposal.share', { id:ids[3][19], operatorId:manager.id })
 await h.cmd('proposal.share', { id:ids[3][0], operatorId:viewer.id })
 await h.cmd('proposal.share', { id:ids[4][0], operatorId:sales.id })
 assert.deepEqual((await read('', manager.cookie)).overall, expected(41,18,6,18,8,9,{USD:[18,155556]},{Budget:10,Fit:8,Timing:5}))
 assert.deepEqual((await read('', viewer.cookie)).overall, expected(21,6,4,4,1,3,{AUD:[5,320000],USD:[1,400000]},{Budget:10,[notRecorded]:5}))
 assert.deepEqual((await read('', sales.cookie)).overall, expected(41,18,6,18,8,9,{USD:[18,155556]},{Budget:10,Fit:7,'No capacity':1,Timing:5}))
 const folder = await h.cmd('folder.save', { kind:'proposal', name:'West only', teams:[westTeam.id], shareConsent:true })
 await h.cmd('proposal.folder', { id:ids[4][0], version:4, folderId:folder.id, shareConsent:true })
 assert.deepEqual((await read('', sales.cookie)).overall, east)
 const html = await h.send(page + '&groupBy=service', undefined, sales.cookie)
 assert.equal(html.status, 200, html.text)
 assert.match(html.text, /45\.0%/)
 assert.doesNotMatch(html.text, /Restricted|No capacity|2099-Q3|Download sales performance CSV/)
 const salesState = await h.state(sales.cookie)
 assert.ok(salesState.clients.every(client => !Object.hasOwn(client, 'segment')))
 assert.ok(salesState.proposals.every(proposal => !proposal.service?.includes('Restricted')))
 await h.cmd('proposal.share', { id:ids[3][0], operatorId:viewer.id, shared:false })
 assert.deepEqual((await read('', viewer.cookie)).overall, westOnly)
 await h.cmd('member.set', { operatorId:manager.id, role:'manager', teams:[westTeam.id], version:1 })
 assert.deepEqual((await read('', manager.cookie)).overall, expected(21,5,4,3,1,2,{AUD:[5,320000]},{Budget:10,Fit:1,[notRecorded]:5}))
 for (const user of [billing,editor]) {
  assert.doesNotMatch((await h.send('/app', undefined, user.cookie)).text, /Sales performance/)
  for (const path of [api,page,csv]) assert.equal((await h.send(path, undefined, user.cookie)).status, 403)
 }
 for (const user of [sales,manager,viewer]) assert.equal((await h.send(csv, undefined, user.cookie)).status, 403)
 assert.equal((await h.send(api)).status, 401)
 assert.equal((await h.send(page)).status, 303)
 const credential = await h.cmd('agent.create', { label:'Synthetic testing agent' })
 assert.equal((await h.send(api, undefined, '', { authorization:'Bearer ' + credential.token })).status, 401)
 for (const filter of ['&groupBy=constructor','&quarter=2099-Q5']) assert.equal((await h.send(api+filter, undefined, h.owner)).status, 400)

 await h.cmd('client.segment', { id:established.id, version:1, segment:'Enterprise' }, sales.cookie, 403)
 await h.cmd('client.segment', { id:established.id, version:1, segment:'Enterprise' })
 await h.cmd('client.segment', { id:established.id, version:1, segment:'Stale' }, h.owner, 409)
 assert.equal((await read('&groupBy=segment')).rows.find(row => row.label === 'Enterprise').decided, 40)
 const accepted = ids[0][0], history = await h.db.prepare('SELECT snapshot FROM p_acceptances WHERE proposal_id=?').bind(accepted).first()
 await h.cmd('proposal.service', { id:accepted, serviceVersion:1, service:'Strategy' }, viewer.cookie, 403)
 await h.cmd('proposal.service', { id:accepted, serviceVersion:1, service:'Strategy' }, sales.cookie)
 await h.cmd('proposal.service', { id:accepted, serviceVersion:1, service:'Stale' }, sales.cookie, 409)
 assert.equal((await read('&groupBy=service')).rows.find(row => row.label === 'Strategy').won, 1)
 assert.deepEqual(await h.db.prepare('SELECT snapshot FROM p_acceptances WHERE proposal_id=?').bind(accepted).first(), history)
 assert.ok((await h.send('/api/platter/audit?action=proposal.service&subject='+accepted, undefined, h.owner)).value.rows.some(row => row.actor_id === sales.id))
 const starterOffer = ids[2][0]
 await h.cmd('proposal.service', { id:starterOffer, serviceVersion:1, service:'' }, west.cookie)
 const services = await read('&groupBy=service', west.cookie)
 assert.equal(services.rows.find(row => row.label === 'Business assessment and recommendations').decided, 1)
 await h.cmd('proposal.service', { id:draft.id, serviceVersion:null, service:'Missing version' }, h.owner, 400)
 assert.ok((await h.send('/app/proposal?id='+draft.id, undefined, h.owner)).text.includes('Save service'))
}

export async function browserOffer(h) {
 const client = await h.cmd('client.save', { name:'Synthetic studio', email:'browser-studio@example.test' })
 const draft = await h.cmd('proposal.prepare', offer(client.id))
 await h.cmd('proposal.approve', { id:draft.id, version:1, revision:1 })
 await h.cmd('proposal.send', { id:draft.id, version:2 })
 await h.cmd('proposal.lose', { id:draft.id, version:3, reason:'Budget', notice:false })
 return draft
}
