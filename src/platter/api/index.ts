import { changeOf, latestChange } from '../agreement-change-model'
import { agentCatalog } from '../catalog'
import { starterTemplates } from '../starter-templates'
import { bookingIdentifier, opaqueId, proposalOrigin, saveOrigin } from '../proposal-origin'
import { methodSql, namedMethod } from '../payment-methods'
import { permitted,scope } from '../permissions'
import { fillVariables } from './variables'
import { currentTime } from '../expiry-time'
import type { Bindings } from '../../auth.server'
import { principal,agentKeys,issueCredential,maxDeadline } from '../credentials'
import { commit,need,type Actor } from '../model'
import { command } from '../commands'
import { templateState } from '../templates'
import { recordAudit } from '../audit'
import { document } from '../ui/shell'
import { escape } from '../ui/shared'
import { scopes,eventTypes,eventSchema,eventExample } from './schema'
import { webhookCreate,webhookRevoke,webhookState } from './webhooks'
const prefix='/api/platter/v1'
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}})
type Context={env:Bindings,actor:Actor,p:Record<string,unknown>,id:string}
type Route={method:'GET'|'POST',path:string,scope:string,summary:string,handle:(c:Context)=>Promise<unknown>}
async function keys(env:Bindings,a:Actor,p:Record<string,unknown>){
 const installation=p.bookingInstallationId===undefined?null:bookingIdentifier(p.bookingInstallationId)
 const key=await issueCredential(env.DB,a,p,true,installation)
 await recordAudit(env.DB,a,'api-key.create',key.id)
 return key
}
async function restKeys(db:D1Database,actor:Actor){
 const bindings=new Map((await db.prepare('SELECT key_id,installation_id FROM p_booking_sources').all()).results.map(b=>[b.key_id,b.installation_id]))
 return (await agentKeys(db,actor)).filter(k=>!k.agent).map(({id,label,expiresAt,revokedAt,scopes,review})=>({
  id,label,expiresAt,revokedAt,scopes:JSON.stringify(scopes),review,bookingInstallationId:bindings.get(id)??null
 }))
}
// Withdrawal and expiry are retained separately from the frozen offer.
const proposalQuery=`SELECT p.id,p.title,p.revision,p.version,
 CASE WHEN EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision) THEN 'withdrawn'
 WHEN p.status='sent' AND EXISTS(SELECT 1 FROM p_expiry ex WHERE ex.proposal_id=p.id AND ex.deadline_at<=?) THEN 'expired'
 ELSE p.status END AS status,p.currency FROM p_proposals p`
async function proposals({env,actor}:Context,counts=false){
 const visible=scope(actor,'view'),query=proposalQuery+' WHERE '+visible.sql
 const sql=counts?'SELECT status,count(*) AS count FROM ('+query+') GROUP BY status ORDER BY status':query+' ORDER BY p.created_at,p.id'
 return (await env.DB.prepare(sql).bind(await currentTime(env.DB),...visible.values).all()).results
}
async function evidence({env,actor}:Context,payments:boolean){
 const visible=scope(actor,'view')
 const query=payments
  ? 'SELECT r.id,r.proposal_id AS proposalId,r.cents AS amountCents,r.currency,'+methodSql+' AS method,r.method_name,r.received_on AS receivedOn FROM p_payment_records r'
  : 'SELECT r.proposal_id AS id,r.revision,r.total_cents AS totalCents,r.currency,r.accepted_at AS acceptedAt,'+latestChange('r')+' AS change FROM p_acceptances r'
 const rows=(await env.DB.prepare(query+' JOIN p_proposals p ON p.id=r.proposal_id WHERE '+visible.sql+' ORDER BY '+(payments?'r.id':'r.accepted_at,r.proposal_id')).bind(...visible.values).all<any>()).results
 // totalCents stays as signed. A reader that bills from it needs what is agreed now.
 return payments?rows.map(({method_name,...row})=>({...row,...namedMethod({...row,method_name})})):rows.map(({change,...row})=>change?{...row,currentTotalCents:changeOf(change)!.totalCents}:row)
}
export const routes:Route[]=[
 {method:'GET',path:'/openapi.json',scope:'public',summary:'OpenAPI description',handle:async()=>description()},
 {method:'GET',path:'/reference',scope:'public',summary:'API reference',handle:async()=>null},
 {method:'POST',path:'/keys',scope:'session:owner',summary:'Issue an immutable scoped key',handle:async c=>keys(c.env,c.actor,c.p)},
 {method:'GET',path:'/keys',scope:'session:owner',summary:'List keys without their secrets',handle:c=>restKeys(c.env.DB,c.actor)},
 {method:'POST',path:'/keys/{id}/revoke',scope:'session:owner',summary:'Revoke a key',handle:async c=>{
  await commit(c.env.DB,c.actor,[c.env.DB.prepare(`UPDATE p_agent_keys SET revoked_at=?
   WHERE id=? AND owner_id=? AND revoked_at IS NULL AND EXISTS(
    SELECT 1 FROM p_rest_keys WHERE key_id=? AND json_extract(scopes,'$[0]') NOT LIKE 'agent:%')`)
   .bind(await currentTime(c.env.DB),c.id,c.actor.id,c.id)],true)
  await recordAudit(c.env.DB,c.actor,'api-key.revoke',c.id)
  return {revoked:true}
 }},
 {method:'GET',path:'/clients',scope:'clients.read',summary:'Find client IDs for drafting',handle:async c=>(await c.env.DB.prepare('SELECT id,name FROM p_clients ORDER BY name,id').all()).results},
 {method:'GET',path:'/catalog',scope:'catalog.read',summary:'Read catalog prices in the workspace currency',handle:c=>agentCatalog(c.env.DB,c.actor)},
 {method:'GET',path:'/starters',scope:'templates.read',summary:'List built-in starter templates',handle:async()=>starterTemplates()},
 {method:'GET',path:'/templates',scope:'templates.read',summary:'List available templates',handle:async c=>(await templateState(c.env.DB,c.actor)).map((t:any)=>({id:t.id,name:t.name,version:t.version}))},
 {method:'POST',path:'/proposals',scope:'proposals.write',summary:'Create a draft from a template under the selected review policy',handle:async c=>{need(c.p.templateId!==undefined,'Choose a template');const result=await command(c.env,c.actor,'proposal.prepare',c.p);await recordAudit(c.env.DB,c.actor,'api.proposal.prepare',result.id);return result}},
 {method:'POST',path:'/proposals/{id}/variables',scope:'proposals.write',summary:'Fill draft template variables in a new revision',handle:async c=>{const result=await fillVariables(c.env,c.actor,c.id,c.p);await recordAudit(c.env.DB,c.actor,'api.proposal.variables',c.id);return result}},
 {method:'POST',path:'/proposals/{id}/origin',scope:'proposals.write',summary:'Link or retire a private booking from the key’s bound installation',handle:async c=>{
  need(!Object.hasOwn(c.p,'id'),'Use the proposal ID in the path')
  return saveOrigin(c.env.DB,c.actor,{...c.p,id:c.id})
 }},
 {method:'GET',path:'/proposals/{id}/origin',scope:'proposals.read',summary:'Read one visible proposal’s private booking history',handle:async c=>{
  const {id,revision,version}=await permitted(c.env.DB,c.actor,c.id)
  const origin=await proposalOrigin(c.env.DB,c.actor,id,revision)
  await recordAudit(c.env.DB,c.actor,'api.proposal.origin.read',id)
  return {id,revision,version,origin:origin??null}
 }},
 {method:'GET',path:'/proposals',scope:'proposals.read',summary:'Read proposal status',handle:c=>proposals(c)},
 {method:'GET',path:'/analytics',scope:'analytics.read',summary:'Read counts by proposal status',handle:c=>proposals(c,true)},
 {method:'GET',path:'/payments',scope:'payments.read',summary:'Read recorded payment status',handle:c=>evidence(c,true)},
 {method:'GET',path:'/agreements',scope:'agreements.read',summary:'List retained agreements. totalCents is as signed; currentTotalCents appears after an agreed lower price or cancellation',handle:c=>evidence(c,false)},
 {method:'POST',path:'/webhooks',scope:'session:owner',summary:'Authorize a destination and receive its signing secret once',handle:async c=>webhookCreate(c.env,c.actor,c.p)},
 {method:'GET',path:'/webhooks',scope:'session:owner',summary:'List webhook connection state',handle:async c=>webhookState(c.env)},
 {method:'POST',path:'/webhooks/{id}/revoke',scope:'session:owner',summary:'Revoke webhook delivery',handle:async c=>webhookRevoke(c.env,c.actor,c.id)},
 {method:'GET',path:'/deliveries',scope:'session:owner',summary:'Read delivery attempts and HTTP outcomes',handle:async c=>(await c.env.DB.prepare('SELECT d.id,d.webhook_id AS webhookId,d.event_id AS eventId,e.type,d.attempts,d.status,d.http_status AS httpStatus,d.next_at AS nextAt FROM p_webhook_deliveries d JOIN p_webhook_events e ON e.id=d.event_id ORDER BY e.occurred_at,d.id').all()).results},
]
const requests:Record<string,unknown>={
 '/keys':{type:'object',additionalProperties:false,required:['label','scopes'],properties:{label:{type:'string',maxLength:80},expiresAt:{type:['integer','null'],maximum:maxDeadline,description:'Future epoch milliseconds. Omit or use null for no deadline.'},review:{enum:['required','policy'],default:'required'},bookingInstallationId:opaqueId,scopes:{type:'array',minItems:1,uniqueItems:true,items:{type:'string',enum:scopes}}}},
 '/proposals':{type:'object',required:['templateId','templateVersion','clientId'],properties:{templateId:{type:'string'},templateVersion:{type:'integer'},clientId:{type:'string'},title:{type:'string'}}},
 '/proposals/{id}/origin':{type:'object',additionalProperties:false,required:['revision','version','originVersion','installationId','action'],
  properties:{revision:{type:'integer',minimum:1},version:{type:'integer',minimum:1},originVersion:{type:'integer',minimum:0},installationId:opaqueId,bookingId:opaqueId,action:{enum:['link','retire']}},
  if:{properties:{action:{const:'link'}}},then:{required:['bookingId']},else:{not:{required:['bookingId']}}},
 '/proposals/{id}/variables':{type:'object',required:['version','values'],properties:{version:{type:'integer'},values:{type:'object',additionalProperties:{type:'string'}}}},
 '/webhooks':{type:'object',required:['url','consent'],properties:{url:{type:'string',format:'uri'},consent:{const:true}}},
}
export function description(){const paths:Record<string,any>={};for(const r of routes){const path=prefix+r.path;paths[path]??={};paths[path][r.method.toLowerCase()]={summary:r.summary,...(r.method==='POST'?{requestBody:{required:true,content:{'application/json':{schema:requests[r.path]??{type:'object'}}}}}:{}),'x-scope':r.scope,security:r.scope==='public'?[]:[r.scope==='session:owner'?{ownerSession:[]}:{scopedKey:[]}],...(r.path.includes('{id}')?{parameters:[{in:'path',name:'id',required:true,schema:{type:'string'}}]}:{}),responses:{'200':{description:'Successful response'},'400':{description:'Invalid input'},'401':{description:'Authentication required'},'403':{description:'Insufficient authority'}}}}
 return {openapi:'3.1.0',info:{title:'Platter API',version:'1'},paths,components:{securitySchemes:{scopedKey:{type:'http',scheme:'bearer','x-scopes':scopes},ownerSession:{type:'apiKey',in:'cookie',name:'oa_session'}},schemas:{LifecycleEvent:eventSchema}},'x-webhook-events':Object.fromEntries(eventTypes.map(type=>[type,{schema:{$ref:'#/components/schemas/LifecycleEvent'},example:eventExample(type)}]))}}
function reference(){return document('API reference','<section><p>Issue keys as the signed-in owner. Keys retain the chosen scopes until revoked or the optional expiresAt deadline (epoch milliseconds). Omit expiresAt or use null for no deadline. Set review to policy for a writer to follow workspace approval rules. Otherwise drafts require review. An owner can bind a proposal writer to one booking installation for private links. Keys cannot approve, send, sign or refund.</p><p><a href="'+prefix+'/openapi.json">OpenAPI description</a></p>'+routes.map(r=>'<article data-route="'+r.method+' '+prefix+r.path+'"><h2>'+escape(r.summary)+'</h2><p><code>'+r.method+' '+escape(prefix+r.path)+'</code></p><p>Scope: <code>'+escape(r.scope)+'</code></p></article>').join('')+'<h2>Draft from a template</h2><p>Use an Authorization header with Bearer followed by your key. Read templates, then POST proposals with templateId, templateVersion and clientId. Fill text tokens such as {{Client.Company}} by posting the current version and a values object to the draft variables route. Missing values refuse a human send with HTTP 409. Filling creates a new draft revision and clears prior approval. The original sent revision stays frozen.</p><h2>Lifecycle webhooks</h2><p>Authorize an HTTPS destination with consent=true. Keep its one-time secret privately. Verify HMAC-SHA256 over the timestamp, a period and the exact body bytes against platter-signature (v1=hex). Reject timestamps older than five minutes and deduplicate platter-event-id. Delivery is at least once. Failed requests retry with exponential delays starting at one minute, up to eight attempts; redirects are refused. Delivery logs retain attempt count and HTTP status, never receiver bodies. Restored destinations require fresh authorization.</p>'+eventTypes.map(type=>'<article><h3>'+escape(type)+'</h3><pre>'+escape(JSON.stringify(eventExample(type),null,2))+'</pre></article>').join('')+'</section>',{styles:'pre,code{white-space:pre-wrap;overflow-wrap:anywhere}article{min-width:0}'} )}
export async function publicApi(request:Request,env:Bindings):Promise<Response|null>{
 const url=new URL(request.url);if(url.pathname!==prefix&&!url.pathname.startsWith(prefix+'/'))return null
 try{
  need(url.origin===env.AUTH_ORIGIN&&(!request.headers.has('host')||request.headers.get('host')===url.host),'Wrong application origin',403)
  let id='';const route=routes.find(r=>{if(r.method!==request.method)return false;const parts=r.path.split('{id}');if(parts.length===1)return url.pathname===prefix+r.path;const start=prefix+parts[0],end=parts[1];if(!url.pathname.startsWith(start)||!url.pathname.endsWith(end))return false;const value=url.pathname.slice(start.length,end?-end.length:undefined);if(!value||value.includes('/'))return false;id=decodeURIComponent(value);return true})
  need(route,'Public API route not found',404)
  let actor={} as Actor
  if(route.scope!=='public'){
   if(route.scope==='session:owner'){
    actor=await principal(request,env);need(actor.role==='owner','Only the owner manages public API access',403)
    if(request.method==='POST')need(request.headers.get('origin')===env.AUTH_ORIGIN&&request.headers.get('sec-fetch-site')!=='cross-site','Authorize from this installation',403)
   }else{
    actor=await principal(request,env,true,true)
    need(actor.scopes?.includes(route.scope),'API key lacks scope '+route.scope,403)
   }
  }
  let p:Record<string,unknown>={}
  if(request.method==='POST'){need(request.headers.get('content-type')?.includes('application/json'),'Use JSON',415);const raw=await request.text();need(new TextEncoder().encode(raw).length<=150000,'Request too large',413);try{p=JSON.parse(raw)}catch{need(false,'Invalid JSON')};need(p&&typeof p==='object'&&!Array.isArray(p),'Expected an object')}
  if(route.path==='/reference')return reference()
  return json(await route.handle({env,actor,p,id}))
 }catch(error){const status=Number((error as any)?.status)||500;return json({error:status<500?(error as Error).message:'The API request could not be completed'},status)}
}
