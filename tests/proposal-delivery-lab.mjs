import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMigrations } from './d1-template.mjs'
import { harness } from './harness.mjs'

export const endpoint = '/api/platter/agent/mcp'
export const inspect = 'inspect_delivery'
export const deliver = 'platter.proposals.send'
export const scopes = ['proposals.read','proposals.deliver']
export const target = ({id,revision,version}) => ({id,revision,version})
export const submission = preview => ({...target(preview),digest:preview.digest,operationKey:crypto.randomUUID()})
export const headers = key => ({authorization:'Bearer '+key.token,'content-type':'application/json','mcp-protocol-version':'2025-06-18'})
export const rpc = (name,args) => ({jsonrpc:'2.0',id:crypto.randomUUID(),method:'tools/call',params:{name,arguments:args}})
export const buyer = 'buyer@example.test'

export async function lab(t,{persistent=false,provider='resend',respond}={}) {
 const mail = [], hook = randomBytes(32)
 let unexpected = 0, h
 const root = persistent ? await mkdtemp(join(tmpdir(),'platter-delivery-')) : undefined
 const built = {
  root,entry:'dist/server/index.js',assetsDirectory:'dist/client',cf:false,origin:'https://studio.example',
  auth:{AUTH_LOCAL:'false',MAIL_PROVIDER:provider,MAIL_API_KEY:crypto.randomUUID(),MAIL_WEBHOOK_KEY:'whsec_'+hook.toString('base64')},
  outboundService:async request=>{
   if (request.url!=='https://api.resend.com/emails' || request.method!=='POST') {
    unexpected++
    return new Response(null,{status:503})
   }
   mail.push(await request.json())
   return respond ? respond(mail.length) : Response.json({id:'local-'+mail.length})
  },
 }
 t.after(async()=>{
  try {await h?.close()} finally {if(root) await rm(root,{recursive:true,force:true})}
  assert.equal(unexpected,0)
 })
 if (root) {
  h = await harness({...built,unclaimed:true})
  await applyMigrations(h.db)
  await h.close()
 }
 h = await harness(built)
 const restart = async (auth={})=>{
  await h.close()
  h = await harness({...built,auth:{...h.auth,...auth},owner:h.owner})
 }
 const issue = (settings={})=>h.cmd('agent.create',{label:'Lab operator',scopes,...settings})
 const key = await issue()
 const {id:clientId} = await h.cmd('client.save',{name:'Example Buyer',email:buyer})
 const fields = {clientId,title:'Consultation',scope:'One hour',terms:'Report excluded',depositPercent:25,packages:[{id:'one',label:'Consult',price:'100.00'}]}
 const draft = (changes={})=>h.cmd('proposal.prepare',{...fields,...changes})
 const approve = async offer=>{
  assert.equal((await h.cmd('proposal.approve',target(offer))).approved,true)
  return {...target(offer),version:offer.version+1}
 }
 const approved = async (changes)=>approve(await draft(changes))
 const transport = async (body,grant=key)=> {
  const res = await h.send(endpoint,body,'',headers(grant))
  assert.ok(!res.text.includes(grant.token) && !/shareToken|shareUrl|\/p\/|session_hash|provider_message_id|token_hash/.test(res.text),'No private credentials or transport links')
  return res
 }
 const call = async (name,args,grant=key,error)=>{
  const res = await transport(rpc(name,args),grant)
  assert.equal(res.status,200)
  const result = res.value.result
  assert.ok(result,'Expected tool result for '+name)
  if (error) {
   assert.equal(result.isError,true)
   assert.match(result.content[0].text,error)
   return
  }
  assert.ok(!result.isError,result.isError?result.content[0].text:name)
  return JSON.parse(result.content[0].text)
 }
 const prepare = async (offer,grant)=>submission(await call(inspect,target(offer),grant))
 const lookup = ({operationKey},grant,error)=>call(inspect,{operationKey},grant,error)
 const event = async (id,type,invalid=false)=>{
  const body=JSON.stringify({type:'email.'+type,created_at:new Date().toISOString(),data:{email_id:'local-'+id,to:[buyer]}})
  const eid=crypto.randomUUID(), ts=String(Math.floor(Date.now()/1000))
  const sig=createHmac('sha256',hook).update(eid+'.'+ts+'.'+body).digest('base64')
  const response=await h.mf.dispatchFetch(h.origin+'/api/platter/mail/events',{method:'POST',headers:{
   'content-type':'application/json','svix-id':eid,'svix-timestamp':ts,'svix-signature':'v1,'+(invalid?'invalid':sig),
  },body})
  assert.equal(response.status,invalid?400:200)
  await response.body?.cancel()
 }
 const count = (table,where='1')=>h.db.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE '+where).first('n')
 return {get h(){return h},key,issue,fields,mail,draft,approve,approved,transport,call,prepare,lookup,event,restart,count}
}
