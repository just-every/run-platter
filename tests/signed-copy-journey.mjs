import { test } from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { recipientFixture, verifyRecipient, decision } from './recipients-http.mjs'

const relay='https://mail.example.test/send', buyer='buyer@example.test'
const signed=m=>m.subject.startsWith('Agreement complete:')

async function lab(t,{provider='rer',respond=()=>202}={}) {
 const mail=[]
 const h=await harness({assetsDirectory:'public',cf:false,origin:'https://studio.example',
  auth:{AUTH_LOCAL:'false',MAIL_PROVIDER:provider,MAIL_RELAY_URL:relay,MAIL_ACCOUNT_ID:'0'.repeat(32),MAIL_API_KEY:crypto.randomUUID()},
  outboundService:async request=>{
   const body=await request.json()
   mail.push({...body,to:String(body.to)})
   const status=respond(mail.at(-1))
   if(status===0)throw Error('The answer was lost')
   return Response.json(status===202&&provider==='rer'?{messageId:`<${mail.length}@relay.example>`}:provider==='cloudflare'?{success:true,errors:[],result:{message_id:String(mail.length),queued:[String(body.to)],delivered:[],permanent_bounces:[]}}:{id:String(mail.length)},{status})
  }})
 t.after(()=>h.close())
 const key=await h.cmd('agent.create',{label:'Seller agent',scopes:['proposals.read']})
 const engagement=async id=>{
  const r=await h.send('/api/platter/agent/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'read_engagement',arguments:{id}}},'',{authorization:'Bearer '+key.token,'content-type':'application/json','mcp-protocol-version':'2025-06-18'})
  assert.doesNotMatch(r.text,/\/p\//,'an agent never receives a private link')
  const {signedCopies}=JSON.parse(r.value.result.content[0].text)
  return Object.fromEntries(signedCopies.map(({recipient,...copy})=>[recipient,copy]))
 }
 const cron=async()=>(await h.mf.getWorker()).scheduled({scheduledTime:new Date(),cron:'*/15 * * * *'})
 const bytes=async(path,cookie='')=>{const r=await h.mf.dispatchFetch(h.origin+path,{headers:{cookie}});return {status:r.status,body:Buffer.from(await r.arrayBuffer())}}
 const sign=async(title='Consultation')=>{
  const {clients}=await h.state(),clientId=(clients.find(c=>c.email===buyer)??await h.cmd('client.save',{name:'Example Buyer',email:buyer})).id
  const {id}=await h.cmd('proposal.prepare',{clientId,title,scope:'One hour',terms:'Report excluded',depositPercent:25,packages:[{id:'one',label:'Consult',price:'100.00'}]})
  await h.cmd('proposal.approve',{id,revision:1,version:1})
  const path=new URL((await h.cmd('proposal.send',{id,version:2})).shareUrl).pathname
  assert.equal((await h.send(path+'/action?name=code.request',{})).status,200)
  const cookie=(await h.send(path+'/action?name=code.verify',{code:mail.at(-1).text.match(/\b\d{6}\b/)[0]})).cookie
  assert.equal((await h.send(path+'/action?name=accept',{name:'Example Buyer',optionId:'one',consent:true},cookie)).status,200)
  return {id,path,cookie}
 }
 return {h,mail,sign,engagement,cron,bytes}
}
const linkIn=m=>new URL(m.text.match(/https:\S+\/p\/copy\/\S+/)[0]).pathname
const nextCode=h=>h.db.prepare('UPDATE p_shares SET code_sent_at=code_sent_at-61000').run()

test('SIGN-005 a mail service without attachments carries a private link to the exact signed bytes, once, for that recipient only',{timeout:120000},async t=>{
 const {h,mail,sign,engagement,cron,bytes}=await lab(t)
 const {id,path,cookie}=await sign('T'.repeat(200))
 await cron();await cron()
 const copies=mail.filter(signed)
 assert.deepEqual(copies.map(m=>m.to).sort(),[buyer,h.auth.OWNER_EMAIL].sort(),'one mail each')
 assert.ok(copies.every(m=>m.subject.length<=200&&!('attachments' in m)&&!('kind' in m)))
 const copy=copies.find(m=>m.to===buyer),link=linkIn(copy)
 assert.doesNotMatch(copies.find(m=>m!==copy).text,/\/p\//,'the owner signs in instead')
 assert.ok(!copy.text.includes(path),'the invitation itself is not in the mail')
 for(const said of Object.values(await engagement(id)))assert.deepEqual(said,{status:'accepted',form:'link',reason:null,next:null})

 const stranger=await h.send(link)
 assert.equal(stranger.status,200)
 for(const secret of ['TTT','Example Buyer',buyer,h.auth.OWNER_EMAIL,id,path])assert.ok(!stranger.text.includes(secret),'the page tells a stranger nothing')
 await nextCode(h)
 assert.equal((await h.send(link+'/action?name=code.request',{})).status,200)
 assert.equal(mail.at(-1).to,buyer,'the code goes only to the recipient')
 const code=mail.at(-1).text.match(/\b\d{6}\b/)[0]
 assert.equal((await h.send(link+'/action?name=code.verify',{code:code==='000000'?'000001':'000000'})).status,401)
 assert.equal((await h.send(link+'/action?name=accept',{code})).status,404)
 const verified=await h.send(link+'/action?name=code.verify',{code})
 assert.deepEqual([verified.status,verified.headers.get('location')],[303,path])
 for(const file of ['agreement.pdf','certificate.pdf']){
  const own=await bytes(path+'/'+file,verified.cookie),kept=await bytes('/api/platter/'+file+'?id='+id,h.owner)
  assert.equal(own.status,200);assert.deepEqual(own.body,kept.body)
  assert.equal((await bytes(path+'/'+file,cookie)).status,401,'verifying again ends the earlier session')
 }
 const forged=link.slice(0,-1)+(link.endsWith('0')?'1':'0'),later=link.replace(/-\d{13}-/,'-9999999999999-')
 for(const bad of [forged,later,'/p/copy/x'])assert.equal((await h.send(bad)).status,404)
 await h.db.prepare("UPDATE p_mail SET body=replace(body,?,?) WHERE instr(body,?)").bind(link,link.replace(/-\d{13}-/,'-1000000000000-'),link).run()
 assert.equal((await h.send(link.replace(/-\d{13}-/,'-1000000000000-'))).status,404,'an expired link stops working')
})

test('SIGN-005 each signer of a relayed agreement gets their own link',{timeout:120000},async t=>{
 const {h,mail}=await lab(t),other='second@example.test'
 const p=await recipientFixture(h,'Two signers',[{id:'client',name:'First signer',email:buyer,role:'signer',group:1},{id:'second',name:'Second signer',email:other,role:'signer',group:1}])
 for(const link of Object.values(p.links))assert.equal((await decision(h,link,await verifyRecipient(h,link))).status,200)
 for(const [slot,to] of [['client',buyer],['second',other]]){
  const copy=mail.filter(m=>signed(m)&&m.to===to);assert.equal(copy.length,1)
  await nextCode(h);await h.send(linkIn(copy[0])+'/action?name=code.request',{});assert.equal(mail.at(-1).to,to)
  const verified=await h.send(linkIn(copy[0])+'/action?name=code.verify',{code:mail.at(-1).text.match(/\b\d{6}\b/)[0]})
  assert.equal(verified.headers.get('location'),p.links[slot])
 }
})

test('SIGN-005 a refused, limited or unanswered signed copy is never shown as sent and never repeated',{timeout:120000},async t=>{
 let answer=403
 const {h,mail,sign,engagement,cron}=await lab(t,{respond:m=>signed(m)&&m.to===buyer?answer:202})
 for(const [status,shown,reason] of [[403,'rejected',/may not mail this address yet, the recipient opted out/],[429,'rejected',/limit/],[0,'uncertain',null]]){
  answer=status;const {id}=await sign(),n=mail.length
  await cron();await cron();assert.equal(mail.length,n)
  const said=(await engagement(id))[buyer]
  assert.equal(said.status,shown);assert.equal(said.form,'link')
  if(reason){assert.match(said.reason,reason);assert.match(said.next,/Not sent\. A person downloads/)}
  else{assert.equal(said.reason,null);assert.match(said.next,/Do not assume/)}
 }
})

test('SIGN-005 a service that takes attachments keeps them, and a refused code is not called queued',{timeout:120000},async t=>{
 const {mail,sign,engagement}=await lab(t,{provider:'resend',respond:()=>200}),{id}=await sign()
 assert.ok(mail.filter(signed).every(m=>m.attachments.length===2&&!m.text.includes('/p/')))
 assert.deepEqual((await engagement(id))[buyer],{status:'accepted',form:'attached',reason:null,next:null})
 const blocked=await lab(t,{respond:m=>/verification code/.test(m.subject)?403:202})
 await assert.rejects(blocked.sign())
 const token=(await blocked.h.db.prepare('SELECT token FROM p_shares').first()).token
 await nextCode(blocked.h)
 const page=await blocked.h.send('/p/'+token+'/action?name=code.request',{})
 assert.equal(page.status,409);assert.match(page.text,/could not be emailed to you/)
})
