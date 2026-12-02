// Adapted from Lanyard's revocable owner-bound agent credentials.
import { operatorAuth,type Bindings } from '../auth.server'
import { fail,need,text,hash,secret,commit,type Actor } from './model'
/** rer's own operator account (`rer signin --as operator`): a member at a reserved address that never receives mail, signed in by email link. */
export const RER_OPERATOR_EMAIL='operator@rer.invalid'
const rerOperator=(session:{kind:string;operator:{email:string;role:string}})=>session.kind==='native'&&session.operator.role==='member'&&session.operator.email.toLowerCase()===RER_OPERATOR_EMAIL
export async function principal(request:Request,env:Bindings,agent=false,rest=false):Promise<Actor>{
 if(agent){const token=request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];need(token&&token.length<200,'Agent credential required',401);const k=await env.DB.prepare(`SELECT k.*,o.email FROM p_agent_keys k JOIN oa_operators o ON o.id=k.owner_id WHERE token_hash=? AND revoked_at IS NULL AND expires_at>? AND o.role='owner' AND o.status='active' AND o.version=k.owner_version`).bind(await hash(token),Date.now()).first<any>();need(k,'Agent credential expired or revoked',401);need(rest||!await env.DB.prepare('SELECT 1 FROM p_rest_keys WHERE key_id=?').bind(k.id).first(),'Use the scoped public API for this key',403);return{id:k.owner_id,email:k.email,role:'agent',keyId:k.id}}
 const session=await operatorAuth(env).getSession(request);need(session,'Sign in to continue',401);const o=session.operator;need(!await env.DB.prepare("SELECT email FROM p_member_invitations WHERE email=? AND status='pending'").bind(o.email).first(),'Finish a valid team invitation before accessing proposals',403);need(['owner','member','admin'].includes(o.role),'This role cannot access proposals',403)
 const read=()=>env.DB.prepare('SELECT role,version FROM p_members WHERE operator_id=?').bind(o.id).first<any>()
 let member=await read()
 // rer's operator account joins as a viewer on first sign-in, never the default sales role.
 if(!member&&rerOperator(session)){await env.DB.prepare("INSERT INTO p_members(operator_id,role) VALUES(?,'viewer') ON CONFLICT(operator_id) DO NOTHING").bind(o.id).run();member=await read()}
 return{id:o.id,email:o.email,role:o.role==='owner'?'owner':o.role==='admin'?'admin':member?.role??'sales',memberVersion:member?.version??0}
}
export async function agentKeys(db:D1Database,a:Actor){return a.role==='owner'?(await db.prepare('SELECT id,label,created_at AS createdAt,expires_at AS expiresAt,revoked_at AS revokedAt FROM p_agent_keys WHERE owner_id=? ORDER BY created_at DESC').bind(a.id).all()).results:[]}
export async function credentialCommand(db:D1Database,a:Actor,name:string,p:Record<string,unknown>){need(a.role==='owner','Only the owner manages agent access',403)
 if(name==='agent.create'){const id=crypto.randomUUID(),token='platter_'+secret(),at=Date.now(),expiresAt=at+30*86400000;await commit(db,a,[db.prepare(`INSERT INTO p_agent_keys(id,owner_id,owner_version,label,token_hash,created_at,expires_at) SELECT ?,id,version,?,?,?,? FROM oa_operators WHERE id=? AND role='owner' AND status='active'`).bind(id,text(p.label,'a label',80),await hash(token),at,expiresAt,a.id)],true);return{id,token,expiresAt}}
 if(name==='agent.revoke'){await commit(db,a,[db.prepare('UPDATE p_agent_keys SET revoked_at=? WHERE id=? AND owner_id=?').bind(Date.now(),text(p.id,'agent key'),a.id)],true);return{revoked:true}}
 fail('Unknown access command',404)
}

/** Resolve current product authority for retained scheduled business actions. */
export async function actorById(db:D1Database,id:string):Promise<Actor|undefined>{
 const row=await db.prepare("SELECT o.id,o.email,CASE WHEN o.role IN ('owner','admin') THEN o.role ELSE COALESCE(m.role,'sales') END AS role,COALESCE(m.version,0) AS memberVersion FROM oa_operators o LEFT JOIN p_members m ON m.operator_id=o.id WHERE o.id=? AND o.status='active'").bind(id).first<Actor>()
 return row??undefined
}
