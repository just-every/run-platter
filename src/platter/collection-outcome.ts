import type { Bindings } from '../auth.server'
import { queueReadyCompletionMail } from './completion-mail'
import type { ProviderCredential } from './connections'
import { dispatchMail } from './mail'
import { need } from './model'
import { heldCharge, paidCharge, stripeEventDate } from './payment-evidence'
import { recordPaymentFailure } from './payment-failure-notices'

/**
 * Record what Stripe itself answered about a deposit, whoever asked: the buyer's page, Stripe's notice or the scheduled
 * look. The charge is the key, so any number of them, in any order or at once, leave one receipt.
 */
export async function recordCollectionOutcome(env:Bindings,credential:ProviderCredential,saved:any,intent:any):Promise<string>{
 const db=env.DB,{connection}=credential
 need(await db.prepare("SELECT 1 FROM p_connections WHERE id='workspace:stripe' AND version=? AND account_id=? AND status='connected' AND broken_at IS NULL").bind(connection.version,saved.account_id).first(),'The Stripe connection changed. Refresh with the firm.',409)
 const mandate=intent.latest_charge?.payment_method_details?.us_bank_account?.mandate
 if(intent.status==='succeeded'){
  const charge=intent.latest_charge
  need(paidCharge(charge)&&charge.amount===saved.cents&&charge.currency===saved.currency.toLowerCase()&&(charge.payment_intent===undefined||charge.payment_intent===intent.id),'Stripe has not confirmed the deposit charge',409)
  // A return made after the receipt has its own record. Before it, there is no deposit to record.
  need(heldCharge(charge)||await db.prepare('SELECT 1 FROM p_payment_records WHERE provider_charge=?').bind(charge.id).first(),'Stripe has returned this payment, or the bank is contesting it. Contact the firm.',409)
  const owner=await db.prepare("SELECT id FROM oa_operators WHERE role='owner' AND status='active' LIMIT 1").first<{id:string}>();need(owner,'Payment reconciliation requires an active owner',409)
  const receipt=await db.prepare(`INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,provider_charge,reference,received_on,recorded_by,recorded_at)
   VALUES(?,?,?,?,?,'stripe',?,?,?,?,?)
   ON CONFLICT(provider_charge) DO UPDATE SET received_on=COALESCE(p_payment_records.received_on,excluded.received_on)
   WHERE p_payment_records.method='stripe' AND p_payment_records.reference=excluded.reference
    AND p_payment_records.proposal_id=excluded.proposal_id AND p_payment_records.revision=excluded.revision
    AND p_payment_records.currency=excluded.currency AND p_payment_records.cents=excluded.cents
   RETURNING id`)
   .bind(saved.id,saved.proposal_id,saved.revision,saved.currency,saved.cents,charge.id,saved.account_id,stripeEventDate(charge.created),owner.id,Date.now()).first()
  need(receipt,'Charge already belongs to a different agreement or account',409)
 }
 await db.prepare('UPDATE p_collection_intents SET status=?,provider_mandate=COALESCE(?,provider_mandate),updated_at=? WHERE id=? AND (status!=\'succeeded\' OR ?=\'succeeded\')').bind(intent.status,typeof mandate==='string'?mandate:null,Date.now(),saved.id,intent.status).run()
 const {status}=(await db.prepare('SELECT status FROM p_collection_intents WHERE id=?').bind(saved.id).first<{status:string}>())!
 if(status==='succeeded')await queueReadyCompletionMail(env,saved.proposal_id)
 else await recordPaymentFailure(env,saved,intent,connection.version)
 await dispatchMail(env,saved.proposal_id)
 return status
}
