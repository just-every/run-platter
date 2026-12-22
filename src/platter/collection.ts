import { clientLocale, clientText } from './locales'
import { recordPaymentFailure, failureHistories } from './payment-failure-notices'
import { paidCharge, stripeEventDate } from './payment-evidence'
import { depositRecoveryView } from './deposit-recovery'
import { depositChanged, depositStandsSql, openRequestSql } from './agreement-change-model'
import { currentTime } from './expiry-time'
import { queueReadyCompletionMail } from './completion-mail'
import { dispatchMail } from './mail'
import { collectionQuote } from './collection-fees'
import type { Bindings } from '../auth.server'
import { providerCredential, providerFetch, type ProviderCredential } from './connections'
import { groupRows } from './proposal-rows'
import { collectionPolicy, type CollectionPolicy } from './collection-policy'
import { need, fail, type Actor } from './model'

// A fixed Stripe intent cannot collect a reduced balance after another receipt.
type DepositBinding={proposal_id:string;revision:number;currency:string}
const otherReceiptSql='SELECT 1 FROM p_payment_records WHERE proposal_id=? AND revision=? AND currency=? AND id IS NOT ?'
const receiptValues=(accepted:DepositBinding,intentId:string|null)=>[accepted.proposal_id,accepted.revision,accepted.currency,intentId] as const
const otherReceipt=(db:D1Database,accepted:DepositBinding,intentId:string|null)=>db.prepare(otherReceiptSql).bind(...receiptValues(accepted,intentId)).first()
const recordedPayment='A payment is already recorded. Contact the firm before attempting another payment.'

type CollectionOwner = {env:Bindings;actor:Actor}
export async function collectionView(db:D1Database,id:string,accepted?:any,showFailures=false,owner?:CollectionOwner){
 const viewFor = await proposalCollections(db,[id],showFailures,owner)
 return viewFor(id,accepted,() => collectionPolicy(db,id))
}

// Keep signed policy snapshots independent of today's editable defaults.
// Only the matching revision can contribute an intent to a collection view.
export async function proposalCollections(db:D1Database,ids:string[],showFailures:boolean,owner?:CollectionOwner){
 const rows = (await db.prepare(`SELECT proposal_id,revision,id,method,status,cents,deposit_cents,fee_cents,billing_state,
  currency,authorization,authorized_at,provider_mandate FROM p_collection_intents
  WHERE proposal_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<any>()).results
 const intentsFor = groupRows(rows,'proposal_id')
 const failuresFor = showFailures ? await failureHistories(db,ids) : undefined
 const closed = new Set((await db.prepare(`SELECT a.proposal_id AS id FROM p_acceptances a WHERE a.proposal_id IN (SELECT value FROM json_each(?)) AND NOT ${depositStandsSql('a')}`)
  .bind(JSON.stringify(ids)).all<{id:string}>()).results.map(r => r.id))
 return async (id:string,accepted:any,currentPolicy:() => CollectionPolicy | Promise<CollectionPolicy>) => {
  const frozen=accepted?JSON.parse(accepted.snapshot).collectionPolicy:null
  const policy=accepted?(frozen??{enabled:false,completion:'off',methods:[]}):await currentPolicy()
  const saved=intentsFor(id).find(r=>r.revision===(accepted?.revision??0))
  const {proposal_id,revision,id:intentId,...intent}=saved??{}
  const otherPaymentRecorded=showFailures&&policy.enabled&&accepted?.deposit_cents>0&&saved?.status!=='succeeded'&&Boolean(await otherReceipt(db,accepted,intentId??null))
  const complete = !policy.enabled || policy.completion==='due' || accepted?.deposit_cents===0 ||
   intent?.status==='succeeded' && Boolean(intent.authorized_at)
  // The signed deposit is no longer owed after an agreed change, so nobody is asked for it.
  return {...policy,payment:saved?intent:null,...(policy.enabled&&intent?.status!=='succeeded'&&closed.has(id)?{closed:true}:{}),otherPaymentRecorded,failures:failuresFor?.(id)??[],
   ...(owner&&saved?{recovery:await depositRecoveryView(owner.env,owner.actor,id)}:{}),
   agreementState:!accepted?'unsigned':complete?'complete':'waiting_for_payment',complete}
 }
}

export async function readCollectionIntent(env:Bindings,credential:ProviderCredential,saved:any){
 need(saved.provider_intent,'Payment preparation is held for reconciliation. Contact the firm.',409)
 const intent=await stripe(env,credential,'payment_intents/'+encodeURIComponent(saved.provider_intent)+'?expand[]=latest_charge')
 need(intent.id===saved.provider_intent&&intent.amount===saved.cents&&intent.currency===saved.currency.toLowerCase()&&intent.metadata?.platter_proposal_id===saved.proposal_id&&intent.metadata?.platter_revision===String(saved.revision),'Stripe deposit binding changed. Contact the firm.',409)
 return intent
}

async function stripe(env:Bindings,credential:ProviderCredential,path:string,body?:URLSearchParams,idempotency?:string){
 try{
  const response=await providerFetch(env,credential,'https://api.stripe.com/v1/'+path,{method:body?'POST':'GET',redirect:'manual',headers:{...(body?{'content-type':'application/x-www-form-urlencoded'}:{}),...(idempotency?{'idempotency-key':idempotency}:{})},...(body?{body}:{}),signal:AbortSignal.timeout(20000)})
  need(response.ok,'Stripe could not prepare this payment. Contact the firm.',409)
  return await response.json() as any
 }catch{fail('Stripe could not confirm this payment. Refresh its status before trying again.',409)}
}

/**
 * After an agreed change the old deposit must not be paid any more. Undefined when no request for it is open. Money that
 * reached Stripe first is never undone here, so the answer then says why the request may still take or have taken it.
 */
export async function cancelPaymentRequest(env:Bindings,proposalId:string,revision:number):Promise<{closed:true}|{closed:false;why:string}|undefined>{
 const db=env.DB,saved=await db.prepare(`SELECT i.* FROM p_collection_intents i JOIN p_acceptances a ON a.proposal_id=i.proposal_id AND a.revision=i.revision
  WHERE i.proposal_id=? AND i.revision=? AND ${openRequestSql('i')} AND NOT ${depositStandsSql('a')}`).bind(proposalId,revision).first<any>()
 if(!saved)return
 try{
  const credential=await providerCredential(env,'workspace:stripe')
  need(credential.secret.accountId===saved.account_id,'The Stripe account changed',409)
  const intent=await readCollectionIntent(env,credential,saved)
  if(['succeeded','processing'].includes(intent.status))return {closed:false,why:`The client already ${intent.status==='succeeded'?'paid':'sent'} the old deposit through Stripe, so it cannot be cancelled. It counts here once the payment status is refreshed. A person then decides about any money beyond the new total.`}
  if(intent.status!=='canceled')need((await stripe(env,credential,'payment_intents/'+encodeURIComponent(saved.provider_intent)+'/cancel',new URLSearchParams())).status==='canceled','Stripe did not cancel this payment',409)
  await db.prepare("UPDATE p_collection_intents SET status='canceled',updated_at=? WHERE id=? AND status!='succeeded'").bind(Date.now(),saved.id).run()
  return {closed:true}
 }catch{return {closed:false,why:'Stripe did not confirm that the open request for the old deposit is cancelled. Platter no longer offers it, but a payment page the client already has open may still take the money. Repeat this change with the same id to try again, or cancel the payment in Stripe.'}}
}

async function boundClient(env:Bindings,c:any,refresh=false){
 need(c.verified,'Verify your email before paying',401)
 const row=await env.DB.prepare(`SELECT a.*,${depositStandsSql('a')} AS deposit_stands FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id JOIN p_shares s ON s.proposal_id=p.id WHERE s.token=? AND s.session_hash=? AND s.session_expires>? AND s.revision=p.revision AND a.revision=p.revision AND p.status='accepted' AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)`).bind(c.token,c.share.session_hash,await currentTime(env.DB)).first<any>()
 need(row,'Sign this current proposal before paying',409)
 const policy=JSON.parse(row.snapshot).collectionPolicy
 need(policy?.enabled&&row.deposit_cents>0,'This agreement has no online deposit to collect',409)
 // A refresh still records money that reached Stripe before the change.
 need(refresh||row.deposit_stands,depositChanged,409)
 return {accepted:row,policy}
}

export async function clientCollection(env:Bindings,c:any,input:Record<string,unknown>,refresh=false){
 const {accepted,policy}=await boundClient(env,c,refresh),db=env.DB
 let saved=await db.prepare('SELECT * FROM p_collection_intents WHERE proposal_id=? AND revision=?').bind(accepted.proposal_id,accepted.revision).first<any>()
 if(!refresh&&saved?.status!=='succeeded')need(!await otherReceipt(db,accepted,saved?.id??null),recordedPayment,409)
 const credential=await providerCredential(env,'workspace:stripe'),{secret,connection}=credential
 const method=String(input.method??saved?.method??'card')
 need(policy.methods.includes(method),'This payment method is not offered',400)
 if(saved)need(saved.account_id===secret.accountId&&saved.deposit_cents===accepted.deposit_cents&&saved.currency===accepted.currency&&saved.method===method,'The deposit or Stripe account changed. Contact the firm.',409)
 if(saved&&input.billingState!==undefined)need(String(input.billingState).trim().toUpperCase()===saved.billing_state,'Billing state is frozen for this deposit. Contact the firm to change it.',409)
 if(!saved){
  need(!refresh,'Start the deposit payment first',409)
  need(input.consent===true||input.consent==='yes','Confirm preparing this one-time deposit payment')
  need(secret.publishableKey,'The firm must reconnect Stripe with its publishable key',409)
  need(accepted.currency==='USD','Online deposit collection currently requires USD',409)
  const quote=await collectionQuote(db,accepted.deposit_cents,method,input.billingState)
  const id=crypto.randomUUID(),at=await currentTime(db),language=clientLocale(c.row),authorization=clientText('I authorize a one-time ',language)+clientText(method==='ach'?'ACH bank debit':'payment',language)+clientText(' of ',language)+(quote.cents/100).toFixed(2)+' '+accepted.currency+clientText(' for the deposit on “',language)+JSON.parse(accepted.snapshot).title+clientText('”, revision ',language)+accepted.revision+clientText('. No future charges are authorized.',language)+clientText(method==='ach'?' Stripe verifies the bank account and records the ACH debit mandate.':' Stripe collects payment details securely.',language)
  try{await db.batch([
   db.prepare('INSERT INTO p_guard(ok) VALUES(EXISTS(SELECT 1 FROM p_shares WHERE token=? AND session_hash=? AND session_expires>?))').bind(c.token,c.share.session_hash,at),
   db.prepare(`INSERT INTO p_guard(ok) VALUES(NOT EXISTS(${otherReceiptSql}))`).bind(...receiptValues(accepted,null)),
   db.prepare("INSERT INTO p_collection_intents(id,proposal_id,revision,account_id,cents,deposit_cents,fee_cents,billing_state,currency,method,status,authorization,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,'reserved',?,?,?)").bind(id,accepted.proposal_id,accepted.revision,secret.accountId,quote.cents,quote.depositCents,quote.feeCents,quote.billingState,accepted.currency,method,authorization,at,at),db.prepare('DELETE FROM p_guard')
  ])}catch{fail('Payment preparation is already in progress. Refresh its status.',409)}
  const body=new URLSearchParams({amount:String(quote.cents),currency:accepted.currency.toLowerCase(),'automatic_payment_methods[enabled]':'true','automatic_payment_methods[allow_redirects]':'never','metadata[platter_proposal_id]':accepted.proposal_id,'metadata[platter_revision]':String(accepted.revision)})
  body.append('excluded_payment_method_types[]',method==='ach'?'card':'us_bank_account')
  // A reservation is retained after a timeout; no second intent is created automatically.
  const intent=await stripe(env,credential,'payment_intents',body,'platter-deposit-'+id)
  const expected=method==='ach'?'us_bank_account':'card'
  if(!Array.isArray(intent.payment_method_types)||!intent.payment_method_types.includes(expected)||intent.payment_method_types.some((m:string)=>m!==expected&&m!=='link')){
   await stripe(env,credential,'payment_intents/'+encodeURIComponent(intent.id)+'/cancel',new URLSearchParams())
   await db.prepare("UPDATE p_collection_intents SET status='unavailable',provider_intent=?,updated_at=? WHERE id=?").bind(intent.id,Date.now(),id).run()
   fail('Stripe does not offer this payment method for the connected account',409)
  }
  need(intent.amount===quote.cents&&intent.currency===accepted.currency.toLowerCase()&&typeof intent.id==='string','Stripe returned a different deposit',409)
  await db.prepare('UPDATE p_collection_intents SET provider_intent=?,status=?,updated_at=? WHERE id=?').bind(intent.id,intent.status,Date.now(),id).run()
  saved=await db.prepare('SELECT * FROM p_collection_intents WHERE id=?').bind(id).first<any>()
 }
 const intent=await readCollectionIntent(env,credential,saved)
 await boundClient(env,c,refresh||intent.status==='succeeded')
 need(await db.prepare("SELECT 1 FROM p_connections WHERE id='workspace:stripe' AND version=? AND account_id=? AND status='connected' AND broken_at IS NULL").bind(connection.version,saved.account_id).first(),'The Stripe connection changed. Refresh with the firm.',409)
 const mandate=intent.latest_charge?.payment_method_details?.us_bank_account?.mandate
 if(intent.status==='succeeded'){
  const charge=intent.latest_charge
  need(paidCharge(charge)&&charge.amount===saved.cents&&charge.currency===saved.currency.toLowerCase()&&(charge.payment_intent===undefined||charge.payment_intent===intent.id),'Stripe has not confirmed the deposit charge',409)
  const owner=await db.prepare("SELECT id FROM oa_operators WHERE role='owner' AND status='active' LIMIT 1").first<{id:string}>();need(owner,'Payment reconciliation requires an active owner',409)
  const receipt=await db.prepare(`INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,provider_charge,reference,received_on,recorded_by,recorded_at)
   VALUES(?,?,?,?,?,'stripe',?,?,?,?,?)
   ON CONFLICT(provider_charge) DO UPDATE SET received_on=COALESCE(p_payment_records.received_on,excluded.received_on)
   WHERE p_payment_records.method='stripe' AND p_payment_records.reference=excluded.reference
    AND p_payment_records.proposal_id=excluded.proposal_id AND p_payment_records.revision=excluded.revision
    AND p_payment_records.currency=excluded.currency AND p_payment_records.cents=excluded.cents
   RETURNING id`)
   .bind(saved.id,accepted.proposal_id,accepted.revision,saved.currency,saved.cents,charge.id,saved.account_id,stripeEventDate(charge.created),owner.id,Date.now()).first()
  need(receipt,'Charge already belongs to a different agreement or account',409)
 }
 await db.prepare('UPDATE p_collection_intents SET status=?,provider_mandate=COALESCE(?,provider_mandate),updated_at=? WHERE id=? AND (status!=\'succeeded\' OR ?=\'succeeded\')').bind(intent.status,typeof mandate==='string'?mandate:null,Date.now(),saved.id,intent.status).run()
 const status=(await db.prepare('SELECT status FROM p_collection_intents WHERE id=?').bind(saved.id).first<{status:string}>())!.status
 if(status!=='succeeded'){
  await recordPaymentFailure(env,saved,intent,connection.version)
  await dispatchMail(env,accepted.proposal_id)
 }
 if(status==='succeeded'){await queueReadyCompletionMail(env,accepted.proposal_id);await dispatchMail(env,accepted.proposal_id)}
 if(!refresh&&status!=='succeeded')need(!await otherReceipt(db,accepted,saved.id),recordedPayment,409)
 return {quote:{depositCents:saved.deposit_cents,feeCents:saved.fee_cents,cents:saved.cents},status,complete:policy.completion==='due'||status==='succeeded'&&Boolean(saved.authorized_at),...(refresh||status==='succeeded'?{}:{clientSecret:intent.client_secret,publishableKey:secret.publishableKey,methods:policy.methods,method:saved.method}),authorization:saved.authorization}
}


export async function authorizeCollection(env:Bindings,c:any,input:Record<string,unknown>){
 const {accepted}=await boundClient(env,c),db=env.DB
 const saved=await db.prepare('SELECT * FROM p_collection_intents WHERE proposal_id=? AND revision=?').bind(accepted.proposal_id,accepted.revision).first<any>()
 const {secret}=await providerCredential(env,'workspace:stripe')
 need(saved?.account_id===secret.accountId,'The Stripe account changed. Prepare the payment again with the firm.',409)
 need(saved?.provider_intent&&saved.deposit_cents===accepted.deposit_cents&&saved.currency===accepted.currency,'Prepare this deposit before authorizing it',409)
 need(input.consent===true&&Number(input.cents)===saved.cents,'Review and authorize the exact payment total',400)
 const at=await currentTime(db)
 const [,updated]=await db.batch([
  db.prepare('INSERT INTO p_guard(ok) VALUES(EXISTS(SELECT 1 FROM p_shares WHERE token=? AND session_hash=? AND session_expires>?))').bind(c.token,c.share.session_hash,at),
  db.prepare(`UPDATE p_collection_intents SET authorized_at=COALESCE(authorized_at,?) WHERE id=? AND EXISTS(SELECT 1 FROM p_acceptances a WHERE a.proposal_id=p_collection_intents.proposal_id AND a.revision=p_collection_intents.revision AND ${depositStandsSql('a')}) AND NOT EXISTS(${otherReceiptSql})`).bind(at,saved.id,...receiptValues(accepted,saved.id)),
  db.prepare('DELETE FROM p_guard'),
 ])
 need(updated.meta.changes,recordedPayment,409)
 await queueReadyCompletionMail(env,accepted.proposal_id);await dispatchMail(env,accepted.proposal_id)
 return {authorized:true}
}
