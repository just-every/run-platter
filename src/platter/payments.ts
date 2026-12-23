import { changeFromForm } from './agreement-changes'
import { shareOfflineInvoice } from './offline-invoice-view'
import { prepareOfflineInvoice, issueOfflineInvoice } from './offline-invoice-issue'
import { offlineAccountingCommand } from './offline-accounting'
import { allocatePayment, completePaymentMilestone, financeRoles, paymentRequestId } from './payment-allocations'
import { heldCharge, paidCharge, stripeEventDate } from './payment-evidence'
import { likelySame, offlineMethod, readMethod, storedMethod, twinColumns, twinWords, type Twin } from './payment-methods'
import { settledByHand } from './deposit-mismatch'
import { permitted, scope } from './permissions'
import { currentTime, localDate } from './expiry-time'
import { installationZone } from './reports/report-state'
import type { Bindings } from '../auth.server'
import { providerCredential, connectedJson, providerFetch } from './connections'
import { isUnpriced, commit, dollars, need, text, type Actor } from './model'
const finance=financeRoles
export async function paymentState(env:Bindings,a:Actor){
 if(!finance.includes(a.role))return []
 const allocations=(await env.DB.prepare('SELECT payment_id,cents FROM p_payment_allocations').all<any>()).results
 const refunds=(await env.DB.prepare('SELECT * FROM p_refunds ORDER BY requested_at,id').all<any>()).results
 const visibility = scope(a, 'view')
 const receipts = await env.DB.prepare(`SELECT r.* FROM p_payment_records r JOIN p_proposals p ON p.id=r.proposal_id
  WHERE (${visibility.sql}) ORDER BY r.recorded_at,r.id`).bind(...visibility.values).all<any>()
 return receipts.results.map(p => {
  const allocatedCents = allocations.filter(x => x.payment_id === p.id).reduce((n, x) => n + x.cents, 0)
  const history = refunds.filter(r => r.payment_id === p.id)
  const heldCents = history.reduce((n, r) => n + r.cents, 0)
  const unallocatedCents = Math.max(0, p.cents - allocatedCents - (p.method === 'stripe' ? 0 : heldCents))
  return { ...readMethod(p), allocatedCents, unallocatedCents, refunds: history, heldCents }
 })
}

function paymentDate(value: unknown) {
 const day = text(value, 'the payment date', 10), at = new Date(day + 'T00:00:00Z')
 need(/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(at.getTime()) && at.toISOString().slice(0, 10) === day, 'Use a valid payment date')
 return day
}

type Guard = { sql: string; values: unknown[] }
// Receipts name the accountable operator. The audit entry names the key that acted.
const auditActor = (a: Actor) => a.keyId ? 'agent:' + a.keyId : a.id
const agentAudit = (db: D1Database, a: Actor, action: string, subject: string) => a.keyId ? [
 db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)')
  .bind(crypto.randomUUID(), auditActor(a), a.role, action, subject, Date.now()),
] : []

export async function recordReceipt(db:D1Database,a:Actor,p:Record<string,unknown>,guard?:Guard){
 const id=(await permitted(db,a,p.id)).id,accepted=await db.prepare('SELECT * FROM p_acceptances WHERE proposal_id=?').bind(id).first<any>();need(accepted,'Accept the proposal before recording payment',409)
 need(!isUnpriced(JSON.parse(accepted.snapshot)),'This document has no agreed payment',409)
 const {method,methodName}=offlineMethod(p)
 const receivedOn=paymentDate(p.receivedOn)
 const cents=dollars(p.amount,'a payment amount'),reference=text(p.reference,'a payment reference',200),recordId=crypto.randomUUID(),requestId=paymentRequestId(p.requestId)
 need((p.revision===undefined||Number(p.revision)===accepted.revision)&&(p.currency===undefined||p.currency===accepted.currency),'The accepted agreement changed. Reload before recording.',409)
 need(p.consent===true||p.consent==='yes','Confirm that the money was received')
 const previous=await db.prepare('SELECT * FROM p_payment_records WHERE request_id=?').bind(requestId).first<any>()
 if(previous){need(previous.proposal_id===id&&previous.revision===accepted.revision&&previous.currency===accepted.currency&&previous.cents===cents&&previous.method===storedMethod(method)&&previous.method_name===methodName&&previous.reference===reference&&previous.received_on===receivedOn,'This request id already names a different receipt',409);return{id:previous.id,proposalId:id,recorded:true}}
 // An agent is asked before this. A person is asked here when the same money may stand under another method.
 if(a.role!=='agent'&&p.separate!==true&&p.separate!=='yes'){
  const twin=likelySame({proposalId:id,cents,receivedOn,requestId,method,methodName,reference},true)
  const same=await db.prepare(`SELECT ${twinColumns} ${twin.sql}`).bind(...twin.values).first<Twin>()
  need(!same,(same?twinWords(same):'')+' If this is a second payment, choose “Record it, this is a second payment” and record it again. Nothing was recorded.',409)
  guard={sql:`NOT EXISTS(SELECT 1 ${twin.sql})`,values:twin.values}
 }
 await commit(db,a,[...agentAudit(db,a,'payment.record',recordId),db.prepare('INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,method_name,reference,received_on,recorded_by,recorded_at,request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(recordId,id,accepted.revision,accepted.currency,cents,storedMethod(method),methodName,reference,receivedOn,a.id,Date.now(),requestId),settledByHand(db,id,accepted.revision,reference)],false,{sql:'EXISTS(SELECT 1 FROM p_acceptances WHERE proposal_id=? AND revision=? AND currency=? AND snapshot=?)'+(guard?' AND '+guard.sql:''),values:[id,accepted.revision,accepted.currency,accepted.snapshot,...(guard?.values??[])]})
 return {id:recordId,proposalId:id,recorded:true}
}

// Record an already confirmed return. The original receipt remains the source
// of the method, agreement and currency. No provider identifier is fabricated.
export async function recordReversal(db: D1Database, actor: Actor, input: Record<string, unknown>, guard?: Guard) {
 const proposal = await permitted(db, actor, input.id)
 const id = paymentRequestId(input.requestId), paymentId = text(input.paymentId, 'a received payment')
 need(typeof input.amount === 'string' || typeof input.amount === 'number', 'Enter the amount returned')
 const cents = dollars(input.amount, 'a returned amount'), reason = text(input.reason, 'a reversal reason', 1000)
 const day = paymentDate(input.reversedOn), currency = text(input.currency, 'the receipt currency', 3)
 need(input.consent === true || input.consent === 'yes', 'Confirm that the money was already returned')
 need(proposal.status === 'accepted' && (input.revision === proposal.revision || input.revision === String(proposal.revision)), 'Reload the accepted revision', 409)
 const binding = `FROM p_payment_records r JOIN p_acceptances a ON a.proposal_id=r.proposal_id AND a.revision=r.revision AND a.currency=r.currency
  JOIN p_proposals p ON p.id=a.proposal_id AND p.revision=a.revision AND p.status='accepted'
  WHERE r.id=? AND r.proposal_id=? AND r.revision=? AND r.currency=?
   AND r.method IN ('check','wire','ach_credit') AND r.provider_charge IS NULL`
 const values = [paymentId, proposal.id, proposal.revision, currency]
 const remaining = 'r.cents-(SELECT COALESCE(SUM(cents),0) FROM p_refunds WHERE payment_id=r.id)'
 const receipt = await db.prepare(`SELECT r.received_on, ${remaining} AS remaining ${binding}`)
  .bind(...values).first<{ received_on: string | null; remaining: number }>()
 need(receipt?.received_on, 'Choose an offline receipt for this agreement revision and currency', 409)
 need(day >= receipt.received_on && day <= localDate(await currentTime(db), await installationZone(db)), 'Use a reversal date from the receipt date through today', 409)

 const previous = await db.prepare('SELECT payment_id, cents, reason, refunded_on FROM p_refunds WHERE id=?').bind(id)
  .first<{ payment_id: string; cents: number; reason: string; refunded_on: string | null }>()
 const result = { id, proposalId: proposal.id, status: 'succeeded' }
 if (previous) {
  need(previous.payment_id === paymentId && previous.cents === cents && previous.reason === reason && previous.refunded_on === day, 'This request id already names a different reversal', 409)
  return result
 }
 need(cents <= receipt.remaining, 'The amount returned exceeds the remaining receipt', 409)
 // Recheck the binding, remaining cash and duplicate evidence in the same
 // transaction as the audit. A new form id must not count the same return twice.
 const now = Date.now()
 await commit(db, actor, [
  db.prepare(`INSERT INTO p_refunds(id,payment_id,cents,reason,status,requested_by,requested_at,completed_at,refunded_on)
   VALUES(?,?,?,?,'succeeded',?,?,?,?)`).bind(id, paymentId, cents, reason, actor.id, now, now, day),
  db.prepare('UPDATE p_payment_records SET version=version+1 WHERE id=?').bind(paymentId),
  db.prepare("INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,'payment.reverse',?,?)")
   .bind(crypto.randomUUID(), auditActor(actor), actor.role, id, now),
 ], false, {
  sql: `EXISTS(SELECT 1 ${binding} AND r.received_on<=?
    AND ?<=${remaining}
    AND NOT EXISTS(SELECT 1 FROM p_refunds WHERE payment_id=r.id AND refunded_on=? AND cents=? AND reason=?))${guard ? ' AND ' + guard.sql : ''}`,
  values: [...values, day, cents, day, cents, reason, ...(guard?.values ?? [])],
 })
 return result
}

async function chargeFor(env:Bindings,id:string){
 const credential=await providerCredential(env,'workspace:stripe'),charge=await connectedJson(env,credential,'https://api.stripe.com/v1/charges/'+encodeURIComponent(id))
 need(paidCharge(charge)&&charge.id===id&&Number.isSafeInteger(charge.amount)&&charge.amount>0&&Number.isSafeInteger(charge.amount_refunded)&&charge.amount_refunded>=0&&charge.amount_refunded<=charge.amount,'Stripe did not confirm a refundable successful charge',409)
 return {charge,credential,accountId:credential.secret.accountId}
}
export async function paymentCommand(env:Bindings,a:Actor,name:string,p:Record<string,unknown>){
 need(finance.includes(a.role),'Only owner, admins and billing manage payments and refunds',403)
 const db=env.DB
 if(name==='payment.invoice-share')return shareOfflineInvoice(env,a,p)
 if(name==='payment.invoice-prepare')return prepareOfflineInvoice(env,a,p)
 if(name==='payment.invoice-issue')return issueOfflineInvoice(env,a,p)
 if(['payment.invoice-link','payment.invoice-refresh','payment.accounting-sync'].includes(name))return offlineAccountingCommand(env,a,name,p)
 if(name==='payment.change')return changeFromForm(env,a,p)
 if(name==='payment.milestone-complete')return completePaymentMilestone(env,a,p)
 if(name==='payment.allocate')return allocatePayment(env,a,p)
 if(name==='payment.reverse')return recordReversal(db,a,p)
 if(name==='payment.record')return recordReceipt(db,a,p)
 if(name==='payment.bind'){
  const id=text(p.id,'a proposal'),accepted=await db.prepare('SELECT * FROM p_acceptances WHERE proposal_id=?').bind(id).first<any>();need(accepted,'Accept the proposal before linking its deposit',409)
  need(!isUnpriced(JSON.parse(accepted.snapshot)),'This document has no agreed payment',409)
  need(p.consent===true||p.consent==='yes','Confirm this Stripe charge belongs to the accepted deposit')
  const chargeId=text(p.chargeId,'the Stripe charge id',200),{charge,accountId}=await chargeFor(env,chargeId)
  need(charge.currency?.toUpperCase()===accepted.currency&&charge.amount===accepted.deposit_cents&&charge.metadata?.platter_proposal_id===id&&String(charge.metadata?.platter_revision)===String(accepted.revision),'The verified Stripe charge must match this accepted deposit, currency and revision',409)
  const receivedOn=stripeEventDate(charge.created)
  const old=await db.prepare('SELECT * FROM p_payment_records WHERE provider_charge=?').bind(chargeId).first<any>()
  if(old){
   need(old.method==='stripe'&&old.proposal_id===id&&old.revision===accepted.revision&&old.currency===accepted.currency&&old.cents===charge.amount&&old.reference===accountId,'Charge already belongs to a different agreement or account',409)
   if(old.received_on===null&&receivedOn)await commit(db,a,[db.prepare('UPDATE p_payment_records SET received_on=? WHERE id=? AND received_on IS NULL').bind(receivedOn,old.id)])
   return {id:old.id,proposalId:id}
  }
  need(charge.amount_refunded<charge.amount,'Stripe has already returned this whole charge. Nothing was linked.',409)
  need(!charge.amount_refunded,'Part of this charge went back to the client, so it is not the whole deposit. Nothing was linked. Record by hand only the sum the firm holds at Stripe, with method other and the charge id as the reference.',409)
  // Linked all the same, it carries the signed evidence for the bank.
  need(heldCharge(charge)||p.contested===true||p.contested==='yes','The client’s bank contests this charge, so the firm may not keep it. Nothing was linked. To answer the bank with the signed agreement, choose “Link it to answer the bank”, link it again and then verify the dispute.',409)
  if(p.separate!==true&&p.separate!=='yes'&&receivedOn){
   const twin=likelySame({proposalId:id,cents:charge.amount,receivedOn,requestId:chargeId,method:'stripe',methodName:null,reference:chargeId},true)
   const same=await db.prepare(`SELECT ${twinColumns} ${twin.sql}`).bind(...twin.values).first<Twin>()
   need(!same,(same?twinWords(same):'')+' If this charge is a second payment, choose “Record it, this is a second payment” and link it again. Nothing was linked.',409)
  }
  const recordId=crypto.randomUUID()
  await commit(db,a,[db.prepare("INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,provider_charge,reference,received_on,recorded_by,recorded_at) VALUES(?,?,?,?,?,'stripe',?,?,?,?,?)").bind(recordId,id,accepted.revision,accepted.currency,accepted.deposit_cents,chargeId,accountId,receivedOn,a.id,Date.now())])
  return {id:recordId,proposalId:id}
 }
 need(name==='payment.refund','Unknown payment action',404)
 const payment=await db.prepare('SELECT * FROM p_payment_records WHERE id=?').bind(text(p.paymentId,'a payment')).first<any>();need(payment&&payment.method==='stripe','Choose a linked Stripe deposit',404)
 const reason=text(p.reason,'a refund reason',1000),cents=dollars(p.amount,'a refund amount'),requestId=text(p.requestId,'a refund request id',100);need(/^[A-Za-z0-9_-]+$/.test(requestId),'Use an opaque refund request id')
 need(p.consent===true||p.consent==='yes','Confirm this refund explicitly')
 const previous=await db.prepare('SELECT * FROM p_refunds WHERE id=?').bind(requestId).first<any>()
 if(previous){need(previous.payment_id===payment.id&&previous.cents===cents&&previous.reason===reason,'This request id already names a different refund',409);return {id:requestId,proposalId:payment.proposal_id,status:previous.status}}
 const {charge,credential,accountId}=await chargeFor(env,payment.provider_charge)
 need(accountId===payment.reference&&charge.amount===payment.cents&&charge.currency?.toUpperCase()===payment.currency&&charge.metadata?.platter_proposal_id===payment.proposal_id&&String(charge.metadata?.platter_revision)===String(payment.revision),'Stripe deposit binding changed. Review the connection and charge.',409)
 need(cents<=charge.amount-charge.amount_refunded,'Refund exceeds the amount remaining at Stripe',409)
 await commit(db,a,[
  db.prepare("INSERT INTO p_refunds(id,payment_id,cents,reason,status,requested_by,requested_at) VALUES(?,?,?,?,'reserved',?,?)").bind(requestId,payment.id,cents,reason,a.id,Date.now()),
  db.prepare('UPDATE p_payment_records SET version=version+1,received_on=COALESCE(received_on,?) WHERE id=?').bind(stripeEventDate(charge.created),payment.id),
 ],false,{sql:'EXISTS(SELECT 1 FROM p_payment_records WHERE id=? AND version=?) AND ?<=?-(SELECT COALESCE(SUM(cents),0) FROM p_refunds WHERE payment_id=?)',values:[payment.id,payment.version,cents,payment.cents,payment.id]})
 // The reservation survives an uncertain provider response. Never issue this request again automatically.
 let status='needs_review',providerId:string|null=null,refundedOn:string|null=null
 try{
  const response=await providerFetch(env,credential,'https://api.stripe.com/v1/refunds',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded','idempotency-key':'platter-refund-'+requestId},body:new URLSearchParams({charge:payment.provider_charge,amount:String(cents)})})
  if(response.ok){
   const value:any=await response.json()
   const sameCurrency=value.currency===undefined||typeof value.currency==='string'&&value.currency.toUpperCase()===payment.currency
   if(value.charge===payment.provider_charge&&value.amount===cents&&sameCurrency&&typeof value.id==='string'&&value.id.trim().length>0&&value.id.length<=200){
    providerId=value.id
    status=value.status==='succeeded'?'succeeded':value.status==='pending'?'pending_provider':'needs_review'
    if(status==='succeeded')refundedOn=stripeEventDate(value.created)
   }
  }
 }catch{/* Keep the reservation for explicit provider reconciliation. */}
 // A second reservation cannot confirm another reversal with the same Stripe refund.
 // Check and retain the outcome in one statement, including concurrent responses.
 const saved=await db.prepare(`UPDATE p_refunds SET
  status=CASE WHEN seen THEN 'needs_review' ELSE ? END,
  provider_refund=?,completed_at=?,refunded_on=CASE WHEN seen THEN NULL ELSE ? END
  FROM (SELECT EXISTS(SELECT 1 FROM p_refunds WHERE provider_refund=? AND status='succeeded') AS seen)
  WHERE id=? AND status='reserved' RETURNING status`)
  .bind(status,providerId,Date.now(),refundedOn,providerId,requestId).first<{status:string}>()
 need(saved,'Check the existing refund before taking further action.',409)
 return {id:requestId,proposalId:payment.proposal_id,status:saved.status,message:saved.status==='succeeded'?'Stripe confirmed the refund.':'Refund held for provider reconciliation. Check Stripe before taking further action.'}
}
