import { isOffline, methodLabel, noBooksMethod } from '../payment-methods'
import { agreementChangePanel } from './agreement-changes'
import { billingTool } from '../billing/bill'
import { escape, area, date, field, form, hidden, money, panel, proposalPath } from './shared'

const recoveryStatus:Record<string,string>={
 local:'Captured locally',pending:'Approved and awaiting delivery',sending:'Delivery in progress',
 accepted:'Accepted by the mail provider',uncertain:'Held for review',rejected:'Refused by the mail service, not sent',recorded:'Approval recorded',
}

function recoveryPanel(s:any,p:any,back:string){
 const recovery=p.collection?.recovery
 if(s.actor.role!=='owner'||!recovery)return ''
 const {draft}=recovery
 const invoice=recovery.invoiceId?'<a href="/api/platter/invoices/'+encodeURIComponent(recovery.invoiceId)+'.csv">'+escape(recovery.invoiceNumber)+'</a>':'No retained deposit invoice'
 return panel('Failed deposit recovery',
  '<dl><dt>Recorded decline</dt><dd>'+escape(recovery.reason)+' · '+date(recovery.attemptedAt)+'</dd>'+
  '<dt>Outstanding deposit</dt><dd>'+money(recovery.outstanding,recovery.currency)+'</dd>'+
  '<dt>Existing invoice</dt><dd>'+invoice+'</dd></dl>'+
  (recovery.status?'<p role="status">'+escape(recoveryStatus[recovery.status]??'Held for review')+'</p>':'')+
  (draft?'<details><summary>Review recovery email</summary>'+
   '<p>To '+escape(draft.recipient)+'</p><p>Subject · '+escape(draft.subject)+'</p><p class="preserve">'+escape(draft.body)+'</p>'+
   form('payment.recovery-send',back,hidden('id',p.id)+hidden('review',draft.review)+
    '<label class="choice"><input type="checkbox" name="consent" value="yes" required><span>I approve sending this recovery email to the verified client.</span></label><button>Approve and send recovery email</button>')+'</details>':
   !recovery.status&&recovery.outstanding>0?'<p>'+(recovery.invoiceId?'A recovery email is unavailable for the current payment status.':'Export the deposit invoice to review a recovery email.')+'</p>':''))
}

// Money recorded without a chosen amount counts toward the earliest ones, exactly as the agent's billing read counts it.
function agreedMoneyList(agreed:any,mismatch:unknown){
 if(!agreed)return ''
 const when=(row:any)=>row.status==='late'?', was due '+row.dueOn:row.status==='due'||row.status==='upcoming'?', due '+row.dueOn:row.status==='waiting_for_event'?', due after its event':row.status==='no_agreed_date'?', no agreed date':row.status==='returned'?', went back to the client':row.status==='processing'?mismatch?', Stripe reports another sum, see Deposit status':', the bank is still processing it':''
 return '<div data-agreed-money><h3>Agreed and received</h3><ul>'+agreed.rows.filter((row:any)=>row.amountCents>0).map((row:any)=>'<li>'+escape(row.label)+' '+money(row.amountCents,agreed.currency)+': '+
  (row.status==='credited'?'credited':row.remainingCents?'<strong>'+money(row.remainingCents,agreed.currency)+' still open</strong>'+escape(when(row)):'covered')+'</li>').join('')+'</ul><p>'+
  money(agreed.receivedCents,agreed.currency)+' recorded here in all'+(agreed.overpaidCents?', '+money(agreed.overpaidCents,agreed.currency)+' more than is owed':'')+'. Money not applied to one amount counts toward the earliest one.'+(agreed.review?' Something here needs review before you rely on these figures.':'')+'</p></div>'
}

export function paymentsPanel(s:any,p:any){
 if(!['owner','admin','billing'].includes(s.actor.role)||!p.acceptance)return ''
 const back=proposalPath(p.id),confirm='<label><input type="checkbox" name="consent" value="yes" required>I confirm this financial action.</label>',second='<label>If one like it is already listed<select name="separate"><option value="">Ask me first</option><option value="yes">Record it, this is a second payment</option></select></label>'
 const {payment}=p.collection??{},processing=payment?.status==='processing'&&!p.depositMismatch?'<p><strong>The client paid '+money(payment.cents,payment.currency)+' online and the bank is still processing it.</strong> It is recorded here by itself when it clears. Do not record it by hand or ask the client for it again.</p>':''
 return recoveryPanel(s,p,back)+agreementChangePanel(p)+panel('Payments and refunds',agreedMoneyList(s.agreedMoney,p.depositMismatch)+processing+'<p>Record money already received outside Platter in any way, including a card terminal, another processor or cash, or verify an existing Stripe deposit before an explicit refund. Linking requires Stripe metadata platter_proposal_id and platter_revision matching the accepted deposit. Refunds with an uncertain result remain held for provider reconciliation; do not create a new request for the same refund. Online deposits appear here after Stripe confirms payment.</p>'+form('payment.record',back,hidden('id',p.id)+hidden('revision',p.acceptance.revision)+hidden('currency',p.acceptance.currency)+hidden('requestId',crypto.randomUUID())+'<label>Payment method<select name="method"><option value="check">Check</option><option value="wire">Wire</option><option value="ach_credit">ACH credit</option><option value="other">Other, named below</option></select></label>'+field('If other, how it was paid','methodName','','maxlength="60" placeholder="Card terminal, Cash, SEPA transfer"')+field('Amount received','amount','','required inputmode="decimal"')+field('Payment reference','reference','','required maxlength="200"')+field('Payment received on','receivedOn',new Date().toISOString().slice(0,10),'type="date" required')+second+confirm+'<button>Record received payment</button>')+form('payment.bind',back,hidden('id',p.id)+field('Stripe deposit charge id','chargeId','','required maxlength="200"')+second+'<label>If the client’s bank contests it<select name="contested"><option value="">Do not link it</option><option value="yes">Link it to answer the bank</option></select></label>'+confirm+'<button>Verify and link Stripe deposit</button>')+s.paymentRecords.filter((r:any)=>r.proposal_id===p.id).map((r:any)=>receiptCard(r,back,confirm)).join('')+allocationControls(s,p,back,confirm))
}

function receiptCard(r:any,back:string,confirm:string){
 const stripe=r.method==='stripe',net=r.cents-r.heldCents
 const binding=hidden('id',r.proposal_id)+hidden('paymentId',r.id)+hidden('requestId',crypto.randomUUID())
 const history=r.refunds.map((f:any)=>'<li>'+money(f.cents,r.currency)+' · '+
  (stripe?escape(f.status):'Returned on '+escape(f.refunded_on)+' · '+escape(f.reason))+'</li>').join('')
 const card='<article><h3>'+escape(methodLabel(r))+' · '+money(r.cents,r.currency)+'</h3><p>Reference: '+escape(r.reference)+'</p><p>Received: '+escape(r.received_on??'Provider confirmed')+
  (stripe?'':' · Net received: '+money(net,r.currency)+' · Unallocated: '+money(r.unallocatedCents,r.currency))+'</p><ul>'+history+'</ul>'
 if(stripe)return card+form('payment.refund',back,binding+field('Refund amount','amount','','required inputmode="decimal"')+field('Refund reason','reason','','required maxlength="1000"')+confirm+'<button>Refund Stripe deposit</button>')+'</article>'
 const review=r.allocatedCents>net?'<p>Allocations exceed the remaining receipt. Review the original allocations and reconcile your books.</p>':''
 const reversal=net>0?'<details><summary>Record a confirmed reversal</summary>'+
  form('payment.reverse',back,binding+hidden('revision',r.revision)+hidden('currency',r.currency)+
   '<p>Recording a partial or full return here does not move money or contact a bank.</p>'+
   field('Amount returned ('+r.currency+')','amount','','required inputmode="decimal"')+
   field('Returned on','reversedOn','','type="date" required min="'+escape(r.received_on)+'"')+
   field('Reason or reference (omit bank and account details)','reason','','required maxlength="1000"')+
   '<label><input type="checkbox" name="consent" value="yes" required>I confirm this money was already returned.</label>'+
   '<button>Record offline reversal</button>')+'</details>':''
 return card+review+reversal+'</article>'
}

function allocationControls(s:any,p:any,back:string,confirm:string){
 const schedule=s.paymentSchedules.find((x:any)=>x.proposalId===p.id)
 if(!schedule){
  const taxed=s.taxedSchedules.find((x:any)=>x.proposalId===p.id),events=taxed?.rows.filter((row:any)=>row.completion||!row.ready)??[]
  return events.length?'<h3>Stages that wait for an event</h3><p>Record when each is done. It then falls due, and its bill can be made in your billing tool.</p>'+events.map((row:any)=>'<article data-payment-milestone="'+row.index+'"><h4>'+escape(row.label)+'</h4><p>'+escape(row.event)+' · '+money(row.amountCents,taxed.currency)+(taxed.withTax?' with tax':'')+'</p>'+completionControl(s,p,taxed,row,back,confirm)+'</article>').join(''):''
 }
 const receipts=s.paymentRecords.filter((x:any)=>x.proposal_id===p.id&&x.revision===schedule.revision&&x.currency===schedule.currency&&isOffline(x.method)&&x.unallocatedCents>0)
 const obligations=schedule.deposit?[schedule.deposit,...schedule.rows]:schedule.rows
 return '<h3>Accepted payment schedule</h3><p>This schedule shows offline allocations only. Check linked Stripe deposits separately. Applying a receipt to a milestone leaves the deposit unchanged. Returns keep the original allocations for review.</p>'+obligations.map((row:any)=>{
  const history=s.paymentAllocations.filter((x:any)=>x.obligationRef===row.obligationRef)
  const controls=row.kind==='deposit'?'':completionControl(s,p,schedule,row,back,confirm)+invoiceCreationControls(s,p,schedule,row,back,confirm)+accountingControls(s,p,schedule,row,history,back,confirm)
  const attribute=row.kind==='deposit'?'data-payment-deposit':'data-payment-milestone'
  const remaining=row.netRemainingCents===null?'unknown after return':money(row.netRemainingCents,schedule.currency)
  return '<article '+attribute+'="'+row.index+'"><h4>'+escape(row.label)+' · '+escape(row.status)+'</h4><p>'+escape(row.date??row.event)+' · Scheduled '+money(row.amountCents,schedule.currency)+' · Allocated '+money(row.allocatedCents,schedule.currency)+' · Remaining '+remaining+'</p>'+
   '<ul>'+history.map((x:any)=>{const r=s.paymentRecords.find((r:any)=>r.id===x.payment_id);return '<li>'+money(x.cents,x.currency)+' · '+escape(r&&methodLabel(r))+' · '+escape(r?.reference)+' · '+escape(r?.received_on)+'</li>'}).join('')+'</ul>'+controls+
   (row.ready&&row.remainingCents>0&&receipts.length?form('payment.allocate',back,hidden('id',p.id)+hidden('revision',schedule.revision)+hidden('currency',schedule.currency)+hidden('agreementHash',schedule.agreementHash)+hidden('rowIndex',row.index)+hidden('rowHash',row.rowHash)+hidden('remainingCents',row.remainingCents)+hidden('requestId',crypto.randomUUID())+receipts.map((r:any)=>hidden('receiptVersion:'+r.id,r.version)).join('')+'<label>Received payment<select name="paymentId">'+receipts.map((r:any)=>'<option value="'+escape(r.id)+'">'+escape(methodLabel(r))+' · '+escape(r.reference)+' · '+money(r.unallocatedCents,r.currency)+' available</option>').join('')+'</select></label>'+field('Amount to allocate','amount','','required inputmode="decimal"')+confirm+'<button>Allocate received payment</button>'):'')+'</article>'
 }).join('')
}

function accountingControls(s:any,p:any,schedule:any,row:any,history:any[],back:string,confirm:string){
 const invoice=s.offlineInvoices.find((x:any)=>x.proposal_id===p.id&&x.revision===schedule.revision&&x.row_index===row.index)
 const connection=s.connections.find((x:any)=>x.provider==='quickbooks'&&x.status==='connected')
 if(!invoice)return ['owner','admin'].includes(s.actor.role)&&connection&&row.ready&&row.allocatedCents===0?form('payment.invoice-link',back,hidden('id',p.id)+hidden('rowIndex',row.index)+hidden('agreementHash',schedule.agreementHash)+hidden('rowHash',row.rowHash)+hidden('connectionVersion',connection.version)+'<p>Link an existing unpaid QuickBooks invoice after reviewing its customer, number, amount, currency and remittance instructions. This does not issue an invoice or move funds.</p>'+field('Existing QuickBooks invoice id','invoiceId','','required maxlength="100"')+field('Reviewed QuickBooks customer id','customerId','','required maxlength="100"')+field('Reviewed invoice number','documentNumber','','required maxlength="100"')+confirm+'<button>Link reviewed accounting invoice</button>'):''
 if(invoice.realm_id===billingTool)return '<div data-accounting-invoice><h4>Invoice '+escape(invoice.document_number)+' in your billing tool · '+escape(invoice.balanceStatus)+'</h4><p>Still open there '+money(invoice.balance_cents,invoice.currency)+' of '+money(invoice.total_cents,invoice.currency)+' · Due '+escape(invoice.due_on)+'</p><p>Last brought here '+date(invoice.observed_at)+'. Collect this amount there, not from Platter.</p></div>'
 return '<div data-accounting-invoice><h4>QuickBooks invoice '+escape(invoice.document_number)+' · '+escape(invoice.balanceStatus)+'</h4><p>Provider balance '+money(invoice.balance_cents,invoice.currency)+' · Due '+escape(invoice.due_on)+'</p><p>Provider balance last checked '+date(invoice.observed_at)+'</p><p>Remittance instructions: '+escape(invoice.remittance)+'</p>'+(invoice.authorized?form('payment.invoice-refresh',back,hidden('id',p.id)+hidden('invoiceId',invoice.id)+confirm+'<button>Refresh accounting balance</button>'):'')+(['owner','admin'].includes(s.actor.role)?form('payment.invoice-share',back,hidden('id',p.id)+hidden('invoiceId',invoice.id)+hidden('enabled',invoice.clientVisible?'no':'yes')+'<label><input type="checkbox" name="consent" value="yes" required>I authorize this invoice visibility change for the verified agreement client.</label><button>'+(invoice.clientVisible?'Hide invoice from client':'Show invoice to verified client')+'</button>'):'')+(!invoice.authorized?'<p>Accounting writes are inactive. The retained invoice is history only.</p>':'')+(invoice.needsReview?'<p>An accounting write needs review. Reconcile it in QuickBooks before taking further action.</p>':'')+history.map((x:any)=>{
  const record=s.offlineAccounting.find((v:any)=>v.allocation_id===x.id)
  if(record)return '<p>'+money(x.cents,x.currency)+' · QuickBooks '+escape(record.status)+'</p>'
  const receipt=s.paymentRecords.find((r:any)=>r.id===x.payment_id)
  if(receipt?.method==='other')return '<p>'+money(x.cents,x.currency)+' · '+escape(noBooksMethod(methodLabel(receipt)))+'</p>'
  return invoice.authorized&&!invoice.needsReview?form('payment.accounting-sync',back,hidden('id',p.id)+hidden('allocationId',x.id)+hidden('requestId',crypto.randomUUID())+'<p>Record the allocated '+money(x.cents,x.currency)+' in the linked accounting invoice once. No bank transfer or charge is made.</p>'+field('QuickBooks payment method id','methodId','','required maxlength="100"')+confirm+'<button>Sync allocated receipt</button>'):''
 }).join('')+'</div>'
}

function completionControl(s:any,p:any,schedule:any,row:any,back:string,confirm:string){
 if(row.completion)return '<p>Completed '+escape(row.completion.completed_on)+' · '+escape(row.completion.note)+'</p>'
 if(row.ready||s.actor.role!=='owner')return ''
 return form('payment.milestone-complete',back,hidden('id',p.id)+hidden('rowIndex',row.index)+hidden('agreementHash',schedule.agreementHash)+hidden('rowHash',row.rowHash)+hidden('requestId',crypto.randomUUID())+field('Milestone completed on','completedOn','','type="date" required')+field('Completion record','note','','required maxlength="1000"')+confirm+'<button>Record milestone completion</button>')
}

function invoiceCreationControls(s:any,p:any,schedule:any,row:any,back:string,confirm:string){
 if(!['owner','admin'].includes(s.actor.role)||s.offlineInvoices.some((x:any)=>x.proposal_id===p.id&&x.revision===schedule.revision&&x.row_index===row.index))return ''
 const requests=s.offlineInvoiceRequests.filter((x:any)=>x.proposal_id===p.id&&x.revision===schedule.revision&&x.row_index===row.index)
 if(requests.some((x:any)=>x.status==='reserved'||x.status==='needs_review'))return '<p>Invoice issuance needs accounting review. Do not issue another invoice for this installment.</p>'
 const prepared=requests.find((x:any)=>x.status==='prepared'&&x.prepared_by===s.actor.id)
 if(prepared){const review=JSON.parse(prepared.review_json),invoice=review.payload;return '<article data-invoice-review><h4>Review accounting invoice</h4><p>Customer: '+escape(review.customerName)+' · Item: '+escape(review.itemName)+'</p><p>'+money(Math.round(invoice.Line[0].Amount*100),invoice.CurrencyRef.value)+' · Issued '+escape(invoice.TxnDate)+' · Due '+escape(invoice.DueDate)+'</p><p>Remittance instructions: '+escape(invoice.CustomerMemo.value)+'</p>'+form('payment.invoice-issue',back,hidden('id',p.id)+hidden('requestId',prepared.id)+hidden('reviewHash',prepared.review_hash)+confirm+'<button>Issue reviewed invoice</button>')+form('payment.invoice-prepare',back,hidden('id',p.id)+hidden('rowIndex',row.index)+hidden('agreementHash',schedule.agreementHash)+hidden('rowHash',row.rowHash)+hidden('connectionVersion',s.connections.find((x:any)=>x.provider==='quickbooks')?.version)+field('QuickBooks customer id','customerId',invoice.CustomerRef.value,'required maxlength="100"')+field('QuickBooks service item id','itemId',invoice.Line[0].SalesItemLineDetail.ItemRef.value,'required maxlength="100"')+area('Invoice remittance instructions','remittance',invoice.CustomerMemo.value,'required maxlength="4000"')+confirm+'<button>Prepare fresh invoice review</button>')+'</article>'}
 const connection=s.connections.find((x:any)=>x.provider==='quickbooks'&&x.status==='connected')
 if(!connection||row.allocatedCents!==0)return ''
 return form('payment.invoice-prepare',back,hidden('id',p.id)+hidden('rowIndex',row.index)+hidden('agreementHash',schedule.agreementHash)+hidden('rowHash',row.rowHash)+hidden('connectionVersion',connection.version)+'<p>Prepare an invoice for this installment. Review the returned customer, item, amount, dates and remittance instructions before issuing it. No invoice is created by preparing.</p>'+field('QuickBooks customer id','customerId','','required maxlength="100"')+field('QuickBooks service item id','itemId','','required maxlength="100"')+area('Invoice remittance instructions','remittance','','required maxlength="4000"')+confirm+'<button>Prepare accounting invoice</button>')
}
