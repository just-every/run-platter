import assert from 'node:assert/strict'
import test from 'node:test'
import { buyer,deliver,inspect,lab,rpc } from './proposal-delivery-lab.mjs'

async function requestMoreTime(l,title,locale='en'){
 const {id}=await l.draft({title})
 await l.h.cmd('proposal.locale',{id,version:1,locale})
 const offer=await l.approve({id,revision:1,version:2})
 const {shareUrl}=await l.h.cmd('proposal.send',offer)
 const {version}=await l.h.cmd('expiry.set',{id,version:4,mode:'date',date:'2020-01-01'})
 const action=new URL(shareUrl).pathname+'/action?name='
 assert.equal((await l.h.send(action+'code.request',{})).status,200)
 const {cookie}=await l.h.send(action+'code.verify',{code:l.mail.at(-1).text.match(/\b\d{6}\b/)[0]})
 assert.equal((await l.h.send(action+'expiry.reopen',{},cookie)).status,200)
 return {id,version,action,cookie,shareUrl}
}

async function queuedReopening(t){
 const l=await lab(t,{persistent:true})
 const {id,version,shareUrl}=await requestMoreTime(l,'Consultation')
 const before=l.mail.length,extension={id,mode:'date',date:'2099-01-01'}
 // Leave the committed row untouched, as when the Worker stops before dispatch.
 await l.restart({MAIL_PROVIDER:'development'})
 const saved=await l.h.cmd('expiry.set',{...extension,version})
 assert.equal(saved.expiry.reopenRequests[0].resolution,'extended')
 assert.equal(await l.count('p_mail',"status='pending'"),1)
 assert.equal(l.mail.length,before)
 await l.restart({MAIL_PROVIDER:'resend'})
 return {l,before,extension,saved,shareUrl}
}

test('SEND-004 queued reopening reaches an unsigned signer once on the same live invitation',async t=>{
 const {l,before,extension,saved,shareUrl}=await queuedReopening(t)
 const again=await l.h.cmd('expiry.set',{...extension,version:saved.version})
 await l.h.cmd('expiry.set',{...extension,version:again.version})
 assert.deepEqual(l.mail.slice(before).map(m=>[m.to,m.subject]),[[[buyer],'Your proposal is open again: Consultation']])
 assert.ok(l.mail.at(-1).text.endsWith(shareUrl))
 assert.match(l.mail.at(-1).text,/2099-01-01/)
})

test('SEND-004 / SEND-010 queued reopening must not reach transport after withdrawal',async t=>{
 const {l,before,saved}=await queuedReopening(t)
 await l.h.cmd('proposal.withdraw',{id:saved.id,version:saved.version,reason:'Dates taken',notice:false})
 assert.equal(await l.count('p_shares'),0)
 assert.deepEqual(l.mail.slice(before).map(m=>m.subject),[])
 assert.equal(await l.count('p_mail',"held_reason='reopening_changed'"),1)
 assert.equal(await l.count('p_mail',"status='pending'"),0)
})

test('SEND-004 queued reopening from 0.1.42 follows the exact link, expiry and signer in every language',async t=>{
 const l=await lab(t,{persistent:true})
 const live=await requestMoreTime(l,'Live','es'), closed=await requestMoreTime(l,'Closed')
 const rotated=await requestMoreTime(l,'Rotated','fr'), expired=await requestMoreTime(l,'Expired','de')
 const optedOut=await requestMoreTime(l,'Opted out','pt'), changedDate=await requestMoreTime(l,'New deadline')
 const before=l.mail.length
 await l.restart({MAIL_PROVIDER:'development'})
 for(const offer of [live,closed,rotated,expired,optedOut,changedDate]){
  const {id,version}=offer
  const saved=offer===live ? await l.h.cmd('expiry.remove',{id,version})
   : await l.h.cmd('expiry.set',{id,version,mode:'date',date:'2099-01-01'})
  offer.version=saved.version
  // Same outbox format and localized text as 0.1.42, with an unmarked UUID.
  const changed=await l.h.db.prepare("UPDATE p_mail SET id=? WHERE proposal_id=? AND status='pending'").bind(crypto.randomUUID(),id).run()
  assert.equal(changed.meta.changes,1)
 }
 assert.equal(l.mail.length,before)
 await l.restart({MAIL_PROVIDER:'resend'})
 await l.h.cmd('expiry.remove',{id:live.id,version:live.version})
 assert.ok(l.mail.at(-1).text.endsWith(live.shareUrl))
 await l.h.cmd('proposal.withdraw',{id:closed.id,version:closed.version,reason:'Dates taken',notice:true})
 const fresh=await l.h.cmd('proposal.send',{id:rotated.id,version:rotated.version})
 assert.ok(l.mail.at(-1).text.includes(fresh.shareUrl))
 assert.equal((await l.h.send(optedOut.action+'reminder.opt-out',{},optedOut.cookie)).status,200)
 await l.h.cmd('expiry.set',{id:optedOut.id,version:optedOut.version,mode:'date',date:'2099-01-01'})
 await l.h.cmd('expiry.set',{id:changedDate.id,version:changedDate.version,mode:'date',date:'2099-01-02'})
 // Even with the link and date unchanged, the invitation closes at the deadline.
 await (await l.h.mf.getWorker()).scheduled({scheduledTime:new Date('2099-01-01T00:00:00Z'),cron:'*/15 * * * *'})
 await l.h.cmd('expiry.set',{id:expired.id,version:expired.version,mode:'date',date:'2099-01-01'})
 assert.deepEqual(l.mail.slice(before).map(m=>m.subject),[
  'Su propuesta está abierta de nuevo: Live','Proposal withdrawn: Closed','Votre proposition : Rotated',
 ])
 assert.equal(await l.count('p_mail',"held_reason='reopening_changed'"),5)
 assert.equal(await l.count('p_mail',"status='pending'"),0)
})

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
 assert.match(pending.next,/same operation key/)
 assert.doesNotMatch(pending.next,/platter\.deliveries\.lookup/)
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
