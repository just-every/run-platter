// Glove's Xero column layout and retained once-only export, adapted for deposits.
import { need,text,commit,hash,type Actor } from './model'
import type { Bindings } from '../auth.server'
import { addDays, currentTime, localDate } from './expiry-time'
import { allocationBoundary, invoiceBalanceStatus } from './payment-allocations'
import { permitted } from './permissions'
import { installationZone } from './reports/report-state'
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
 token: string; authorized_by: string; authorized_at: number; remittance: string
}
type MilestoneInvoice = {
 id: string; number: string; currency: string; label: string; total_cents: number;
 balance_cents: number; issued_on: string; due_on: string; remittance: string
}

const nativeAuthority = `NOT EXISTS(SELECT 1 FROM p_invoice_authority WHERE authority<>'platter')
 AND NOT EXISTS(SELECT 1 FROM p_connections WHERE id='workspace:quickbooks' AND status='connected')
 AND NOT EXISTS(SELECT 1 FROM p_collection_policy WHERE proposal_id=a.proposal_id)`
const mailboxAgreement = (joins = '') => `FROM p_acceptances a JOIN p_proposals p ON p.id=a.proposal_id AND p.revision=a.revision
 JOIN p_clients c ON c.id=p.client_id
 JOIN p_shares s ON s.proposal_id=p.id AND s.revision=p.revision AND s.slot_id='client'
 JOIN p_signature_facts f ON f.proposal_id=p.id AND f.revision=p.revision
 ${joins} WHERE p.status='accepted' AND p.recipient_plan='[]' AND a.email=c.email AND COALESCE(s.recipient,c.email)=a.email
 AND f.method='mailbox code' AND f.verified_at IS NOT NULL AND s.code_method='mailbox code'
 AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)`
const liveGrants = `SELECT a.*,s.token,g.authorized_by,g.authorized_at,g.remittance
 ${mailboxAgreement('JOIN p_milestone_invoice_grants g ON g.proposal_id=p.id')} AND ${nativeAuthority}
 AND NOT EXISTS(SELECT 1 FROM p_offline_invoices i WHERE i.proposal_id=p.id AND i.revision=p.revision)
 AND NOT EXISTS(SELECT 1 FROM p_offline_invoice_requests r WHERE r.proposal_id=p.id AND r.revision=p.revision AND r.status<>'prepared')
 AND g.proposal_id=p.id AND g.revision=p.revision AND g.invitation=s.token
 AND EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=g.authorized_by AND o.role='owner' AND o.status='active')`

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
  AND NOT EXISTS(SELECT 1 FROM p_offline_invoices i WHERE i.proposal_id=p.id AND i.revision=p.revision)
  AND NOT EXISTS(SELECT 1 FROM p_offline_invoice_requests r WHERE r.proposal_id=p.id AND r.revision=p.revision AND r.status<>'prepared')
  AND p.id=?`).bind(proposal.id).first<MilestoneAgreement>()
 need(accepted && allocationBoundary(accepted, false)?.rows.some((r: any) => r.kind === 'milestone' && r.netDays > 0 && r.amountCents > 0),
  'Choose a mailbox-signed, tax-free milestone agreement with Platter invoice authority', 409)
 await commit(db, actor, [db.prepare(`INSERT INTO p_milestone_invoice_grants(proposal_id,revision,invitation,remittance,authorized_by,authorized_at)
  VALUES(?,?,?,?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET revision=excluded.revision,invitation=excluded.invitation,
  remittance=excluded.remittance,authorized_by=excluded.authorized_by,authorized_at=excluded.authorized_at`)
  .bind(proposal.id, accepted.revision, accepted.token, remittance, actor.id, await currentTime(db))], false,
  { sql: `EXISTS(SELECT 1 ${mailboxAgreement()} AND ${nativeAuthority} AND p.id=? AND a.snapshot=? AND s.token=?)`, values: [proposal.id, accepted.snapshot, accepted.token] })
 return { id: proposal.id }
}

export async function runMilestoneInvoices(env: Bindings, at: number) {
 const { DB: db } = env, today = localDate(at, await installationZone(db))
 const agreements = (await db.prepare(`${liveGrants} AND g.authorized_at<=?`).bind(at).all<MilestoneAgreement>()).results
 for (const a of agreements) {
  const schedule = allocationBoundary(a, false)
  if (!schedule) continue
  const agreementHash = await hash(a.snapshot)
  for (const [index, row] of schedule.rows.entries()) {
   if (row.kind !== 'milestone' || !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || !Number.isInteger(row.netDays) || row.netDays <= 0 || row.date > today) continue
   const rowHash = await hash(JSON.stringify(row))
   const id = crypto.randomUUID(), number = 'PL-M-' + id.toUpperCase()
   const ready = row.date ? '' : `AND EXISTS(SELECT 1 FROM p_payment_milestone_events e
    WHERE e.proposal_id=a.proposal_id AND e.revision=a.revision AND e.row_index=? AND e.agreement_hash=? AND e.row_hash=? AND e.completed_on<=? AND e.completed_at<=?)`
   await db.prepare(`INSERT INTO p_milestone_invoices(id,proposal_id,revision,row_index,agreement_hash,row_hash,number,label,currency,total_cents,issued_on,due_on,remittance)
    SELECT ?,eligible.proposal_id,eligible.revision,?,?,?,?,?,?,?,?,?,eligible.remittance FROM (
     ${liveGrants} AND p.id=? AND a.snapshot=? AND s.token=? AND g.authorized_at<=? ${ready}
    ) AS eligible WHERE true ON CONFLICT(proposal_id,revision,row_index) DO NOTHING`)
    .bind(id,index,agreementHash,rowHash,number,row.label,a.currency,row.amountCents,today,addDays(today,row.netDays),
     a.proposal_id,a.snapshot,a.token,at,...(row.date?[]:[index,agreementHash,rowHash,today,at])).run()
  }
 }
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
