import type { Bindings } from '../auth.server'
import { readCollectionIntent } from './collection'
import { providerCredential } from './connections'
import { currentTime } from './expiry-time'
import { dispatchMail, queueMail } from './mail'
import { commit, hash, need, type Actor } from './model'
import { confirmedPaymentFailure, failureReason } from './payment-failure-notices'
import { permitted } from './permissions'

export async function observeDepositFailure(env:Bindings,saved:any,intent:any,connectionVersion:number){
 const db=env.DB,at=await currentTime(db),failure=confirmedPaymentFailure(saved,intent,at)
 if(!failure)return
 await db.prepare(`INSERT INTO p_deposit_recovery(id,intent_id,provider_attempt,reason,attempted_at,observed_at)
  SELECT ?,i.id,?,?,?,? FROM p_collection_intents i
  JOIN p_connections conn ON conn.id='workspace:stripe' AND conn.account_id=i.account_id
  WHERE i.id=? AND i.status='requires_payment_method' AND conn.version=? AND conn.status='connected' AND conn.broken_at IS NULL
  ON CONFLICT(intent_id,provider_attempt) DO NOTHING`)
  .bind(crypto.randomUUID(),failure.attempt,failure.reason,failure.attemptedAt,at,saved.id,connectionVersion).run()
}

// A deposit can be retried at its original total only while no receipt has been recorded.
const context=`SELECT i.*,r.id AS recovery_id,r.provider_attempt,r.reason,r.attempted_at,r.mail_id,r.review,
 a.email AS recipient,json_extract(a.snapshot,'$.title') AS title,inv.id AS invoice_id,inv.number AS invoice_number,
 s.token,conn.version AS connection_version,o.version AS owner_version,m.status AS mail_status,
 COALESCE((SELECT sum(receipt.cents) FROM p_payment_records receipt
  WHERE receipt.proposal_id=p.id AND receipt.revision=p.revision AND receipt.currency=a.currency),0) AS received_cents
 FROM p_proposals p
 JOIN p_acceptances a ON a.proposal_id=p.id AND a.revision=p.revision
 JOIN p_collection_intents i ON i.proposal_id=p.id AND i.revision=p.revision AND i.deposit_cents=a.deposit_cents AND i.currency=a.currency
 JOIN p_deposit_recovery r ON r.rowid=(SELECT last.rowid FROM p_deposit_recovery last WHERE last.intent_id=i.id
  ORDER BY last.attempted_at DESC,last.observed_at DESC,last.rowid DESC LIMIT 1)
 JOIN oa_operators o ON o.id=? AND o.role='owner' AND o.status='active'
 LEFT JOIN p_invoices inv ON inv.proposal_id=p.id AND inv.currency=a.currency
 LEFT JOIN p_clients c ON c.id=p.client_id AND c.email=a.email
 LEFT JOIN p_signature_facts f ON f.proposal_id=p.id AND f.revision=p.revision AND f.method='mailbox code' AND f.verified_at IS NOT NULL
 LEFT JOIN p_shares s ON s.proposal_id=p.id AND s.revision=p.revision AND s.slot_id='client'
  AND c.id IS NOT NULL AND f.proposal_id IS NOT NULL AND COALESCE(s.recipient,c.email)=a.email
 LEFT JOIN p_connections conn ON conn.id='workspace:stripe' AND conn.account_id=i.account_id
  AND conn.status='connected' AND conn.broken_at IS NULL
  AND EXISTS(SELECT 1 FROM p_connection_secrets secret WHERE secret.connection_id=conn.id)
 LEFT JOIN p_mail m ON m.id=r.mail_id
 WHERE p.id=? AND p.status='accepted' AND i.authorized_at IS NOT NULL
 AND json_extract(a.snapshot,'$.collectionPolicy.enabled')=1 AND COALESCE(json_extract(a.snapshot,'$.recipient_plan'),'[]')='[]'
 AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)`

const eligible=`status='requires_payment_method' AND received_cents=0 AND invoice_id IS NOT NULL
 AND token IS NOT NULL AND connection_version IS NOT NULL AND provider_intent IS NOT NULL`

interface RecoveryContext {
 id:string; proposal_id:string; revision:number; account_id:string; provider_intent:string; authorized_at:number
 status:string; currency:string; cents:number; deposit_cents:number; received_cents:number
 recovery_id:string; provider_attempt:string; reason:string; attempted_at:number; mail_id:string|null
 review:string|null; mail_status:string|null; recipient:string; title:string
 invoice_id:string|null; invoice_number:string|null; token:string|null; connection_version:number|null; owner_version:number
}

async function recoveryDraft(env:Bindings,row:RecoveryContext){
 const subject='Complete deposit payment for '+row.invoice_number
 const paymentUrl=new URL('/p/'+encodeURIComponent(row.token!)+'#deposit-payment',env.AUTH_ORIGIN).href
 const body=`The deposit payment for “${row.title}” (invoice ${row.invoice_number}) failed. ${failureReason(row.reason)}

The outstanding deposit is ${(row.deposit_cents/100).toFixed(2)} ${row.currency}.${row.cents>row.deposit_cents?` The payment total including the card fee is ${(row.cents/100).toFixed(2)} ${row.currency}.`:''}

Verify your email and review the deposit before retrying your payment:
${paymentUrl}`
 const review=await hash(JSON.stringify([row.recovery_id,row.id,row.revision,row.owner_version,row.connection_version,row.provider_intent,row.invoice_id,row.recipient,subject,body]))
 return {recipient:row.recipient,subject,body,review}
}

export async function depositRecoveryView(env:Bindings,actor:Actor,id:string){
 if(actor.role!=='owner')return
 const row=await env.DB.prepare(`SELECT *,(${eligible}) AS can_draft FROM (${context})`).bind(actor.id,id).first<RecoveryContext & {can_draft:number}>()
 if(!row)return
 const outstanding=row.status==='succeeded'?0:Math.max(0,row.deposit_cents-row.received_cents)
 return {reason:failureReason(row.reason),attemptedAt:row.attempted_at,outstanding,currency:row.currency,
  invoiceId:row.invoice_id,invoiceNumber:row.invoice_number,status:row.mail_id?(row.mail_status??'recorded'):null,
  draft:row.can_draft&&!row.mail_id?await recoveryDraft(env,row):null}
}

async function currentFailure(env:Bindings,row:RecoveryContext){
 const credential=await providerCredential(env,'workspace:stripe')
 if(credential.connection.version!==row.connection_version||credential.secret.accountId!==row.account_id)return false
 const intent=await readCollectionIntent(env,credential,row)
 const failure=confirmedPaymentFailure(row,intent,await currentTime(env.DB))
 return failure?.attempt===row.provider_attempt&&failure.reason===row.reason
}

export async function sendDepositRecovery(env:Bindings,actor:Actor,input:Record<string,unknown>){
 need(actor.role==='owner','Only the owner can approve deposit recovery email',403)
 need(input.consent===true||input.consent==='yes','Approve the reviewed email before sending')
 const {id}=await permitted(env.DB,actor,input.id,'send'),db=env.DB
 const row=await db.prepare(`SELECT * FROM (${context}) WHERE ${eligible} AND mail_id IS NULL`).bind(actor.id,id).first<RecoveryContext>()
 need(row,'This deposit recovery draft is no longer available. Reload the proposal.',409)
 const draft=await recoveryDraft(env,row)
 need(input.review===draft.review,'The deposit recovery draft changed. Review it again.',409)
 need(await currentFailure(env,row),'Stripe no longer confirms this failed attempt as current. Refresh the deposit status before sending.',409)
 const mailId=crypto.randomUUID()
 await commit(db,actor,[
  queueMail(env,id,draft.recipient,draft.subject,draft.body,actor.id,null,mailId),
  db.prepare('UPDATE p_deposit_recovery SET mail_id=?,review=? WHERE id=?').bind(mailId,draft.review,row.recovery_id),
 ],true,{sql:`EXISTS(SELECT 1 FROM (${context}) WHERE ${eligible} AND mail_id IS NULL
  AND recovery_id=? AND invoice_id=? AND recipient=? AND token=? AND connection_version=? AND owner_version=?)`,
  values:[actor.id,id,row.recovery_id,row.invoice_id,row.recipient,row.token,row.connection_version,row.owner_version]})
 await dispatchMail(env,id,mailId)
 return {id,status:(await db.prepare('SELECT status FROM p_mail WHERE id=?').bind(mailId).first<{status:string}>())!.status}
}

export async function recoveryMailAuthority(env:Bindings,mail:any,verifyProvider:boolean){
 const db=env.DB
 if(!await db.prepare('SELECT 1 FROM p_deposit_recovery WHERE mail_id=?').bind(mail.id).first())return
 const read=()=>db.prepare(`SELECT * FROM (${context}) WHERE ${eligible} AND mail_id=?`)
  .bind(mail.sender_id,mail.proposal_id,mail.id).first<RecoveryContext>()
 let row=await read()
 const held='The deposit recovery email is stale. Review the current deposit.'
 need(row,held,403)
 if(verifyProvider){
  need(await currentFailure(env,row).catch(()=>false),held,403)
  row=await read()
  need(row,held,403)
 }
 const draft=await recoveryDraft(env,row)
 need(draft.review===row.review&&row.revision===mail.proposal_revision&&draft.recipient===mail.recipient&&draft.subject===mail.subject&&draft.body===mail.body,held,403)
}
