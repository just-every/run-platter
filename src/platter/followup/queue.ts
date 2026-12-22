import { offerSelection } from '../selection'
import { localDate, addDays } from '../expiry-time'
import { packageTotal } from '../taxes'
import type { FollowupDraft } from './drafts'

export const followupReasons = { bounced: 'Bounced email', question: 'Client question waiting', expiring: 'Expiring within 3 days', viewed: 'Viewed but not signed', unopened: 'Unopened', unavailable: 'Engagement unavailable', renewal: 'Agreement term ending' }
export type QueueOptions = { owner?:string; period?:string; drafts?:Map<string,FollowupDraft[]> }
export function followupQueue(proposals:any[], records:any[], notices:any[], zone:string, now:number, renewalFollowups:any[], {owner,period,drafts:draftsByProposal}:QueueOptions) {
 const dates = new Map<string, string>()
 function todayIn(timeZone: string) {
  if (!dates.has(timeZone)) dates.set(timeZone, localDate(now, timeZone))
  return dates.get(timeZone)!
 }
 const today = todayIn(zone)
 const rows:any[]=proposals.flatMap<any>(p=>{
  if(p.acceptance){
   const ownerZone=p.ownerTimeZone??zone,ownerToday=todayIn(ownerZone)
   const reviews=renewalFollowups.filter(r=>r.proposal_id===p.id&&!r.closed_at).map(r=>({id:p.id,title:p.title,ownerId:p.sales_owner_id,owner:p.sales_owner_name||'Not recorded',revision:p.revision,version:p.version,currency:p.currency,valueCents:p.acceptance.selection?.fees?.firstYearCents??p.acceptance.totalCents,dueDate:r.due_date,timeZone:ownerZone,ownerToday,action:r.action,reason:'renewal',engagement:'unavailable',scheduled:true,sentAt:p.expiry?.sentAt??null,period:r.due_date<ownerToday?'overdue':r.due_date===ownerToday?'today':'upcoming',termEnd:r.term_end}))
   // Only the private projection supplies this date. An agreement question
   // is due independently of renewals and adds no new pipeline value.
   if(p.agreementWaitingSince==null)return reviews
   const dueDate=localDate(p.agreementWaitingSince,ownerZone)
   return [...reviews,{id:p.id,revision:p.revision,version:p.version,ownerId:p.sales_owner_id,
    timeZone:ownerZone,ownerToday,dueDate,period:dueDate<ownerToday?'overdue':'today',
    scheduled:false,reason:'question',engagement:'unavailable',sentAt:p.expiry?.sentAt??null,
    currency:p.currency,valueCents:0}]
  }
  if((p.activeWithdrawal&&!p.negotiating)||p.status==='withdrawn')return []
  const saved=records.find(r=>r.proposal_id===p.id&&r.revision===p.revision)
  if(saved?.closed_at)return []
  const ownerZone=p.ownerTimeZone??zone,ownerToday=todayIn(ownerZone),dueDate=saved?.due_date??localDate(p.created_at,ownerZone)
  const waiting=p.waitingQuestion??p.questions?.some((q:any)=>['open','answered'].includes(q.status))
  const reason=notices.some(n=>n.proposal_id===p.id&&!n.closed_at)?'bounced':waiting?'question':p.expiry?.deadlineAt>now&&localDate(p.expiry.deadlineAt,ownerZone)<=addDays(ownerToday,3)?'expiring':p.engagement??'unavailable'
  const readings=p.engagementDetails?.views.filter((v:any)=>v.revision===p.revision).flatMap((v:any)=>v.reading)??[],totals=new Map<string,{label:string;milliseconds:number}>()
  for(const r of readings){const prior=totals.get(r.section);totals.set(r.section,{label:r.label,milliseconds:(prior?.milliseconds??0)+r.milliseconds})}
  const section=[...totals.values()].filter(r=>r.milliseconds>0).sort((a,b)=>b.milliseconds-a.milliseconds||a.label.localeCompare(b.label))[0]
  const engagementReason=reason==='viewed'&&section?'Read '+section.label+' for '+(section.milliseconds/1000).toFixed(1)+' seconds':undefined
  const drafts=draftsByProposal?.get(p.id)
  return [{...(engagementReason?{engagementReason}:{}),...(drafts?{drafts}:{}),id:p.id,title:p.title,ownerId:p.sales_owner_id,owner:p.sales_owner_name||'Not recorded',revision:p.revision,version:p.version,currency:p.currency,valueCents:Math.max(0,...p.options.map((o:any)=>{const s=offerSelection(p.options,p.deposit_bps,o.id,[],p);return s.fees?.firstYearCents??packageTotal(o)})),dueDate,timeZone:ownerZone,ownerToday,action:saved?.action??(['draft','approved'].includes(p.status)?(p.approval?p.approval.complete?'Send approved offer':'Approve revision':p.status==='draft'?'Approve revision':'Send approved offer'):p.status==='expired'?'Review expiry or reopening':'Follow up with client'),reason,engagement:p.engagement??'unavailable',scheduled:Boolean(saved),sentAt:p.expiry?.sentAt??null,period:dueDate<ownerToday?'overdue':dueDate===ownerToday?'today':'upcoming'}]
 }).filter(row => {
  if (owner && (row.ownerId || 'unrecorded') !== owner) return false
  if (period === 'due') return row.period === 'overdue' || row.period === 'today'
  return !period || row.period === period
 })
 const rank=(reason:string)=>['bounced','question','payment','expiring','renewal','viewed','unopened','unavailable'].indexOf(reason)
 // Distinct reviews can share every sort field, including the proposal ID.
 const periods = ['overdue', 'today', 'upcoming']
 rows.sort((a, b) => periods.indexOf(a.period) - periods.indexOf(b.period)
  || a.dueDate.localeCompare(b.dueDate) || rank(a.reason) - rank(b.reason)
  || b.valueCents - a.valueCents
  || (a.sentAt ?? Number.MAX_SAFE_INTEGER) - (b.sentAt ?? Number.MAX_SAFE_INTEGER)
  || a.id.localeCompare(b.id) || (a.termEnd ?? '').localeCompare(b.termEnd ?? ''))
 const totals=[...new Set(rows.map(r=>r.currency))].sort().map(currency=>({currency,count:rows.filter(r=>r.currency===currency).length,valueCents:rows.filter(r=>r.currency===currency).reduce((n,r)=>n+r.valueCents,0)}))
 return {rows,count:rows.length,totals,today,timeZone:zone}
}
