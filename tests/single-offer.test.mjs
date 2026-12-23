import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './harness.mjs'

const email = 'buyer@example.test'
const title = 'Consultation'
const scope = 'One 60-minute consultation. Written report excluded.'
const label = 'CONSULT'
const amount = '100.00'

for (const [source,decision] of [['direct','accept'],['direct','decline'],['notes','accept'],['default invitation','wait']]) {
 test(`Built Worker single offer — ${source}, ${decision}`, async t => {
  const discovery = source === 'notes'
  const mail = []
  const h = await harness({
   entry:'dist/server/index.js', assetsDirectory:'dist/client', cf:false, origin:'https://studio.example',
   auth:{AUTH_LOCAL:'false', MAIL_PROVIDER:'resend', MAIL_API_KEY:crypto.randomUUID()},
   outboundService:async request => {
    assert.ok(request.url === 'https://api.resend.com/emails')
    mail.push(await request.json())
    return Response.json({id:'local-' + mail.length})
   },
  })
  t.after(() => h.close())
  const {id:clientId} = await h.cmd('client.save', {name:'Example Buyer',email})
  await h.cmd('catalog.save', {sku:label,name:title,unit:'hour',unitPrice:amount})
  const issue = scopes => h.cmd('agent.create', {label:'Offer fixture',scopes,review:'required'})
  const writer = await issue(['catalog.read','proposals.write',...(discovery ? ['discovery.write'] : [])])
  const reader = await issue(['proposals.read'])
  const finance = await issue(['settlements.read'])
  const privateValues = [writer.token,reader.token,finance.token]
  const call = async (grant,name,args,error) => {
   const response = await h.send('/api/platter/agent/mcp', {
    jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args},
   },'',{authorization:'Bearer '+grant.token,'mcp-protocol-version':'2025-06-18'})
   assert.equal(response.status,200)
   assert.ok(!/shareToken|shareUrl|\/p\/|Private Signer/.test(response.text))
   assert.ok(privateValues.every(value => !response.text.includes(value)))
   const result = response.value.result
   if (error) {
    assert.ok(result?.isError && result.content[0].text.includes(error),name)
    return
   }
   assert.ok(result && !result.isError,name)
   return JSON.parse(result.content[0].text)
  }
  const catalog = await call(writer,'read_catalog',{})
  assert.equal(catalog.currency,'USD')
  const matches = catalog.items.filter(i => i.sku===label)
  assert.equal(matches.length,1)
  const [item] = matches
  assert.deepEqual([item.sku,item.name,item.unit,item.unitCents,item.recurrence],[label,title,'hour',10000,'one-off'])
  const input = {clientId,title,scope,depositPercent:25,packages:[{id:'one',label,price:amount}]}
  const operationKey = crypto.randomUUID()
  const draft = discovery
   ? await call(writer,'prepare_from_notes',{discoveryClientId:clientId,discoveryTitle:title,discoveryDeposit:25,discoveryNotes:'[01:02] Requirement: 1 x CONSULT',operationKey})
   : await call(writer,'prepare_proposal',input)
  const {id} = draft
  const read = () => call(reader,'read_proposal',{id})
  const settlement = error => call(finance,'read_settlements',{id},error)
  await call(reader,'read_settlements',{id},'403')
  await call(finance,'read_proposal',{id},'403')
  if (discovery) {
   assert.deepEqual(draft.unmatchedRequests,[])
   const initial = await read()
   assert.equal(initial.revision,1)
   assert.deepEqual(initial.options.map(o => o.cents),[10000,10000])
   assert.equal(new Set(initial.options.map(o => o.id)).size,2)
   assert.equal(new Set(initial.options.map(o => o.label)).size,2)
   const revision = {...input,id,version:draft.version,pricingTables:[{
    optionId:'one',name:'Catalog items',lines:[{name:item.name,quantity:'1',unit:item.unit,unitPrice:amount}],
   }]}
   await call(writer,'revise_proposal',revision)
   await call(writer,'revise_proposal',revision,'409')
   assert.deepEqual(await call(writer,'prepare_from_notes',{operationKey,recoverOnly:true}),draft)
  }
  const current = await read()
  const revision = discovery ? 2 : 1
  const checkTerms = offer => {
   assert.equal(offer.revision,revision)
   assert.equal(offer.scope,scope)
   assert.equal(offer.title,title)
   assert.equal(offer.currency,'USD')
   assert.deepEqual(offer.options.map(o => [o.id,o.label,o.cents,o.optionalItems]),[['one',label,10000,undefined]])
   if (discovery) {
    const lines = offer.options[0].tables.flatMap(table => table.lines)
    assert.deepEqual(lines.map(l => [l.name,l.quantity,l.unit,l.unitPrice,l.lineTotalCents]),[[title,'1','hour',amount,10000]])
   }
  }
  const check = offer => {
   assert.equal(offer.id,id)
   assert.equal(offer.client_id,clientId)
   assert.equal(offer.deposit_bps,2500)
   checkTerms(offer)
  }
  check(current)
  assert.equal(current.version,revision)
  assert.equal(current.status,'draft')
  assert.ok(current.awaitingApproval)
  // A successful send returns private material. Only expose its status to assertions.
  const deliver = async input => (await h.send('/api/platter/command',{name:'proposal.send',input},h.owner)).status
  assert.equal(await deliver({id,version:current.version}),409)
  if (discovery) await h.cmd('proposal.approve',{id,version:current.version,revision:1},h.owner,409)
  assert.deepEqual(await call(writer,'read_catalog',{}),catalog)
  const approval = {id,version:current.version,revision}
  await h.cmd('proposal.approve',approval)
  await h.cmd('proposal.approve',approval,h.owner,409)
  const approved = await read()
  check(approved)
  assert.equal(approved.version,current.version+1)
  assert.equal(approved.approved_by,h.auth.OWNER_EMAIL)
  assert.equal(approved.status,'approved')
  assert.equal(mail.length,0)
  const mailSubject = title+' — revision '+revision
  const mailMessage = 'Example Studio to Example Buyer. CONSULT x 1, USD 100.00, deposit USD 25.00. '+scope
  const custom = source !== 'default invitation'
  const send = {id,version:approved.version,...(custom ? {mailSubject,mailMessage} : {})}
  assert.equal(await deliver({...send,version:current.version}),409)
  assert.equal(mail.length,0)
  assert.equal(await deliver(send),200)
  assert.equal(await deliver(send),409)
  assert.equal(mail.length,1)
  const [invite] = mail
  assert.deepEqual(invite.to,[email])
  assert.equal(invite.from,h.auth.MAIL_FROM)
  const owner = await h.state()
  const sent = owner.proposals.find(p => p.id===id)
  check(sent)
  assert.equal(sent.version,approved.version+1)
  assert.ok(sent.shareToken)
  privateValues.push(sent.shareToken)
  const path = '/p/'+sent.shareToken
  assert.equal(sent.invitationMessages.length,1)
  const [history] = sent.invitationMessages
  assert.equal(history.actor_id,owner.actor.id)
  assert.equal(history.revision,revision)
  assert.equal(history.recipient,email)
  // Compare privately. Assertion diagnostics must never include an invitation.
  assert.ok(invite.subject===history.subject)
  assert.ok(invite.text===history.message+(custom ? '\n\n' : '\n')+h.origin+path)
  assert.ok(!history.message.includes(sent.shareToken))
  if (custom) {
   assert.ok(history.message===mailMessage && history.subject===mailSubject)
  } else {
   assert.ok(history.subject.includes(title) && history.message.trim())
   assert.ok(!/100|25|USD|\$|CONSULT\b|60-minute|report excluded/.test(history.subject+history.message))
  }
  const page = await h.send(path)
  assert.equal(page.status,200)
  for (const text of [scope,label,'100.00','25.00']) assert.ok(page.text.includes(text),text)
  const view = await h.send(path+'/data.json')
  assert.equal(view.status,401)
  const action = (name,input,cookie) => h.send(path+'/action?name='+name,input,cookie)
  const accept = {name:'Private Signer',optionId:'one',consent:true}
  assert.equal((await action('accept',accept)).status,401)
  assert.equal((await action('code.request',{})).status,200)
  assert.deepEqual(mail.at(-1).to,[email])
  const code = mail.at(-1).text.match(/\b\d{6}\b/)?.[0]
  assert.ok(code)
  const {cookie} = await action('code.verify',{code})
  assert.ok(cookie)
  const data = await h.send(path+'/data.json',undefined,cookie)
  assert.equal(data.status,200)
  checkTerms(data.value)
  assert.equal(data.value.depositBps,2500)
  assert.deepEqual([data.value.selection.optionId,data.value.selection.totalCents,data.value.selection.depositCents],['one',10000,2500])
  const verified = await h.send(path,undefined,cookie)
  assert.equal(verified.text.match(/type="radio" name="optionId"/g)?.length,1)
  assert.ok(/<form[^>]*action="[^"]*name=decline[^"]*"[^>]*>.*?name="reason".*?<button[^>]*>.*?<\/button>.*?<\/form>/s.test(verified.text))
  assert.equal((await action('accept',{...accept,consent:false},cookie)).status,400)
  assert.equal((await action('accept',{...accept,optionId:'two'},cookie)).status,400)
  const waiting = await read()
  check(waiting)
  assert.equal(waiting.status,'sent')
  assert.equal(waiting.delivery,'accepted')
  assert.equal(waiting.acceptance,undefined)
  await settlement('404')
  if (decision==='wait') return
  const decline = {revision,reason:'Budget'}
  assert.equal((await action('decline',{...decline,revision:discovery ? 1 : 2},cookie)).status,409)
  if (decision==='decline') {
   assert.equal((await action('decline',decline,cookie)).status,410)
   assert.equal((await action('decline',decline,cookie)).status,410)
   assert.equal((await action('accept',accept,cookie)).status,410)
   const closed = await read()
   assert.equal(closed.pipelineStatus,'declined')
   assert.equal(closed.status,'withdrawn')
   assert.equal(closed.acceptance,undefined)
   // The owner is told once, with the reason and a link that needs a sign-in. The second press sends nothing.
   const told = (await h.db.prepare("SELECT m.body FROM p_mail m JOIN oa_operators o ON o.email=m.recipient AND o.role='owner' WHERE m.subject LIKE 'Proposal declined: %'").all()).results
   assert.equal(told.length,1)
   assert.match(told[0].body,/Budget/)
   assert.match(told[0].body,/\/app\/proposal\?id=/)
   assert.doesNotMatch(told[0].body,/\/p\//)
   await settlement('404')
   return
  }
  assert.equal((await action('accept',accept,cookie)).status,200)
  const buyer = (await h.send(path+'/data.json',undefined,cookie)).value
  checkTerms(buyer)
  assert.equal(buyer.status,'accepted')
  assert.equal(buyer.acceptance.email,email)
  const signed = await read()
  check(signed)
  assert.equal(signed.status,'accepted')
  const a = signed.acceptance
  for (const field of ['revision','optionId','acceptedAt','currency','totalCents','depositCents']) assert.equal(a[field],buyer.acceptance[field])
  assert.deepEqual([a.revision,a.optionId,a.currency,a.totalCents,a.depositCents],[revision,'one','USD',10000,2500])
  assert.equal((await action('accept',accept,cookie)).status,200)
  assert.equal((await action('decline',decline,cookie)).status,409)
  assert.deepEqual((await read()).acceptance,a)
  const {agreements} = await settlement()
  assert.equal(agreements.length,1)
  const [row] = agreements
  for (const field of ['revision','acceptedAt','currency','totalCents','depositCents']) assert.equal(row[field],a[field])
  assert.equal(row.id,id)
  assert.deepEqual(row.receipts,[])
  assert.deepEqual([row.netReceivedCents,row.outstandingCents,row.depositShortfallCents],[0,10000,2500])
 })
}
