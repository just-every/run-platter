// Glove's Xero column layout and retained once-only export, adapted for deposits.
import { need,text,commit,hash,type Actor } from './model'
import type { Bindings } from '../auth.server'
import { addDays, currentTime, localDate } from './expiry-time'
import { allocationBoundary, invoiceBalanceStatus } from './payment-allocations'
import { permitted } from './permissions'
import { installationZone } from './reports/report-state'
import { dispatchMail, queueMail } from './mail'
import { PdfText } from './documents/pdf-text'
import { pdfFonts } from './documents/pdf-fonts'
import { documentOf } from './documents/blocks'
const columns=['*ContactName','EmailAddress','POAddressLine1','*InvoiceNumber','Reference','*InvoiceDate','*DueDate','*Description','*Quantity','*UnitAmount','*AccountCode','*TaxType','Currency']
// Prevent spreadsheet formula interpretation of user-controlled cells.
export const cell=(v:string)=>{v=/^[=+@\-\t\r]/.test(v)?"'"+v:v;return /[",\r\n]/.test(v)?`"${v.replaceAll('"','""')}"`:v}
// One deposit invoice row in Xero's import layout, from the frozen acceptance.
export function invoiceFile(proposalId:string,accepted:any,at:number){const snap=JSON.parse(accepted.snapshot),currency=accepted.currency??'AUD',number='PL-'+proposalId.replaceAll('-','').toUpperCase(),date=new Date(at).toISOString().slice(0,10),formatDate=(v:string)=>`${v.slice(8,10)}/${v.slice(5,7)}/${v.slice(0,4)}`
 const csv=[columns,[snap.clientName,accepted.email,'',number,snap.title,formatDate(date),formatDate(date),'Deposit: '+snap.title,'1',(accepted.deposit_cents/100).toFixed(2),'200',currency==='AUD'?'GST Free Income':'No Tax',currency]].map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n'
 return{number,csv,currency}
}
export async function exportInvoice(db:D1Database,a:Actor,p:Record<string,unknown>){need(a.role==='owner','Only the owner exports deposits',403);const id=text(p.id,'a proposal'),existing=await db.prepare('SELECT * FROM p_invoices WHERE proposal_id=?').bind(id).first<any>();if(existing)return existing
 need(!await db.prepare("SELECT 1 FROM p_invoice_authority WHERE authority='xero' UNION ALL SELECT 1 FROM p_xero_jobs WHERE proposal_id=? LIMIT 1").bind(id).first(),'Xero is the deposit invoice authority; review its retained request instead of exporting another invoice',409);const accepted=await db.prepare('SELECT * FROM p_acceptances WHERE proposal_id=?').bind(id).first<any>();need(accepted,'A client must accept before a deposit is exported',409);need(!JSON.parse(accepted.snapshot).selection?.tax,'Accounting export for taxed agreements is not supported. The tax-inclusive deposit is retained in the agreement.',409);const at=Date.now(),{number,csv,currency}=invoiceFile(id,accepted,at)
 await commit(db,a,[db.prepare('INSERT OR IGNORE INTO p_invoices(id,proposal_id,number,csv,exported_at,exported_by,currency) VALUES(?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,number,csv,at,a.email,currency)],true,{sql:"NOT EXISTS(SELECT 1 FROM p_invoice_authority WHERE authority='xero') AND NOT EXISTS(SELECT 1 FROM p_xero_jobs WHERE proposal_id=?)",values:[id]})
 return await db.prepare('SELECT * FROM p_invoices WHERE proposal_id=?').bind(id).first<any>()
}

type MilestoneAgreement = {
 proposal_id: string; revision: number; snapshot: string; email: string; currency: string;
 token: string; grant_id: string; issuer: string
}
type MilestoneInvoice = {
 id: string; number: string; currency: string; label: string; issuer: string; total_cents: number;
 balance_cents: number; issued_on: string; due_on: string; remittance: string
}

const nativeAuthority = `NOT EXISTS(SELECT 1 FROM p_invoice_authority WHERE authority<>'platter')
 AND NOT EXISTS(SELECT 1 FROM p_connections WHERE id='workspace:quickbooks' AND status='connected')
 AND NOT EXISTS(SELECT 1 FROM p_collection_policy WHERE proposal_id=a.proposal_id)`
const offlineAuthority = `NOT EXISTS(SELECT 1 FROM p_offline_invoices i WHERE i.proposal_id=p.id AND i.revision=p.revision)
 AND NOT EXISTS(SELECT 1 FROM p_offline_invoice_requests r WHERE r.proposal_id=p.id AND r.revision=p.revision AND r.status<>'prepared')`
const mailboxAgreement = (joins = '') => `FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id AND p.revision=a.revision
 JOIN p_clients c ON c.id=p.client_id
 JOIN p_shares s ON s.proposal_id=p.id AND s.revision=p.revision AND s.slot_id='client'
 JOIN p_signature_facts f ON f.proposal_id=p.id AND f.revision=p.revision
 ${joins} WHERE p.status='accepted' AND p.recipient_plan='[]' AND a.email=c.email AND COALESCE(s.recipient,c.email)=a.email
 AND f.method='mailbox code' AND f.verified_at IS NOT NULL AND s.code_method='mailbox code'
 AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)`
const liveGrants = `SELECT a.*,s.token,g.grant_id,g.remittance,COALESCE(NULLIF(trim(o.display_name),''),o.email) AS issuer
 ${mailboxAgreement(`JOIN p_milestone_invoice_grants g ON g.proposal_id=p.id AND g.revision=p.revision AND g.invitation=s.token
 JOIN oa_operators o ON o.id=g.authorized_by AND o.role='owner' AND o.status='active'`)}
 AND ${nativeAuthority} AND ${offlineAuthority}`

export async function authorizeMilestoneInvoices(env: Bindings, actor: Actor, input: Record<string, unknown>) {
 need(actor.role === 'owner', 'Only the owner authorizes automatic Platter invoices', 403)
 const { DB: db } = env, proposal = await permitted(db, actor, input.id)
 need(input.consent === true || input.consent === 'yes', 'Confirm this invoice delivery change')
 need(['yes', 'no'].includes(String(input.enabled)), 'Choose whether to enable automatic invoices')
 if (input.enabled === 'no') {
  await commit(db, actor, [db.prepare('DELETE FROM p_milestone_invoice_grants WHERE proposal_id=?').bind(proposal.id)])
  return { id: proposal.id }
 }
 const remittance = text(input.remittance, 'check or wire instructions', 4000)
 const accepted = await db.prepare(`SELECT a.*,s.token ${mailboxAgreement()} AND ${nativeAuthority}
  AND ${offlineAuthority} AND p.id=?`).bind(proposal.id).first<MilestoneAgreement>()
 need(accepted && allocationBoundary(accepted, false)?.rows.some((r: any) => r.kind === 'milestone' && r.netDays > 0 && r.amountCents > 0),
  'Choose a mailbox-signed, tax-free milestone agreement with Platter invoice authority', 409)
 await commit(db, actor, [db.prepare(`INSERT INTO p_milestone_invoice_grants(proposal_id,revision,grant_id,invitation,remittance,authorized_by,authorized_at)
  VALUES(?,?,?,?,?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET revision=excluded.revision,grant_id=excluded.grant_id,invitation=excluded.invitation,
  remittance=excluded.remittance,authorized_by=excluded.authorized_by,authorized_at=excluded.authorized_at
  WHERE p_milestone_invoice_grants.revision<>excluded.revision OR p_milestone_invoice_grants.invitation<>excluded.invitation
  OR p_milestone_invoice_grants.remittance<>excluded.remittance OR p_milestone_invoice_grants.authorized_by<>excluded.authorized_by`)
  .bind(proposal.id, accepted.revision, crypto.randomUUID(), accepted.token, remittance, actor.id, await currentTime(db))], false,
  { sql: `EXISTS(SELECT 1 ${mailboxAgreement()} AND ${nativeAuthority} AND ${offlineAuthority} AND p.id=? AND a.snapshot=? AND s.token=?)`, values: [proposal.id, accepted.snapshot, accepted.token] })
 return { id: proposal.id }
}

export async function runMilestoneInvoices(env: Bindings, at: number) {
 const { DB: db } = env, today = localDate(at, await installationZone(db))
 const agreements = (await db.prepare(`${liveGrants} AND g.authorized_at<=?`).bind(at).all<MilestoneAgreement>()).results
 for (const a of agreements) {
  const schedule = allocationBoundary(a, false)
  if (!schedule) continue
  const agreementHash = await hash(a.snapshot)
  const issuer = documentOf(JSON.parse(a.snapshot)).brand?.name || a.issuer
  const issued = new Set((await db.prepare('SELECT row_index FROM p_milestone_invoices WHERE proposal_id=? AND revision=?')
   .bind(a.proposal_id,a.revision).all<{row_index:number}>()).results.map(row=>row.row_index))
  for (const [index, row] of schedule.rows.entries()) {
   if (issued.has(index) || row.kind !== 'milestone' || !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || !Number.isInteger(row.netDays) || row.netDays <= 0 || row.date > today) continue
   const rowHash = await hash(JSON.stringify(row))
   const id = crypto.randomUUID(), number = 'PL-M-' + id.toUpperCase()
   const ready = row.date ? '' : `AND EXISTS(SELECT 1 FROM p_payment_milestone_events e
    WHERE e.proposal_id=a.proposal_id AND e.revision=a.revision AND e.row_index=? AND e.agreement_hash=? AND e.row_hash=? AND e.completed_on<=? AND e.completed_at<=?)`
   const dueOn = addDays(today,row.netDays)
   const url = new URL('/p/'+a.token+'?invoice=1#invoices',env.AUTH_ORIGIN)
   const subject = 'Invoice '+number
   const body = `Invoice ${number} for ${row.label}
Amount ${invoiceAmount(a.currency,row.amountCents)}
Due ${dueOn}

The PDF invoice is attached. Verify your email to see the current balance and check or wire instructions.
${url}`
   const insert = db.prepare(`INSERT INTO p_milestone_invoices(id,proposal_id,revision,row_index,agreement_hash,row_hash,number,label,issuer,currency,total_cents,issued_on,due_on,remittance)
    SELECT ?,eligible.proposal_id,eligible.revision,?,?,?,?,?,?,?,?,?,?,eligible.remittance FROM (
     ${liveGrants} AND p.id=? AND a.snapshot=? AND s.token=? AND g.grant_id=? AND g.authorized_at<=? ${ready}
    ) AS eligible WHERE true ON CONFLICT(proposal_id,revision,row_index) DO NOTHING`)
    .bind(id,index,agreementHash,rowHash,number,row.label,issuer,a.currency,row.amountCents,today,dueOn,
     a.proposal_id,a.snapshot,a.token,a.grant_id,at,...(row.date?[]:[index,agreementHash,rowHash,today,at]))
   const guard = {sql:'EXISTS(SELECT 1 FROM p_milestone_invoices WHERE id=?)', values:[id]}
   await db.batch([
    insert,
    db.prepare(`INSERT INTO p_milestone_invoice_mail(invoice_id,grant_id) SELECT ?,? WHERE ${guard.sql}`).bind(id,a.grant_id,id),
    queueMail(env,a.proposal_id,a.email,subject,body,null,null,id,false,false,guard),
   ])
  }
 }
 await dispatchMilestoneInvoiceMail(env)
}

function invoiceAmount(currency: string, cents: number) {
 return currency+' '+(cents/100).toFixed(2)
}

export async function milestoneInvoiceMailAuthority(env: Bindings, row: {id:string;proposal_id:string;proposal_revision:number;recipient:string}) {
 const invoice = await env.DB.prepare(`SELECT i.*,a.snapshot,a.name,a.email,d.grant_id
  FROM p_milestone_invoice_mail d JOIN p_milestone_invoices i ON i.id=d.invoice_id
  JOIN p_acceptances a ON a.proposal_id=i.proposal_id AND a.revision=i.revision WHERE d.invoice_id=?`)
  .bind(row.id).first<MilestoneInvoice & {snapshot:string;name:string;email:string;grant_id:string}>()
 if (!invoice) return null
 need(await env.DB.prepare(`SELECT 1 FROM (${liveGrants}) AS g
  WHERE g.proposal_id=? AND g.revision=? AND g.grant_id=? AND g.email=?`)
  .bind(row.proposal_id,row.proposal_revision,invoice.grant_id,row.recipient).first(),
  'Milestone invoice delivery authority changed',403)
 return invoice
}

export async function milestoneInvoiceAttachment(env: Bindings, row: {id:string;proposal_id:string;proposal_revision:number;recipient:string}) {
 const invoice = await milestoneInvoiceMailAuthority(env,row)
 if (!invoice) return null
 const agreement = JSON.parse(invoice.snapshot), brand = documentOf(agreement).brand
 const pdf = await PdfText.create(row.proposal_revision,await pdfFonts(env,agreement),invoice.number,brand)
 pdf.document.setTitle('Invoice '+invoice.number)
 const issueDate = new Date(invoice.issued_on+'T00:00:00Z')
 pdf.document.setCreationDate(issueDate)
 pdf.document.setModificationDate(issueDate)
 pdf.text('Invoice '+invoice.number,20)
 pdf.text('Issued by '+invoice.issuer)
 pdf.text('Billed to '+invoice.name+' ('+invoice.email+')')
 pdf.text('Agreement '+agreement.title)
 pdf.text('Issued '+invoice.issued_on)
 pdf.text('Due '+invoice.due_on)
 pdf.heading(invoice.label)
 pdf.text('Invoice total '+invoiceAmount(invoice.currency,invoice.total_cents),14)
 pdf.text('Open the invoice email link to verify your mailbox and see payment instructions and the current balance.')
 return {filename:invoice.number+'.pdf',contentType:'application/pdf',content:await pdf.document.save(),disposition:'attachment' as const}
}

async function dispatchMilestoneInvoiceMail(env: Bindings) {
 const { DB: db } = env
 await db.prepare(`UPDATE p_mail SET status='uncertain',held_reason='delivery_interrupted'
  WHERE status='sending' AND id IN (SELECT invoice_id FROM p_milestone_invoice_mail WHERE started_at<?)`)
  .bind(Date.now()-20*60*1000).run()
 const pending = (await db.prepare(`SELECT m.id,m.proposal_id FROM p_milestone_invoice_mail d
  JOIN p_mail m ON m.id=d.invoice_id AND m.status='pending' ORDER BY m.created_at,m.id LIMIT 10`)
  .all<{id:string;proposal_id:string}>()).results
 for (const row of pending) await dispatchMail(env,row.proposal_id,row.id)
}

export async function clientMilestoneInvoices(env: Bindings, context: any, at: number, today: string) {
 if (!context.verified || context.share.session_method !== 'mailbox code') return []
 const invoices = (await env.DB.prepare(`SELECT i.*,i.total_cents-COALESCE((SELECT SUM(x.cents) FROM p_payment_allocations x
  WHERE x.proposal_id=i.proposal_id AND x.revision=i.revision AND x.row_index=i.row_index
  AND x.agreement_hash=i.agreement_hash AND x.row_hash=i.row_hash AND x.currency=i.currency),0) AS balance_cents
  ${mailboxAgreement('JOIN p_milestone_invoices i ON i.proposal_id=p.id AND i.revision=p.revision')}
  AND p.id=? AND s.token=? AND s.session_hash=? AND s.session_expires>? AND s.session_method='mailbox code'
  ORDER BY i.issued_on,i.row_index`).bind(context.row.id, context.token, context.share.session_hash, at).all<MilestoneInvoice>()).results
 return invoices.map(i => ({ number: i.number, currency: i.currency, totalCents: i.total_cents, balanceCents: i.balance_cents,
  issuedOn: i.issued_on, dueOn: i.due_on, remittance: i.remittance, status: invoiceBalanceStatus(i.balance_cents,i.due_on,today) }))
}
