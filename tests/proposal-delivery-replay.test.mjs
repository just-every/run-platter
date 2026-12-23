import assert from 'node:assert/strict'
import test from 'node:test'
import { deliver,endpoint,headers,inspect,lab,rpc } from './proposal-delivery-lab.mjs'

test('Built Worker delivery — lost MCP body, restart, exact replay, later client decline and key custody',async t=>{
 const l=await lab(t,{persistent:true})
 const offer=await l.approved(), input=await l.prepare(offer)
 await l.lookup(input,l.key,/404/)
 const res=await l.h.mf.dispatchFetch(l.h.origin+endpoint,{method:'POST',headers:headers(l.key),body:JSON.stringify(rpc(deliver,input))})
 // Drop the response at the HTTP client. No receipt fields available to the caller.
 assert.equal(res.status,200)
 await res.body.cancel()
 assert.equal(l.mail.length,1)
 await l.restart()
 const original=await l.lookup(input)
 assert.equal(original.id,offer.id)
 assert.equal(original.submission,'accepted')
 assert.equal(original.clientResponse,'none_recorded')
 assert.deepEqual(await l.call(deliver,Object.fromEntries(Object.entries(input).reverse())),original)
 for(const change of [{revision:2},{version:3},{digest:'f'.repeat(64)}]) {
  await l.call(deliver,{...input,...change},l.key,/different input.*409/)
 }
 const other=await l.issue()
 await l.lookup(input,other,/404/)
 await l.call(deliver,input,other,/409/)
 await l.call(deliver,{...input,operationKey:crypto.randomUUID()},l.key,/409/)
 assert.equal(l.mail.length,1)
 assert.equal(await l.count('p_shares'),1)
 const current=(await l.h.state()).proposals.find(p=>p.id===input.id)
 assert.ok(current.shareToken && l.mail[0].text.endsWith('/p/'+current.shareToken))
 const path='/p/'+current.shareToken
 const act=(name,args,cookie)=>l.h.send(path+'/action?name='+name,args,cookie)
 assert.equal((await act('code.request',{})).status,200)
 const code=l.mail.at(-1).text.match(/\b\d{6}\b/)?.[0]
 assert.ok(code)
 const {cookie}=await act('code.verify',{code})
 assert.ok(cookie)
 const view=await l.h.send(path+'/data.json',undefined,cookie)
 assert.equal(view.status,200)
 assert.deepEqual([view.value.revision,view.value.scope,view.value.terms,view.value.selection.totalCents,view.value.selection.depositCents],
  [1,l.fields.scope,l.fields.terms,10000,2500])
 assert.equal((await act('decline',{revision:1,reason:'Private reason'},cookie)).status,410)
 const updated=await l.lookup(input)
 assert.equal(original.reminders.willSend,false)
 assert.deepEqual(updated,{...original,clientResponse:'declined',withdrawn:true,
  reminders:{revision:1,willSend:false,missing:'The buyer declined the offer.',who:'No one. A new revision needs its own schedule.'}})
 assert.deepEqual(await l.call(deliver,input),updated)
 assert.deepEqual(l.mail.slice(2).map(m=>[[m.to].flat(),m.subject.split(':')[0]]),[[['owner@studio.example'],'Proposal declined']],'One notice to the owner follows the invitation and verification mail')
 assert.equal(l.mail.length,3)
 assert.equal(await l.count('p_acceptances'),0)
 await l.h.cmd('agent.revoke',{id:l.key.id})
 assert.equal((await l.transport(rpc(inspect,{operationKey:input.operationKey}))).status,401)
})

test('Built Worker delivery — simultaneous MCP calls and human send contend on the native freeze',async t=>{
 const l=await lab(t)
 const {call,h,mail,transport,count}=l
 const first=await l.prepare(await l.approved())
 const replies=await Promise.all([call(deliver,first),call(deliver,first)])
 assert.equal(replies[0].mailId,replies[1].mailId)
 assert.equal(mail.length,1)
 const a=await l.prepare(await l.approved()), b=await l.prepare(await l.approved())
 const conflict=await Promise.all([a,b].map(input=>transport(rpc(deliver,{...input,operationKey:a.operationKey}))))
 const failures=conflict.filter(r=>r.value.result?.isError)
 assert.equal(failures.length,1)
 assert.match(failures[0].value.result.content[0].text,/different input.*409/)
 const winner=await l.lookup(a)
 assert.ok([a.id,b.id].includes(winner.id))
 assert.equal(mail.length,2)
 assert.equal(await count('p_proposals',"status='approved'"),1)
 const race=await l.approved(), attempt=await l.prepare(race)
 const [machine,human]=await Promise.all([
  transport(rpc(deliver,attempt)),h.send('/api/platter/command',{name:'proposal.send',input:race},h.owner),
 ])
 assert.ok([200,409].includes(human.status))
 assert.ok(machine.value.result)
 assert.equal(Boolean(machine.value.result.isError),human.status===200)
 if (human.status===200) {
  assert.match(machine.value.result.content[0].text,/409/)
  await l.lookup(attempt,l.key,/404/)
 } else assert.equal((await l.lookup(attempt)).submission,'accepted')
 assert.equal(await count('p_agent_deliveries'),human.status===200?2:3)
 for(const table of ['p_invitation_messages','p_mail','p_shares']) assert.equal(await count(table),3)
 assert.equal(await count('p_webhook_events',"type='proposal.sent'"),3)
 assert.equal(await count('p_audit',"action='proposal.send'"),3)
 assert.equal(mail.length,3)
})

test('Built Worker delivery — in-flight evidence and ambiguous or rejected transport never auto-resend',async t=>{
 const started=Promise.withResolvers(), release=Promise.withResolvers()
 const l=await lab(t,{persistent:true,respond:async n=>{
  if(n===1) {
   started.resolve()
   await release.promise
   return new Response(null,{status:503})
  }
  return new Response(null,{status:422})
 }})
 const first=await l.prepare(await l.approved())
 const submit=l.call(deliver,first)
 try {
  await Promise.race([started.promise,submit.then(()=>assert.fail('Expected network submission'))])
  const claimed=await l.lookup(first)
  assert.equal(claimed.submission,'sending')
  assert.match(claimed.next,/unknown/)
  assert.deepEqual(await l.call(deliver,first),claimed)
  assert.equal(l.mail.length,1)
 } finally {release.resolve()}
 const held=await submit
 assert.equal(held.submission,'uncertain')
 assert.equal(held.deliveryEvent,null)
 const second=await l.prepare(await l.approved())
 const rejected=await l.call(deliver,second)
 assert.equal(rejected.submission,'rejected')
 assert.equal(rejected.deliveryEvent,null)
 assert.match(rejected.next,/Do not retry/)
 await l.restart()
 for(const [input,receipt] of [[first,held],[second,rejected]]) {
  assert.deepEqual(await l.lookup(input),receipt)
  assert.deepEqual(await l.call(deliver,input),receipt)
 }
 assert.equal(l.mail.length,2)
})

test('Built Worker delivery — signed suppression after preview blocks a different proposal for the same mailbox',async t=>{
 const l=await lab(t)
 const first=await l.prepare(await l.approved())
 const second=await l.prepare(await l.approved())
 await l.call(deliver,first)
 await l.event(1,'suppressed')
 const evidence=await l.lookup(first)
 assert.deepEqual([evidence.submission,evidence.deliveryEvent],['accepted','rejected'])
 assert.match(evidence.next,/Stop/)
 await l.call(deliver,second,l.key,/suppressed.*409/)
 await l.lookup(second,l.key,/404/)
 assert.equal(await l.count('p_proposals',"status='approved'"),1)
 assert.equal(await l.count('p_shares'),1)
 assert.equal(l.mail.length,1)
})
