import type { Bindings } from '../auth.server'
import { hash, type Actor } from './model'

export const hostedPath='/hosted-signing'
export const hostedLifetime=2*60*60*1000
const lockAge=86400

export type HostedSession={
 device_hash:string; proposal_id:string; revision:number; host_id:string; started_at:number;
 require_mailbox:number; single_signer_name:string|null; step:string|null; slot_id:string|null; invitation_hash:string|null;
 verification_method:string|null; verified_at:number|null; code_generation:number|null;
}
export type HostedSigning={
 session:HostedSession; host:Actor; hostName:string; method:string|null; recipientSlot:string|null;
}

const cookieName=(env:Bindings)=>env.AUTH_LOCAL==='true'
 ? 'platter_handoff_'+(new URL(env.AUTH_ORIGIN).port||'80')
 : '__Host-platter_handoff'

export function hostedCookie(env:Bindings, value:string){
 return `${cookieName(env)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${value?lockAge:0}${env.AUTH_ORIGIN.startsWith('https:')?'; Secure':''}`
}

export async function deviceHandoff(env:Bindings,request:Request){
 const name=cookieName(env)+'='
 const value=request.headers.get('cookie')?.split(';').map(part=>part.trim()).find(part=>part.startsWith(name))?.slice(name.length)
 if(!value||!/^([a-f0-9]{64})$/.test(value))return null
 return env.DB.prepare('SELECT * FROM p_hosted_signing WHERE device_hash=? AND started_at>?').bind(await hash(value),Date.now()-lockAge*1000).first<HostedSession>()
}

export function handoffRedirect(location=hostedPath,cookie?:string){
 return new Response(null,{status:303,headers:{location,'cache-control':'no-store','referrer-policy':'strict-origin',...(cookie?{'set-cookie':cookie}:{})}})
}

export function lockedWorkspace(request:Request){
 if((request.method==='GET'||request.method==='HEAD')&&(request.headers.get('accept')??'').includes('text/html'))return handoffRedirect()
 return Response.json({error:'Workspace locked for in-person signing. The host must sign in again.'},{status:423,headers:{'cache-control':'no-store'}})
}

export const clearHostedStep='step=NULL,slot_id=NULL,invitation_hash=NULL,verification_method=NULL,verified_at=NULL,code_generation=NULL'

export function hostedStepGuard({session,method}:HostedSigning,token:string){
 return {
  sql:`EXISTS(SELECT 1 FROM p_hosted_signing h JOIN p_proposals p ON p.id=h.proposal_id AND p.revision=h.revision
   JOIN p_shares i ON i.proposal_id=h.proposal_id AND i.revision=h.revision AND i.slot_id=h.slot_id
   WHERE h.device_hash=? AND h.step=? AND i.token=? AND h.started_at>?
   AND (CASE WHEN p.recipient_plan='[]'
    THEN EXISTS(SELECT 1 FROM p_signer_methods m WHERE m.proposal_id=p.id AND m.method='SMS code')
    ELSE EXISTS(SELECT 1 FROM p_hosted_sms_choices a WHERE a.proposal_id=p.id AND a.slot_id=h.slot_id)
   END)=?
   AND NOT EXISTS(SELECT 1 FROM p_recipient_signatures r WHERE r.proposal_id=p.id AND r.revision=p.revision AND r.slot_id=h.slot_id)
   AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=h.proposal_id AND w.revision=h.revision))`,
  values:[session.device_hash,session.step,token,Date.now()-hostedLifetime,method==='SMS code'?1:0],
 }
}
