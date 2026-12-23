import { sumText } from '../deposit-mismatch'
import { ui, clientScriptCopy } from '../locales'
import { date, escape, form, hidden, money, panel } from './shared'
const labels:Record<string,string>={card:'Card',ach:'ACH bank debit',apple_pay:'Apple Pay',google_pay:'Google Pay'}
export function collectionPanel(view:any,token:string){
 const c=view.collection
 if(!c?.enabled||!view.verified||view.preview)return ''
 const paid=c.payment?.status==='succeeded',amount=view.acceptance?.depositCents??view.selection?.deposit
 if(!view.acceptance)return amount===0?'':panel(ui('Deposit payment'),ui`<p>${ui(c.completion==='required'?'Your signature is retained immediately. Acceptance completes when Stripe confirms the deposit.':'Signing completes acceptance. The deposit remains due until Stripe confirms payment.')}</p><p>Available methods: ${c.methods.map((m:string)=>escape(ui(labels[m]))).join(', ')}.</p>`)
 if(view.acceptance.depositCents===0)return ''
 if(c.depositRecorded&&!c.closed)return '<div id="deposit-payment">'+panel(ui('Deposit paid'),'<p>'+ui('The firm recorded your payment. You do not need to pay the deposit here.')+'</p>')+'</div>'
 if(c.otherPaymentRecorded)return '<div id="deposit-payment">'+panel(ui('Deposit payment under review'),ui('<p>A payment is already recorded. Contact the firm before attempting another payment.</p>'))+'</div>'
 if(c.closed)return '<div id="deposit-payment">'+panel(ui('Deposit no longer due as signed'),'<p>'+ui('The price changed after signing. Nothing can be paid here. See the change to this agreement, and ask the firm how to pay anything still open.')+'</p>'+
  // A payment already on its way still has to be recorded.
  (c.payment?ui`<form method="post" action="/p/${encodeURIComponent(token)}/action?name=payment.refresh"><button class="secondary">Refresh payment status</button></form>`:''))+'</div>'
 const fee=c.payment?.fee_cents??0
 const status=paid?'Deposit paid':c.payment?.status==='processing'?'Deposit processing':c.payment?.status==='requires_action'?'Payment authentication required':c.payment?.status==='requires_payment_method'?'Deposit due — retry your payment':'Deposit due'
 const method=c.payment?.method,choices=method?[method]:c.methods,held=['processing','canceled','unavailable'].includes(c.payment?.status)
 let body=ui`<p>${money(c.payment?.cents??amount,view.currency)}${ui(paid?' received.':c.payment?.status==='processing'?' on its way.':' due.')}</p>`
 if(fee)body+=ui`<dl><dt>${ui('Deposit')}</dt><dd>${money(c.payment.deposit_cents,view.currency)}</dd><dt>Card fee</dt><dd>${money(fee,view.currency)}</dd></dl>`
 if(c.payment)body+='<p class="preserve">'+escape(c.payment.authorization)+'</p>'
 if(!paid){
  if(held)body+='<p>'+escape(ui(c.payment?.status==='processing'?'Your payment is still being processed, which can take several days for a bank debit. You do not need to do anything. This page shows the deposit as paid once it clears.':'Contact the firm before attempting another payment.'))+'</p>'+ui`<form method="post" action="/p/${encodeURIComponent(token)}/action?name=payment.refresh"><button class="secondary">Refresh payment status</button></form>`
  else body+=ui`<form data-collection data-client-copy="${escape(JSON.stringify(clientScriptCopy(view.clientLocale??'en')))}" action="/p/${encodeURIComponent(token)}/payment.json" method="post"><label>Payment method<select name="method">${choices.map((m:string)=>'<option value="'+escape(m)+'">'+escape(ui(labels[m]))+'</option>').join('')}</select></label><label>Billing state<input name="billingState" value="${escape(c.payment?.billing_state??'')}"${method?' readonly':''} maxlength="2" autocomplete="address-level1" placeholder="Two-letter state code"></label><label class="choice"><input type="checkbox" name="consent" value="yes" required><span>Prepare my one-time deposit of ${money(amount,view.currency)}. I will review the total and any card fee before paying. No future charges are authorized. Stripe collects payment details and any bank debit mandate.</span></label><button>Continue to secure payment</button></form><form data-stripe-payment hidden><div data-payment-element></div><button>Pay deposit</button></form><p data-payment-feedback role="status" tabindex="-1"></p><form method="post" action="/p/${encodeURIComponent(token)}/action?name=payment.refresh">${method?hidden('method',method):''}<button class="secondary">Refresh payment status</button></form><script src="/collection.js" defer></script>`
 }
 return failureHistoryPanel(c)+'<div id="deposit-payment">'+panel(ui(status),body)+'</div>'
}

/** For the firm: Stripe states another sum than the one accepted, what each is and what to do. */
export function depositMismatchNotice(p:any){
 const m=p.depositMismatch
 return m?`<p role="status"><strong>Stripe reports ${escape(sumText(m.reportedCents,m.reportedCurrency))} for this deposit, and ${escape(sumText(m.askedCents,m.askedCurrency))} was accepted and asked.</strong> Seen ${date(m.seenAt)}. ${escape(m.next)}${p.collection.complete?'':' This agreement completes only with the exact deposit paid online, so it stays waiting for payment either way.'}</p>`:''
}

// The existing Settings surface owns activation; proposal and client panels show history.
export function failureNoticesSettings(state:any){
 if(state.actor.role!=='owner')return ''
 return panel('Deposit failure notices','<p>Explicitly authorize notices for each current deposit after the client authorizes its exact amount. Only a confirmed failed provider attempt can notify the client and you. Automatic retries remain off.</p>'+state.paymentFailureNotices.map((p:any)=>form('payment.failure-notices','/app/settings',hidden('id',p.id)+hidden('version',p.version)+`<h3>${escape(p.title)}</h3><p>${p.authorized?'Notices authorized for this deposit.':'Notices inactive.'}</p>`+(p.authorized?hidden('enabled','no')+'<button class="secondary">Revoke failure notices</button>':hidden('enabled','yes')+'<label class="choice"><input type="checkbox" name="consent" value="yes" required><span>Authorize once-only failure notices to the current client and my owner mailbox for this deposit.</span></label><button>Authorize failure notices</button>'))).join(''))
}
const noticeDelivery:Record<string,string>={local:'Captured locally',pending:'Awaiting delivery',sending:'Delivery in progress',accepted:'Accepted by mail provider',uncertain:'Held for review',withheld:'Withheld after authority changed',rejected:'Refused by the mail service, not sent'}
export function failureHistoryPanel(collection:any){
 if(!collection?.failures?.length)return ''
 return panel('Deposit attempt history','<ol>'+collection.failures.map((f:any)=>`<li><p>${escape(f.reason)}</p><p>${date(f.attemptedAt)} · Client notice: ${escape(noticeDelivery[f.clientStatus]??'Held for review')} · Owner notice: ${escape(noticeDelivery[f.firmStatus]??'Held for review')}</p></li>`).join('')+'</ol>')
}
