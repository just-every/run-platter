import { hashToken } from '@runeditrun/rer/internal/modules/operator-auth/crypto.mjs'
import { AuthError, createAuthHandler, defaultRolePolicy, type AuthOptions, type RolePolicy } from '@runeditrun/rer/modules/operator-auth'
import { operatorAuth, type Bindings } from '../auth.server'
import { commit, email, need, text, type Actor } from './model'
import { roles } from './permissions'
import { mayEmail, saidStop, stopped } from './stops'
async function issuer(db:D1Database,id:string){return db.prepare("SELECT o.id,o.email,o.version AS nativeVersion,CASE WHEN o.role IN ('owner','admin') THEN o.role ELSE COALESCE(m.role,'sales') END AS role,COALESCE(m.version,0) AS memberVersion FROM oa_operators o LEFT JOIN p_members m ON m.operator_id=o.id WHERE o.id=? AND o.status='active'").bind(id).first<any>()}
// Bind pre-upgrade pending grants lazily. This changes excluded credential rows
// only, and refuses cancelled grants. Newly issued grants are never eligible:
// they are bound explicitly after native issuance finishes.
async function bindLegacyGrant(db:D1Database,g:any){
 if(g.token_id!==null||g.token_binding_pending!==0)return g
 await db.prepare("UPDATE p_member_invitations SET token_id=(SELECT t.id FROM oa_tokens t JOIN oa_operators o ON o.id=t.operator_id WHERE o.email=? AND t.kind='invite' AND t.issuer_id=? AND t.revoked_at IS NULL AND t.consumed_at IS NULL AND t.operator_version=o.version AND o.status='invited' AND NOT EXISTS(SELECT 1 FROM oa_invitation_cancellations c WHERE c.operator_id=o.id) ORDER BY t.created_at DESC,t.id DESC LIMIT 1),token_binding_pending=1 WHERE email=? AND request_id=? AND token_id IS NULL AND token_binding_pending=0").bind(g.email,g.issuer_id,g.email,g.request_id).run()
 return await db.prepare('SELECT * FROM p_member_invitations WHERE email=?').bind(g.email).first<any>()
}
// The native cancellation ledger changes atomically with account status. Check
// it at admission even if a crash prevented the product marker being recorded.
export async function syncInvitationRevocations(db:D1Database){
 await db.prepare("UPDATE p_member_invitations SET revoked_at=? WHERE status='pending' AND revoked_at IS NULL AND token_id IN (SELECT t.id FROM oa_tokens t JOIN oa_invitation_cancellations c ON c.operator_id=t.operator_id WHERE c.operator_version>t.operator_version)").bind(Date.now()).run()
}
async function grantAuthority(db:D1Database,g:any){
 await syncInvitationRevocations(db)
 const revoked=await db.prepare('SELECT revoked_at FROM p_member_invitations WHERE email=?').bind(g.email).first<any>()
 const a=await issuer(db,g.issuer_id);if(revoked?.revoked_at||!a||g.revoked_at!==null||g.expires_at<=Date.now())return null
 const teams:string[]=JSON.parse(g.teams)
 if(a.role==='owner')return a
 if(a.role==='admin'&&g.role!=='admin')return a
 if(a.role!=='manager'||!['sales','content_editor','viewer'].includes(g.role)||!teams.length)return null
 for(const team of teams)if(!await db.prepare('SELECT 1 FROM p_team_members WHERE operator_id=? AND team_id=?').bind(a.id,team).first())return null
 return a
}
export function memberAuthOptions(env:Bindings):Pick<AuthOptions,'rolePolicy'|'hooks'>{
 const db=env.DB
 const rolePolicy:RolePolicy=async input=>{
  if(defaultRolePolicy(input))return true
  if(input.action!=='operators:invite'||input.role!=='member')return false
  const grants=(await db.prepare("SELECT * FROM p_member_invitations WHERE issuer_id=? AND status='pending'").bind(input.actor.id).all<any>()).results
  for(const g of grants)if(await grantAuthority(db,g))return true
  return false
 }
 return {rolePolicy,hooks:{
  async beforeMagicLink({email:address}){const g=await db.prepare("SELECT * FROM p_member_invitations WHERE email=? AND status='pending'").bind(address).first<any>();return !g||Boolean(await grantAuthority(db,g))},
  async afterConfirm({operator,session,method}){
   const g=await db.prepare("SELECT * FROM p_member_invitations WHERE email=? AND status='pending'").bind(operator.email).first<any>();if(!g)return
   const a=await grantAuthority(db,g);if(!a||operator.role!=='member'||method!=='email')throw new AuthError('invitation_authority_changed',403)
   const teams:string[]=JSON.parse(g.teams),teamSql=a.role==='manager'?teams.map(()=>"EXISTS(SELECT 1 FROM p_team_members WHERE operator_id=? AND team_id=?)").join(' AND '):'1'
   try{await commit(db,a,[db.prepare('INSERT INTO p_members(operator_id,role) VALUES(?,?)').bind(operator.id,g.role),...teams.map(team=>db.prepare('INSERT INTO p_team_members(team_id,operator_id) VALUES(?,?)').bind(team,operator.id)),db.prepare("UPDATE p_member_invitations SET status='accepted',accepted_id=? WHERE email=?").bind(operator.id,operator.email)],false,{sql:"EXISTS(SELECT 1 FROM p_member_invitations WHERE email=? AND request_id=? AND status='pending' AND revoked_at IS NULL AND expires_at>? AND token_id=(SELECT source_token_id FROM oa_sessions WHERE id=?)) AND EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND version=? AND status='active') AND EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND role='member' AND status='active') AND "+teamSql,values:[g.email,g.request_id,Date.now(),session.id,a.id,a.nativeVersion,operator.id,...(a.role==='manager'?teams.flatMap(t=>[a.id,t]):[])]})}catch{throw new AuthError('invitation_authority_changed',403)}
  }
 }}
}
// Delegated issuance always goes through the product command so the role/team
// grant is pinned before Base creates or sends an invitation capability.
export async function directInviteBoundary(request:Request,env:Bindings,auth:ReturnType<typeof operatorAuth>){
 const path=new URL(request.url).pathname
 if(request.method!=='POST')return null
 if(path==='/auth/confirm'){
  let input:any;try{const copy=request.clone();input=copy.headers.get('content-type')?.includes('application/json')?await copy.json():Object.fromEntries(new URLSearchParams(await copy.text()))}catch{return null}
  if(typeof input.token!=='string'||input.token.length>200)return null
  const digest=await hashToken(env.SESSION_SECRET,'link',input.token)
  let g=await env.DB.prepare("SELECT g.*,t.id AS presented_token,t.kind AS token_kind,t.revoked_at AS token_revoked,t.consumed_at AS token_consumed,t.expires_at AS token_expiry FROM oa_tokens t JOIN oa_operators o ON o.id=t.operator_id JOIN p_member_invitations g ON g.email=o.email WHERE t.token_hash=?").bind(digest).first<any>()
  if(g&&g.token_id===null&&g.token_binding_pending===0){const current=await bindLegacyGrant(env.DB,g);g={...g,...current}}
  if(g&&(g.status==='pending'||g.token_kind==='invite')&&(g.status!=='pending'||g.token_id!==g.presented_token||g.token_revoked!==null||g.token_consumed!==null||g.token_expiry<=Date.now()||!await grantAuthority(env.DB,g)))return Response.json({error:'This invitation is no longer valid. Ask for a fresh invitation.'},{status:403})
  return null
 }
 if(path!=='/auth/invite')return null
 const session=await auth.getSession(request);if(session?.operator.role==='member')return Response.json({error:'Use the team invitation form to choose the permitted role and teams.'},{status:403})
 // Nobody asked for an invitation, so it is held like any other letter. A sign-in link they ask for themselves is not.
 const invited=session&&await requestedEmail(request),stop=invited?await stopped(env.DB,invited):null
 if(stop)return Response.json({error:saidStop(stop)+' Nothing was sent. The owner can lift that on Clients if they asked for email again.'},{status:409})
 return null
}
export async function memberAuthHandler(request:Request,env:Bindings,auth:ReturnType<typeof operatorAuth>){
 if(await reservedEmailChange(request))return Response.json({error:'email_reserved'},{status:403,headers:{'cache-control':'no-store'}})
 const path=new URL(request.url).pathname
 // Whoever stops being owner or admin of the account becomes a plain member here, also where an earlier release kept their rank.
 if(path==='/auth/operator/role')await env.DB.prepare("UPDATE p_members SET role='sales' WHERE role='admin' AND operator_id IN (SELECT id FROM oa_operators WHERE role IN ('owner','admin'))").run()
 const response=await directInviteBoundary(request,env,auth)??await createAuthHandler(auth)(request)
 if(path==='/auth/invite/cancel'&&response?.ok)await syncInvitationRevocations(env.DB)
 return response
}
// Base returns the live capability only to the native owner when delivery fails.
// Its current declaration describes development delivery but omits this response.
function invitationResult(id:string, actor:Actor, address:string, native:{delivery?:string; inviteUrl?:string; expiresAt?:number}, expiresAt?:number) {
 const result={id,status:'invited',expiresAt}
 if(native.delivery==='failed'){
  if(actor.role==='owner'&&native.inviteUrl&&native.expiresAt){
   return {...result,delivery:'failed',inviteUrl:native.inviteUrl,expiresAt:native.expiresAt,
    message:`Email delivery failed. Copy this one-time link now and share it privately with ${address}. It won’t be shown again.`}
  }
  return {id,status:'needs_review',message:'Email delivery failed. Ask the owner to issue a fresh invitation.'}
 }
 if(native.delivery==='none')return {...result,delivery:'none',message:'Invitation created. This environment does not send email.'}
 return {...result,message:'Invitation submitted for delivery. Access starts after acceptance.'}
}

export async function inviteMember(env:Bindings,a:Actor,p:Record<string,unknown>,request:Request){
 need(['owner','admin','manager'].includes(a.role),'Your role cannot invite members',403)
 const role=String(p.role);need((roles as readonly string[]).includes(role),'Choose a product role')
 if(a.role==='admin')need(role!=='admin','Only the owner invites admins',403)
 if(a.role==='manager')need(['sales','content_editor','viewer'].includes(role),'Managers invite sales, content editors and viewers',403)
 const db=env.DB,address=email(p.email),displayName=text(p.displayName,'a member name',100),teams=Array.isArray(p.teams)?[...new Set(p.teams.map(String))]:Object.keys(p).filter(k=>k.startsWith('inviteTeam:')&&p[k]==='yes').map(k=>k.slice(11))
 need(teams.length<=50,'Choose at most 50 teams');if(a.role==='manager')need(teams.length,'Managers invite into their own teams',403)
 await mayEmail(db,address)
 for(const team of teams){need(await db.prepare('SELECT id FROM p_teams WHERE id=?').bind(team).first(),'Team not found');if(a.role==='manager')need(await db.prepare('SELECT 1 FROM p_team_members WHERE operator_id=? AND team_id=?').bind(a.id,team).first(),'Invite only into your own teams',403)}
 const existing=await db.prepare(`SELECT o.id,o.role,o.status,o.version,o.display_name,m.role AS member_role,c.operator_version AS hold_version
  FROM oa_operators o LEFT JOIN p_members m ON m.operator_id=o.id
  LEFT JOIN oa_invitation_cancellations c ON c.operator_id=o.id WHERE o.email=?`).bind(address)
  .first<{id:string;role:string;status:string;version:number;display_name:string;member_role:string|null;hold_version:number|null}>()
 const old=await db.prepare('SELECT * FROM p_member_invitations WHERE email=?').bind(address).first<any>()
 const conflict='This account already exists. Manage its current membership instead.'
 if(existing?.member_role){
  // Restores retain membership and omit invitation grants. Base keeps the hold
  // through reissue, then clears it atomically with fresh acceptance.
  const held=existing.status==='inactive'&&existing.hold_version===existing.version
  const pending=existing.status==='invited'&&existing.hold_version===existing.version-1
  need(a.role==='owner'&&!old&&existing.role==='member'&&(held||pending),conflict,409)
  const retained=(await db.prepare('SELECT team_id FROM p_team_members WHERE operator_id=?').bind(existing.id).all<{team_id:string}>()).results
  need(role===existing.member_role&&retained.length===teams.length&&retained.every(t=>teams.includes(t.team_id)),
   'Choose the restored member’s existing role and teams. You can change them after acceptance.',409)
  const native=await operatorAuth(env).invite(request,{email:address,displayName:existing.display_name,role:'member',returnTo:'/app'})
  return invitationResult(existing.id,a,address,native)
 }
 need(!existing||((existing.status==='invited'||(existing.status==='inactive'&&old?.revoked_at&&existing.hold_version===existing.version))&&existing.role==='member'&&(old?.status==='pending'||a.role==='owner')),conflict,409)
 if(old)need(old.status==='pending','Manage the joined member instead',409)
 const current=await issuer(db,a.id);need(current,'Active inviter required',403)
 const requestId=crypto.randomUUID(),expiresAt=Date.now()+7*86400000
 await commit(db,a,[db.prepare("INSERT INTO p_member_invitations(email,request_id,role,teams,issuer_id,issuer_native_version,issuer_member_version,expires_at,status,token_binding_pending) VALUES(?,?,?,?,?,?,?,?,'pending',1) ON CONFLICT(email) DO UPDATE SET request_id=excluded.request_id,role=excluded.role,teams=excluded.teams,issuer_id=excluded.issuer_id,issuer_native_version=excluded.issuer_native_version,issuer_member_version=excluded.issuer_member_version,expires_at=excluded.expires_at,status='pending',accepted_id=NULL,revoked_at=NULL,token_id=NULL,token_binding_pending=1").bind(address,requestId,role,JSON.stringify(teams),a.id,current.nativeVersion,current.memberVersion,expiresAt)],false,{sql:(existing?"EXISTS(SELECT 1 FROM oa_operators WHERE email=? AND status IN ('invited','inactive') AND role='member')":"NOT EXISTS(SELECT 1 FROM oa_operators WHERE email=?)")+(old?" AND EXISTS(SELECT 1 FROM p_member_invitations WHERE email=? AND request_id=? AND status='pending')":'')+(a.role==='manager'?' AND '+teams.map(()=>"EXISTS(SELECT 1 FROM p_team_members WHERE operator_id=? AND team_id=?)").join(' AND '):''),values:[address,...(old?[address,old.request_id]:[]),...(a.role==='manager'?teams.flatMap(t=>[a.id,t]):[])]})
 try{const native=await operatorAuth(env).invite(request,{email:address,displayName,role:'member',returnTo:'/app'});
  const bound=await db.prepare("UPDATE p_member_invitations SET token_id=(SELECT t.id FROM oa_tokens t JOIN oa_operators o ON o.id=t.operator_id WHERE o.email=? AND t.kind='invite' AND t.issuer_id=? AND t.revoked_at IS NULL AND t.consumed_at IS NULL AND t.operator_version=o.version AND o.status='invited' ORDER BY t.created_at DESC,t.id DESC LIMIT 1) WHERE email=? AND request_id=? AND revoked_at IS NULL AND status='pending' RETURNING token_id").bind(address,a.id,address,requestId).first<any>();need(bound?.token_id,'Invitation binding changed',409)
  return invitationResult(requestId,a,address,native,expiresAt)}
 catch{return {id:requestId,status:'needs_review',message:'The invitation request is recorded, but delivery was not confirmed. Ask the owner to review it before retrying.'}}
}
/** rer keeps operator@rer.invalid for its own operator account: a self email change never takes a @rer.invalid address.
 *  Reads the body as Base's readInput does (JSON or a urlencoded form; Base refuses duplicate fields), so it sees the email the route would. */
async function reservedEmailChange(request: Request) {
 if (new URL(request.url).pathname !== '/auth/email' || request.method !== 'POST') return false
 return (await requestedEmail(request))?.trim().toLowerCase().endsWith('@rer.invalid') ?? false
}
async function requestedEmail(request: Request): Promise<string | null> {
 const type = request.headers.get('content-type')?.split(';')[0], text = await boundedText(request.clone())
 if (text === null) return null
 let email: unknown
 try { email = type === 'application/json' ? (JSON.parse(text) as { email?: unknown })?.email : type === 'application/x-www-form-urlencoded' ? new URLSearchParams(text).get('email') : undefined } catch { return null }
 return typeof email === 'string' ? email : null
}
/** The body as UTF-8, read no further than Base's 8 KiB input limit (null past it or unreadable: Base refuses those too). */
async function boundedText(request: { body: ReadableStream<Uint8Array> | null }) {
 const reader = request.body?.getReader(), chunks: Uint8Array[] = []
 let length = 0
 if (!reader) return ''
 try {
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
   length += next.value.byteLength
   if (length > 8192) { await reader.cancel(); return null }
   chunks.push(next.value)
  }
  const bytes = new Uint8Array(length); let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
 } catch { return null }
}
