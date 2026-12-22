import assert from 'node:assert/strict'
import test from 'node:test'
import { deliver,inspect,lab,rpc } from './proposal-delivery-lab.mjs'

test('Built Worker delivery — queued invitations resume once only under current policy, content and folder, and mail disabled refuses the freeze',async t=>{
 const l=await lab(t,{persistent:true,provider:'development'})
 const queue=async()=>{
  const input=await l.prepare(await l.approved())
  const saved=await l.call(deliver,input)
  assert.equal(saved.submission,'pending')
  assert.equal(saved.deliveryEvent,null)
  return input
 }
 const open=await queue(), moved=await queue(), rotated=await queue(), rule=await queue()
 const folder=await l.h.cmd('folder.save',{kind:'proposal',name:'New folder',teams:[],shareConsent:true})
 await l.h.cmd('proposal.folder',{id:moved.id,version:3,folderId:folder.id,shareConsent:true})
 assert.equal((await l.h.send('/api/platter/command',{name:'proposal.send',input:{id:rotated.id,version:3}},l.h.owner)).status,200)
 assert.equal(l.mail.length,0)
 await l.restart({MAIL_PROVIDER:'resend'})
 const pending=await l.lookup(open)
 assert.equal(pending.submission,'pending')
 assert.equal(l.mail.length,0,'Receipt lookup cannot drain the outbox')
 const results=await Promise.all([l.call(deliver,open),l.call(deliver,open)])
 assert.ok(results.every(r=>r.mailId===pending.mailId))
 assert.equal((await l.lookup(open)).submission,'accepted')
 assert.equal(l.mail.length,1)
 for(const input of [moved,rotated]) assert.equal((await l.call(deliver,input)).submission,'withheld')
 await l.h.cmd('approval.policy',{version:0,required:true,defaultRole:'manager'})
 const held=await l.call(deliver,rule)
 assert.equal(held.submission,'withheld')
 assert.deepEqual(await l.call(deliver,rule),held)
 assert.equal(l.mail.length,1)
 assert.equal(await l.count('p_mail',"status='pending'"),1,'The separate staff invitation stays untouched')
 assert.equal(await l.count('p_agent_deliveries'),4)

 // With email off nothing is frozen or queued at all.
 {
 const l=await lab(t,{provider:'none'})
 const offer=await l.approved()
 const refused=/Email is off.*\(409\) Code: mail_off\. Next: .*In-person signing.*signed outside Platter/
 await l.call(inspect,offer,l.key,refused)
 await l.call(deliver,{...offer,digest:'a'.repeat(64),operationKey:crypto.randomUUID()},l.key,refused)
 assert.equal(await l.count('p_proposals',"status='approved'"),1)
 assert.equal(await l.count('p_mail'),0)
 assert.equal(l.mail.length,0)
 }
})

test('Built Worker delivery — Stop and key deadlines also block pending mail picked up by native dispatch',async t=>{
 const l=await lab(t,{persistent:true,provider:'development'})
 const deadline=Date.now()+3600000
 const timed=await l.issue({expiresAt:deadline})
 const revoked=await l.issue()
 const inputs=[]
 for(const key of [timed,revoked,l.key]) {
  const input=await l.prepare(await l.approved(),key)
  const receipt=await l.call(deliver,input,key)
  assert.equal(receipt.submission,'pending')
  inputs.push(input)
 }
 const paths=(await l.h.state()).proposals.map(p=>({id:p.id,path:'/p/'+p.shareToken+'/action?name=code.request'}))
 await l.h.cmd('agent.revoke',{id:revoked.id})
 assert.equal(await l.count('p_mail',"held_reason='sender_not_authorized'"),1,'Revocation holds untouched mail before restart')
 await (await l.h.mf.getWorker()).scheduled({scheduledTime:new Date(deadline),cron:'*/15 * * * *'})
 await l.restart({MAIL_PROVIDER:'resend'})
 for(const [i,key] of [timed,revoked,l.key].entries()) {
  if (key===l.key) await l.h.cmd('agent.stop',{confirm:true})
  const input=inputs[i]
  assert.equal((await l.transport(rpc(deliver,input),key)).status,401)
  assert.equal((await l.transport(rpc(inspect,{operationKey:input.operationKey}),key)).status,401)
  // Native verification flushes pending mail for the same proposal. Only
  // the newly requested verification message is authorized to leave.
  assert.equal((await l.h.send(paths.find(p=>p.id===input.id).path,{})).status,200)
  assert.equal(l.mail.length,i+1)
  assert.ok(!l.mail.at(-1).text.includes('/p/') && /\b\d{6}\b/.test(l.mail.at(-1).text))
 }
 assert.equal(await l.count('p_mail',"held_reason='sender_not_authorized'"),3)
 assert.equal(await l.count('p_mail',"status='pending'"),0)
 assert.equal(await l.count('p_agent_deliveries'),3)
})

test('Built Worker delivery — the offer expires after inspection or while pending, and the sender must remain exact',async t=>{
 const l=await lab(t,{persistent:true,provider:'development'})
 const expiring=async()=>{
  const offer=await l.approved()
  const {version}=await l.h.cmd('expiry.set',{...offer,mode:'date',date:'2098-05-03'})
  return l.prepare({...offer,version})
 }
 const waiting=await expiring(), pending=await expiring(), sender=await l.prepare(await l.approved())
 for(const input of [pending,sender]) assert.equal((await l.call(deliver,input)).submission,'pending')
 await l.restart({MAIL_PROVIDER:'resend',MAIL_FROM:'changed@example.test'})
 assert.equal((await l.call(deliver,sender)).submission,'withheld')
 await l.restart({MAIL_FROM:'auth@studio.example'})
 await (await l.h.mf.getWorker()).scheduled({scheduledTime:new Date('2098-05-03T00:00:00Z'),cron:'*/15 * * * *'})
 await l.call(deliver,waiting,l.key,/expired.*409/)
 await l.lookup(waiting,l.key,/404/)
 assert.equal((await l.call(deliver,pending)).submission,'withheld')
 assert.equal(await l.count('p_proposals',"status='approved'"),1)
 assert.equal(await l.count('p_agent_deliveries'),2)
 assert.equal(l.mail.length,0)
})
