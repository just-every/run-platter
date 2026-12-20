import { shareOfflineInvoice } from './offline-invoice-view'
import { prepareOfflineInvoice, issueOfflineInvoice } from './offline-invoice-issue'
import { offlineAccountingCommand } from './offline-accounting'
import { allocatePayment, completePaymentMilestone, financeRoles, paymentRequestId } from './payment-allocations'
import { paidCharge, stripeEventDate } from './payment-evidence'
import { permitted } from './permissions'
import type { Bindings } from '../auth.server'
import { providerCredential, connectedJson, providerFetch } from './connections'
import { isUnpriced, commit, dollars, need, text, type Actor } from './model'
const finance=financeRoles
export async function paymentState(env:Bindings,a:Actor){
 if(!finance.includes(a.role))return []
 const allocations=(await env.DB.prepare('SELECT payment_id,cents FROM p_payment_allocations').all<any>()).results
 const refunds=(await env.DB.prepare('SELECT * FROM p_refunds ORDER BY requested_at,id').all<any>()).results
 return (await env.DB.prepare('SELECT * FROM p_payment_records ORDER BY recorded_at,id').all<any>()).results.map(p=>({...p,allocatedCents:allocations.filter(x=>x.payment_id===p.id).reduce((n,x)=>n+x.cents,0),unallocatedCents:p.cents-allocations.filter(x=>x.payment_id===p.id).reduce((n,x)=>n+x.cents,0),refunds:refunds.filter(r=>r.payment_id===p.id),heldCents:refunds.filter(r=>r.payment_id===p.id).reduce((n,r)=>n+r.cents,0)}))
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
 if(name==='payment.milestone-complete')return completePaymentMilestone(env,a,p)
 if(name==='payment.allocate')return allocatePayment(env,a,p)
 if(name==='payment.record'){
  const id=(await permitted(db,a,p.id)).id,accepted=await db.prepare('SELECT * FROM p_acceptances WHERE proposal_id=?').bind(id).first<any>();need(accepted,'Accept the proposal before recording payment',409)
  need(!isUnpriced(JSON.parse(accepted.snapshot)),'This document has no agreed payment',409)
  const method=String(p.method);need(['check','wire','ach_credit'].includes(method),'Choose check, wire or ACH credit')
  const receivedOn=text(p.receivedOn,'the payment date',10);need(/^\d{4}-\d{2}-\d{2}$/.test(receivedOn)&&Number.isFinite(Date.parse(receivedOn+'T00:00:00Z'))&&new Date(receivedOn+'T00:00:00Z').toISOString().slice(0,10)===receivedOn,'Use a valid payment date')
  const cents=dollars(p.amount,'a payment amount'),reference=text(p.reference,'a payment reference',200),recordId=crypto.randomUUID(),requestId=paymentRequestId(p.requestId)
  need((p.revision===undefined||Number(p.revision)===accepted.revision)&&(p.currency===undefined||p.currency===accepted.currency),'The accepted agreement changed. Reload before recording.',409)
  need(p.consent===true||p.consent==='yes','Confirm that the money was received')
  const previous=await db.prepare('SELECT * FROM p_payment_records WHERE request_id=?').bind(requestId).first<any>()
  if(previous){need(previous.proposal_id===id&&previous.revision===accepted.revision&&previous.currency===accepted.currency&&previous.cents===cents&&previous.method===method&&previous.reference===reference&&previous.received_on===receivedOn,'This request id already names a different receipt',409);return{id:previous.id,proposalId:id,recorded:true}}
  await commit(db,a,[db.prepare('INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,reference,received_on,recorded_by,recorded_at,request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(recordId,id,accepted.revision,accepted.currency,cents,method,reference,receivedOn,a.id,Date.now(),requestId)],false,{sql:'EXISTS(SELECT 1 FROM p_acceptances WHERE proposal_id=? AND revision=? AND currency=? AND snapshot=?)',values:[id,accepted.revision,accepted.currency,accepted.snapshot]})
  return {id:recordId,proposalId:id,recorded:true}
 }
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
