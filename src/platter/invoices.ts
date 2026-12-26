// Glove's Xero column layout and retained once-only export, adapted for deposits.
import { addDays, localDate } from './expiry-time'
import { installationZone } from './installation-zone'
import { recordAudit } from './audit'
import { depositOff, depositStandsSql } from './agreement-change-model'
import { firstRelease } from './currency'
import { workspaceCurrency } from './currency-setting'
import { isUnpriced,need,text,commit,type Actor } from './model'
const columns=['*ContactName','EmailAddress','POAddressLine1','*InvoiceNumber','Reference','*InvoiceDate','*DueDate','*Description','*Quantity','*UnitAmount','*AccountCode','*TaxType','Currency']
// Prevent spreadsheet formula interpretation of user-controlled cells.
export const cell=(v:string)=>{v=/^[=+@\-\t\r]/.test(v)?"'"+v:v;return /[",\r\n]/.test(v)?`"${v.replaceAll('"','""')}"`:v}
// One deposit invoice row in Xero's import layout, from the frozen acceptance.
export function invoiceFile(proposalId:string,accepted:any,at:number,historical=(accepted.currency??'AUD')==='AUD',zone='UTC'){
 const snap=JSON.parse(accepted.snapshot)
 need(!isUnpriced(snap),'This document has no deposit to invoice',409)
 const currency=accepted.currency??'AUD',number='PL-'+proposalId.replaceAll('-','').toUpperCase()
 const date=new Date(at).toISOString().slice(0,10)
 const formatDate=(v:string)=>`${v.slice(8,10)}/${v.slice(5,7)}/${v.slice(0,4)}`
 // Use the same signing day and deposit terms as the seller's payment panel.
 const days=snap.paymentSchedule?.rows?.find((row:{kind:string})=>row.kind==='deposit')?.netDays??snap.payment_days??0
 const due=historical||accepted.accepted_at==null?date:addDays(localDate(accepted.accepted_at,zone),days)
 const csv=[columns,[snap.clientName,accepted.email,'',number,snap.title,formatDate(date),formatDate(due),'Deposit: '+snap.title,'1',(accepted.deposit_cents/100).toFixed(2),'200',historical?'GST Free Income':'No Tax',currency]].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n'
 return{number,csv,currency}
}
export async function exportInvoice(db:D1Database,a:Actor,p:Record<string,unknown>){
 need(a.role==='owner','Only the owner exports deposits',403)
 const id=text(p.id,'a proposal'),existing=await db.prepare('SELECT * FROM p_invoices WHERE proposal_id=?').bind(id).first<any>()
 if(existing){
  await recordAudit(db,a,'invoice.export.replay',existing.id)
  return existing
 }
 need(!await db.prepare("SELECT 1 FROM p_invoice_authority WHERE authority='xero' UNION ALL SELECT 1 FROM p_xero_jobs WHERE proposal_id=? LIMIT 1").bind(id).first(),'Xero is the deposit invoice authority; review its retained request instead of exporting another invoice',409)
 const accepted=await db.prepare(`SELECT a.*,${depositStandsSql('a')} AS deposit_stands FROM p_acceptances a WHERE a.proposal_id=?`).bind(id).first<any>()
 need(accepted,'A client must accept before a deposit is exported',409)
 need(accepted.deposit_stands,depositOff,409)
 const tax=JSON.parse(accepted.snapshot).selection?.tax
 need(!tax,'Accounting export for taxed agreements is not supported. The tax-inclusive deposit is retained in the agreement.'+(tax?.method==='company'?' Billing (platter.billing.read) gives its net and tax for the invoice.':''),409)
 const historical=firstRelease(accepted.currency,await workspaceCurrency(db))
 need(historical||accepted.currency==='USD','The deposit invoice export works for USD agreements only',409)
 const at=Date.now(),{number,csv,currency}=invoiceFile(id,accepted,at,historical,await installationZone(db))
 // Another exporter can win after the initial read. Compare against the retained id inside the same batch.
 const invoiceId=crypto.randomUUID()
 await commit(db,a,[
  db.prepare('INSERT OR IGNORE INTO p_invoices(id,proposal_id,number,csv,exported_at,exported_by,currency) VALUES(?,?,?,?,?,?,?)').bind(invoiceId,id,number,csv,at,a.email,currency),
  db.prepare(`INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at)
   SELECT ?,?,?,CASE WHEN id=? THEN 'invoice.export' ELSE 'invoice.export.replay' END,id,?
   FROM p_invoices WHERE proposal_id=?`).bind(crypto.randomUUID(),a.id,a.role,invoiceId,at,id),
 ],true,{sql:"NOT EXISTS(SELECT 1 FROM p_invoice_authority WHERE authority='xero') AND NOT EXISTS(SELECT 1 FROM p_xero_jobs WHERE proposal_id=?)",values:[id]})
 return await db.prepare('SELECT * FROM p_invoices WHERE proposal_id=?').bind(id).first<any>()
}
