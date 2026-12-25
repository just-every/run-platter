import { paymentTerms } from './payment-terms'
import { documentFields } from './documents/blocks'
import { sectionConditions } from './conditional'
import { copyAttachments } from './attachments'
export interface Actor { id:string; email:string; role:'owner'|'admin'|'manager'|'sales'|'content_editor'|'viewer'|'billing'|'member'|'agent'; keyId?:string; scopes?:readonly string[]; memberVersion?:number; permission?:{sql:string;values:any[]}; /** The shared agent door adds its own live check to each transaction. */ batch?:(statements:D1PreparedStatement[])=>Promise<unknown>; /** The owner's lasting yes this agent's send runs on. */ standing?:string; /** When a call that waited for a person was asked. */ askedAt?:number; /** A yes of the company’s covered words that name the client’s expiry warning. */ toldOfWarning?:true }
export const fail = (message:string,status=400):never => { throw Object.assign(new Error(message),{status}) }
export function need(value:unknown,message:string,status=400):asserts value { if(!value)fail(message,status) }
/** What an agent is told beside a refusal: its own code, and a next step that works. `uncertain` marks one where a message may have left. */
export type Refusal={code:string;next:string;uncertain?:true}
export function needKnown(value:unknown,message:string,refusal:Refusal,status=409):asserts value { if(!value)throw Object.assign(new Error(message),{status,refusal}) }
export function text(value:unknown,label:string,max=200) { need(typeof value==='string'&&value.trim().length>0&&value.length<=max,`Enter ${label} (up to ${max} characters)`);return value.trim() }
export const hash=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('')
export const secret=()=>crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','')
export function email(value:unknown){const v=text(value,'an email address',254).toLowerCase();need(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),'Enter a valid email address');return v}
export function dollars(value:unknown,field?:string){const written=String(value??'').trim(),v=/^\$?\s*\d{1,3}(,\d{3}){1,2}(\.\d{1,2})?$/.test(written)?written.replace(/[$,\s]/g,''):written.replace(/^\$\s*/,'');if(!/^\d{1,8}(\.\d{1,2})?$/.test(v))throw Object.assign(new Error('Enter a positive price with at most two decimal places'),{status:400,field});const n=Math.round(Number(v)*100);need(n>0&&n<=1000000000,'Price must be between $0.01 and $10,000,000');return n}
export function exact(row:any,input:Record<string,unknown>){need(row.version===Number(input.version),'This proposal changed. Reload before continuing.',409)}
// A key the owner issued stands alone. One that stands for a Business agent also needs that Business connection live:
// not stopped, paused, withdrawn or out of current policy. Migration 0132 names these tables.
const doorLive=`(substr(k.token_hash,1,5)<>'door:' OR EXISTS(SELECT 1 FROM p_door_keys d JOIN agent_door_agents g ON g.id=d.agent_id AND g.sponsor=k.owner_id AND g.revoked=0
 JOIN agent_door_state s ON s.id=1 AND s.local_paused=0 AND json_extract(s.envelope,'$.paused')=0 AND json_extract(s.envelope,'$.exp')>unixepoch()
 JOIN bs_settings b ON b.singleton=1 AND b.stopped=0
 WHERE d.key_id=k.id AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=d.consent)
  AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=d.agent_id)))`
export function agentAuthority(a:Actor){
 return {sql:`EXISTS(SELECT 1 FROM p_agent_keys k JOIN oa_operators o ON o.id=k.owner_id WHERE k.id=? AND k.owner_id=? AND k.revoked_at IS NULL AND k.expires_at>MAX(?,COALESCE((SELECT observed_at FROM p_expiry_clock WHERE singleton=1),0)) AND o.role='owner' AND o.status='active' AND o.version=k.owner_version AND ${doorLive})`,values:[a.keyId!,a.id,Date.now()]}
}
export function authority(db:D1Database,a:Actor,owner=false){
 if(owner)need(['owner','admin'].includes(a.role)||a.permission,'Scoped proposal authority required',403)
 const grant=a.role==='agent'?agentAuthority(a):undefined
 const sql=grant?.sql??`EXISTS(SELECT 1 FROM oa_operators o LEFT JOIN p_members m ON m.operator_id=o.id WHERE o.id=? AND o.status='active' AND ${a.role==='owner'?"o.role='owner'": "o.role IN ('member','admin') AND CASE WHEN o.role='admin' THEN 'admin' ELSE COALESCE(m.role,'sales') END=? AND COALESCE(m.version,0)=?"})`
 const values:any[]=grant?.values??(a.role==='owner'?[a.id]:[a.id,a.role,a.memberVersion??0])
 const permission=a.permission
 return db.prepare(`INSERT INTO p_guard(ok) VALUES((${sql})${permission?' AND ('+permission.sql+')':''})`).bind(...values,...(permission?.values??[]))
}
export async function commit(db:D1Database,a:Actor,writes:D1PreparedStatement[],owner=false,guard?:{sql:string,values:any[]}){
 const statements=[authority(db,a,owner),...(guard?[db.prepare(`INSERT INTO p_guard(ok) VALUES((${guard.sql}))`).bind(...guard.values)]:[]),...writes,db.prepare('DELETE FROM p_guard')]
 try{await (a.batch?a.batch(statements):db.batch(statements))}catch(e){if(String(e).includes('CHECK constraint')||String(e).includes('UNIQUE constraint')||String(e).includes('FOREIGN KEY'))fail('The record changed or is already in use. Reload before continuing.',409);throw e}
}
/** p_proposals.deposit_bps cannot hold 0. An offer that asks for nothing up front keeps 1 there and says so in no_deposit. */
export const depositColumns=(bps:number):[number,number]=>[Math.max(1,bps),bps===0?1:0]
/** A row read from p_proposals, with the deposit it really asks for. */
export function askedDeposit<T>(stored:T):T{const row=stored as any;if(row&&row.no_deposit&&row.deposit_bps===1)row.deposit_bps=0;if(row)delete row.no_deposit;return stored}
export async function proposal(db:D1Database,id:unknown){const row=askedDeposit(await db.prepare('SELECT p.*,lang.locale AS client_locale FROM p_proposals p LEFT JOIN p_client_locales lang ON lang.proposal_id=p.id WHERE p.id=?').bind(text(id,'proposal')).first<any>());need(row,'Proposal not found',404);const withdrawal=await db.prepare('SELECT id FROM p_withdrawals WHERE proposal_id=? AND revision=?').bind(row.id,row.revision).first();return withdrawal?{...row,status:'withdrawn'}:row}
/** An empty, retained option list identifies a document prepared for signatures only. */
export function isUnpriced(row:any){
 const options=typeof row.options==='string'?JSON.parse(row.options):row.options
 return Array.isArray(options)&&options.length===0
}
export const snapshot=(row:any)=>({...documentFields(row),...(isUnpriced(row)?{documentType:'unpriced'}:{}),...(paymentTerms(row)?{payment_terms:paymentTerms(row)}:{}),...(row.payment_days!=null?{payment_days:row.payment_days}:{}),...(row.recipient_plan&&row.recipient_plan!=='[]'&&(!Array.isArray(row.recipient_plan)||row.recipient_plan.length)?{recipient_plan:typeof row.recipient_plan==='string'?JSON.parse(row.recipient_plan):row.recipient_plan}:{}),...(row.client_locale?{client_locale:row.client_locale}:{}),id:row.id,client_id:row.client_id,title:row.title,scope:row.scope,...(Object.keys(sectionConditions(row.section_conditions)).length?{section_conditions:sectionConditions(row.section_conditions)}:{}),...(row.terms?{terms:row.terms}:{}),revision:row.revision,deposit_bps:row.deposit_bps,...(row.attachments&&row.attachments!=='[]'&&(!Array.isArray(row.attachments)||row.attachments.length)?{attachments:copyAttachments(typeof row.attachments==='string'?JSON.parse(row.attachments):row.attachments)}:{}),options:typeof row.options==='string'?JSON.parse(row.options):row.options,currency:row.currency??'AUD'})
