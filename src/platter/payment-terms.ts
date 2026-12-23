import { dollars, need, text } from './model'
import { drawTax, includedTaxNote, say, taxSplit, type Words } from './company-tax'

/** Who writes a payment schedule. Only the owner issues agent access, and a person approves an agent's draft unless the owner chose otherwise. */
export const schedulers: readonly string[] = ['owner', 'admin', 'manager', 'agent']

/** Absent terms stay absent, including in historical AUD snapshots. */
export function paymentTerms(row:any):any {
 const value=row?.payment_terms
 return typeof value==='string'?JSON.parse(value):value??null
}
const bps=(v:unknown)=>{const s=String(v??'');need(/^\d+(\.\d{1,2})?$/.test(s),'Enter a percentage with at most two decimals');const n=Math.round(Number(s)*100);need(n>0&&n<=10000,'Percentage must be above zero and at most 100');return n}
const day=(v:unknown)=>{const s=String(v??'');need(/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s&&s>='0100-01-01'&&s<='9998-12-31','Enter a valid schedule date');return s}
/** The percentage asked for on signing, in hundredths. 0 asks for nothing up front. An empty field is no answer. */
export function depositShare(value:unknown){
 const percent=value===undefined||value===null||String(value).trim()===''?NaN:Number(value)
 need(Number.isFinite(percent)&&Number.isInteger(percent*100)&&percent>=0&&percent<=100,'Deposit must be from 0 to 100 percent. Give 0 when nothing is paid up front')
 return Math.round(percent*100)
}
/** Days the client has to pay. Undefined was not said; null and an empty field say there are none. */
export function paymentDays(value:unknown):number|null|undefined {
 if(value===undefined)return undefined
 if(value===null||value==='')return null
 const days=Number(value);need(Number.isInteger(days)&&days>=0&&days<=365,'Days to pay must be a whole number from 0 to 365, or empty')
 return days
}
const fixedDeposit=(value:unknown)=>value===undefined||value===null||value===''||value===false?null:/^\$?\s*0+(\.0{1,2})?$/.test(String(value).trim())?0:dollars(value)
export const netTerms=[14,15,30]
export function scheduleInput(p:Record<string,any>):any {
 if(p.scheduleEnabled==='no')return null
 let v=p.paymentTerms
 if(p.scheduleEnabled==='yes')v={depositFixed:p.depositKind==='fixed'?p.depositAmount:null,netDays:p.netDays,milestones:Array.from({length:12},(_,i)=>i+1).filter(i=>p['milestoneLabel'+i]).map(i=>({label:p['milestoneLabel'+i],percent:p['milestonePercent'+i],...(p['milestoneKind'+i]==='event'?{event:p['milestoneWhen'+i]}:{date:p['milestoneWhen'+i]})})),retainer:p.retainerPercent?{percent:p.retainerPercent,startsOn:p.retainerStartsOn,months:p.retainerMonths}:null}
 if(v===undefined||v===null||v==='')return null
 if(typeof v==='string'){try{v=JSON.parse(v)}catch{need(false,'Invalid payment terms')}}
 need(v&&typeof v==='object'&&!Array.isArray(v),'Invalid payment terms')
 need(netTerms.includes(Number(v.netDays)),'Choose net 14, net 15 or net 30')
 need(Array.isArray(v.milestones)&&v.milestones.length<=12,'Use at most twelve milestones')
 const milestones=v.milestones.map((m:any)=>{need(m&&typeof m==='object'&&Boolean(m.date)!==Boolean(m.event),'Give each milestone a date or event');return{label:text(m.label,'a milestone label'),bps:bps(m.percent),...(m.date?{date:day(m.date)}:{event:text(m.event,'a milestone event')})}})
 need(!milestones.length||milestones.reduce((n:number,m:any)=>n+m.bps,0)===10000,'Milestones must allocate 100% of the balance after the deposit')
 const r=v.retainer;let retainer=null
 if(r){const months=Number(r.months);need(Number.isInteger(months)&&months>=1&&months<=120,'Retainer must last 1 to 120 months');retainer={bps:bps(r.percent),startsOn:day(r.startsOn),months}}
 return{netDays:Number(v.netDays),depositFixedCents:fixedDeposit(v.depositFixed),milestones,retainer}
}
export function editableTerms(row:any):any {
 const t=paymentTerms(row);return t?{netDays:t.netDays,depositFixed:t.depositFixedCents==null?null:(t.depositFixedCents/100).toFixed(2),milestones:t.milestones.map(({bps,...m}:any)=>({...m,percent:bps/100})),retainer:t.retainer?{percent:t.retainer.bps/100,startsOn:t.retainer.startsOn,months:t.retainer.months}:null}:null
}
export function depositCents(total:number,bps:number,terms:any):number {return paymentTerms(terms)?.depositFixedCents??Math.round(total*bps/10000)}
/** What the offer asks for on signing. */
export function upFront(row:any):'nothing'|'part'|'full' {
 const fixed=paymentTerms(row)?.depositFixedCents
 return !(fixed??Number(row?.deposit_bps))?'nothing':fixed==null&&Number(row.deposit_bps)===10000?'full':'part'
}
export function paymentSchedule(total:number,deposit:number,t:any,tax?:any,days=0):any {
 if(!t)return undefined
 need(deposit<=total,'The fixed deposit exceeds the selected package total')
 // A deposit of 0 keeps its row, because every later amount is known by its position. Nothing shows it or asks for it.
 const rows:any[]=[{kind:'deposit',label:'Deposit',event:'Acceptance',amountCents:deposit,netDays:days}]
 const balance=total-deposit;let allocated=0,allocatedBps=0
 for(const [i,m] of t.milestones.entries()){allocatedBps+=m.bps;const amount=Math.round(balance*allocatedBps/10000)-allocated;allocated+=amount;rows.push({kind:'milestone',label:m.label,...(m.date?{date:m.date}:{event:m.event}),amountCents:amount,netDays:t.netDays})}
 // With neither deposit nor milestones the price would stand nowhere in the schedule.
 if(!deposit&&!t.milestones.length)rows.push({kind:'balance',label:'Full price',event:'Acceptance',amountCents:balance,netDays:t.netDays})
 if(t.retainer){const r=t.retainer,[y,m,d]=r.startsOn.split('-').map(Number),amount=Math.round(total*r.bps/10000);for(let i=0;i<r.months;i++){const month=new Date(Date.UTC(y,m-1+i,1));const last=new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,0)).getUTCDate();month.setUTCDate(Math.min(d,last));rows.push({kind:'retainer',label:'Monthly retainer',date:month.toISOString().slice(0,10),amountCents:amount,netDays:t.netDays})}}
 // The deposit and milestones share the agreed total; an additional retainer is charged beside it.
 if(tax){const whole=()=>tax.components.map((part:any)=>({...part})),pool=whole();for(const row of rows)row.tax=taxSplit(tax.name,drawTax(row.kind==='retainer'?whole():pool,row.amountCents))}
 return {netDays:t.netDays,rows}
}
/** A price paid whole on signing is no deposit. */
export const upFrontLabel=(deposit:number,total:number)=>deposit>0&&deposit===total?'Full price':'Deposit'
/** The amounts as a person reads them: nothing up front has no line. */
export const shownRows=(schedule:any,total?:number):any[]=>schedule.rows.filter((r:any)=>r.kind!=='deposit'||r.amountCents).map((r:any)=>r.kind==='deposit'?{...r,label:upFrontLabel(r.amountCents,total!)}:r)
/** Say what recurring parts mean only to a client whose schedule has one. */
export const scheduleNote=(schedule:any):string=>schedule.rows.some((r:any)=>['retainer','recurring'].includes(r.kind))
 ?'Informational schedule. No automatic charges or invoices. Recurring pricing installments are included in the term total; any separately configured monthly retainer is additional.'
 :'No money is taken automatically.'
export function scheduleLines(schedule:any,currency:string,total?:number):string[]{return shownRows(schedule,total).map((r:any)=>`${r.label}: ${currency} ${(r.amountCents/100).toFixed(2)}${r.tax?.taxCents?` (${includedTaxNote(r.tax,cents=>currency+' '+(cents/100).toFixed(2))})`:''} · ${r.date??r.event}${r.prepaidCents?` · deposit credit ${currency} ${(r.prepaidCents/100).toFixed(2)}`:""} · net ${r.netDays}`)}
/** How long the client has to pay, as they read and sign it. A payment schedule states its own days beside each amount. */
export const paymentDaysSentence=(row:any,tr:Words=value=>value)=>row?.payment_days>0&&!paymentTerms(row)
 ?say(tr,'Each amount is payable within {days} days: from signing for what is due then, from its agreed date, or from its invoice where no date is agreed.',{days:String(row.payment_days)}):''
