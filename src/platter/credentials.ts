// Adapted from Lanyard's revocable owner-bound agent credentials.
import { currentTime } from './expiry-time'
import { scopes as restScopes } from './api/schema'
import { operatorAuth,type Bindings } from '../auth.server'
import { fail,need,text,hash,secret,commit,type Actor } from './model'
/** rer's own operator account (`rer signin --as operator`): a member at a reserved address that never receives mail, signed in by email link. */
export const RER_OPERATOR_EMAIL='operator@rer.invalid'
const rerOperator=(session:{kind:string;operator:{email:string;role:string}})=>session.kind==='native'&&session.operator.role==='member'&&session.operator.email.toLowerCase()===RER_OPERATOR_EMAIL
export async function principal(request:Request,env:Bindings,agent=false,rest=false):Promise<Actor>{
 if(agent){
  const token=request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1]
  need(token&&token.length<200,'Agent credential required',401)
  const k=await env.DB.prepare(`SELECT k.id,k.owner_id,o.email,r.scopes FROM p_agent_keys k
   JOIN oa_operators o ON o.id=k.owner_id LEFT JOIN p_rest_keys r ON r.key_id=k.id
   WHERE k.token_hash=? AND k.revoked_at IS NULL AND k.expires_at>? AND o.role='owner' AND o.status='active' AND o.version=k.owner_version`)
   .bind(await hash(token),await currentTime(env.DB)).first<any>()
  need(k,'Agent credential expired or revoked',401)
  const grant=grantDetails(k.scopes)
  if(rest)need(!grant.agent,'Scoped API key required',401)
  else need(grant.agent,'Use the scoped public API for this key',403)
  need(k.scopes!==null||/^platter_[a-f0-9]{64}$/.test(token),'Missing credential scopes',401)
  return {id:k.owner_id,email:k.email,role:'agent',keyId:k.id,scopes:grant.scopes}
 }
 const session=await operatorAuth(env).getSession(request);need(session,'Sign in to continue',401);const o=session.operator;need(!await env.DB.prepare("SELECT email FROM p_member_invitations WHERE email=? AND status='pending'").bind(o.email).first(),'Finish a valid team invitation before accessing proposals',403);need(['owner','member','admin'].includes(o.role),'This role cannot access proposals',403)
 const read=()=>env.DB.prepare('SELECT role,version FROM p_members WHERE operator_id=?').bind(o.id).first<any>()
 let member=await read()
 // rer's operator account joins as a viewer on first sign-in, never the default sales role.
 if(!member&&rerOperator(session)){await env.DB.prepare("INSERT INTO p_members(operator_id,role) VALUES(?,'viewer') ON CONFLICT(operator_id) DO NOTHING").bind(o.id).run();member=await read()}
 return{id:o.id,email:o.email,role:o.role==='owner'?'owner':o.role==='admin'?'admin':member?.role??'sales',memberVersion:member?.version??0}
}
// p_rest_keys stores immutable scope arrays. Namespace agent rights so even an
// older Worker refuses these keys at both its legacy and REST entry points.
export const agentScopes = ['proposals.read','followups.private.read','questions.answer','offers.answer','proposals.write','requests.write','settlements.read','clients.write','catalog.read','discovery.write','proposals.deliver','inputs.manage','payments.record','agreements.change','revisions.deliver','offers.suggest','changes.read','reminders.schedule','engagement.read','stops:read','stops:write'] as const
const preparation = ['proposals.read','proposals.write','requests.write']
const legacy = [...preparation,'settlements.read']
export const policyScope = 'review:policy'
// The original NOT NULL timestamp column remains intact. This value lies
// outside the representable Date range. Zero and all old deadlines stay final.
export const noDeadline = Number.MAX_SAFE_INTEGER
export const maxDeadline = 8640000000000000

export function grantDetails(raw:string|null) {
 if(raw===null)return {agent:true,scopes:legacy,review:'required'}
 const stored:string[]=JSON.parse(raw)
 const agent=stored[0].startsWith('agent:')
 const scopes=stored.filter(s=>s!==policyScope).map(s=>agent?s.slice(6):s)
 return {agent,scopes,review:stored.includes(policyScope)?'policy':'required'}
}

export async function issueCredential(db:D1Database,a:Actor,p:Record<string,unknown>,rest=false,installation?:string|null){
 need(a.role==='owner','Only the owner manages access',403)
 need(Object.keys(p).every(k=>['label','scopes','review','expiresAt'].includes(k)||(rest&&k==='bookingInstallationId')),'Unknown credential field')
 // The original preparation command can also choose a shorter lifetime.
 // Additional rights and policy-based review require explicit scopes.
 const scopes=!rest&&p.scopes===undefined&&p.review===undefined?preparation:p.scopes
 const allowed:readonly string[]=rest?restScopes:agentScopes
 need(Array.isArray(scopes)&&scopes.length&&new Set(scopes).size===scopes.length&&scopes.every(v=>allowed.includes(v)),'Choose distinct supported scopes')
 need(!scopes.includes('followups.private.read')||scopes.includes('proposals.read'),'Private follow-ups also require proposals.read')
 need(!scopes.some(s=>s==='questions.answer'||s==='offers.answer')||scopes.includes('followups.private.read'),'Answering requires private follow-up access')
 need(!installation||scopes.includes('proposals.write'),'A booking installation requires proposals.write')
 need(!scopes.includes('proposals.deliver')||!rest&&scopes.includes('proposals.read'),'Select proposal read access to inspect and deliver an offer')
 need(!scopes.includes('revisions.deliver')||scopes.includes('proposals.deliver'),'Sending revised offers also requires proposals.deliver')
 need(!scopes.includes('reminders.schedule')||scopes.includes('proposals.deliver'),'Scheduling reminders also requires proposals.deliver')
 need(!scopes.some(s=>s==='offers.suggest'||s==='changes.read')||scopes.includes('proposals.read'),'Suggestions and the list of changes also require proposals.read')
 need(!scopes.includes('engagement.read')||scopes.includes('proposals.read'),'Seeing how far buyers got also requires proposals.read')
 need(!scopes.includes('inputs.manage')||scopes.includes('proposals.read'),'Asking the buyer for items also requires proposals.read')
 need(!scopes.some(s=>s==='payments.record'||s==='agreements.change')||scopes.includes('proposals.read')&&scopes.includes('settlements.read'),'Recording payments or agreed changes also requires proposals.read and settlements.read')
 const review=p.review===undefined?'required':p.review
 need(review==='required'||review==='policy'&&(scopes.includes('proposals.write')||scopes.includes('discovery.write')||scopes.includes('proposals.deliver')),'Choose required review or workspace policy for drafting or delivery')
 const at=await currentTime(db),expiresAt=p.expiresAt??null
 need(expiresAt===null||typeof expiresAt==='number'&&Number.isSafeInteger(expiresAt)&&expiresAt>at&&expiresAt<=maxDeadline,'Choose a future expiry in epoch milliseconds or null for no deadline')
 const id=crypto.randomUUID(),token=(rest?'platter_rest_':'platter_agent_')+secret()
 const stored=scopes.map(s=>rest?s:'agent:'+s)
 if(review==='policy')stored.push(policyScope)
 await commit(db,a,[
  db.prepare("INSERT INTO p_agent_keys(id,owner_id,owner_version,label,token_hash,created_at,expires_at) SELECT ?,id,version,?,?,?,? FROM oa_operators WHERE id=? AND role='owner' AND status='active'")
   .bind(id,text(p.label,'a key label',80),await hash(token),at,expiresAt??noDeadline,a.id),
  db.prepare('INSERT INTO p_rest_keys(key_id,scopes) VALUES(?,?)').bind(id,JSON.stringify(stored)),
  ...(installation?[db.prepare('INSERT INTO p_booking_sources(key_id,installation_id) VALUES(?,?)').bind(id,installation)]:[]),
 ],true)
 return {id,token,scopes,review,expiresAt}
}

export async function agentKeys(db:D1Database,a:Actor){
 if(a.role!=='owner')return []
 const now=await currentTime(db)
 const {results}=await db.prepare(`SELECT k.id,k.label,k.created_at AS createdAt,NULLIF(k.expires_at,?) AS expiresAt,
  k.revoked_at AS revokedAt,k.token_hash LIKE 'door:%' AS business,r.scopes,k.owner_version<>o.version AS inactive
  FROM p_agent_keys k JOIN oa_operators o ON o.id=k.owner_id LEFT JOIN p_rest_keys r ON r.key_id=k.id
  WHERE k.owner_id=? ORDER BY k.created_at DESC`).bind(noDeadline,a.id).all<any>()
 return results.map(k=>({...k,business:Boolean(k.business),...grantDetails(k.scopes),expired:k.expiresAt!==null&&k.expiresAt<=now}))
}

export async function credentialCommand(db:D1Database,a:Actor,name:string,p:Record<string,unknown>){
 need(a.role==='owner','Only the owner manages agent access',403)
 if(name==='agent.stop'){
  need(p.confirm===true||p.confirm==='yes','Confirm revocation of all agent and REST keys')
  await commit(db,a,[db.prepare('UPDATE p_agent_keys SET revoked_at=? WHERE owner_id=? AND revoked_at IS NULL').bind(await currentTime(db),a.id)],true)
  return {id:a.id,stopped:true}
 }
 if(name==='agent.create'){
  if(p.expiryUtc!==undefined){
   need(p.expiresAt===undefined&&p.scopes===undefined,'Use a single grant format')
   const scopes=agentScopes.filter(s=>p['scope:'+s]==='yes')
   const expiresAt=p.expiryUtc===''?null:Date.parse(p.expiryUtc+'Z')
   need(expiresAt===null||Number.isFinite(expiresAt)&&new Date(expiresAt).toISOString().slice(0,16)===p.expiryUtc,'Choose a valid UTC expiry')
   return issueCredential(db,a,{label:p.label,scopes,review:p.review,expiresAt})
  }
  return issueCredential(db,a,p)
 }
 if(name==='agent.revoke'){
  await commit(db,a,[db.prepare('UPDATE p_agent_keys SET revoked_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL').bind(await currentTime(db),text(p.id,'agent key'),a.id)],true)
  return {revoked:true}
 }
 fail('Unknown access command',404)
}

/** Resolve current product authority for retained scheduled business actions. */
export async function actorById(db:D1Database,id:string):Promise<Actor|undefined>{
 const row=await db.prepare("SELECT o.id,o.email,CASE WHEN o.role IN ('owner','admin') THEN o.role ELSE COALESCE(m.role,'sales') END AS role,COALESCE(m.version,0) AS memberVersion FROM oa_operators o LEFT JOIN p_members m ON m.operator_id=o.id WHERE o.id=? AND o.status='active'").bind(id).first<Actor>()
 return row??undefined
}
