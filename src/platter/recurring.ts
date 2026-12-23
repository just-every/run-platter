import { calendarDate } from './expiry-time'
import { allocateNet } from './discounts'
import { need } from './model'
import { drawTax, includedTaxNote, say, taxSplit, type TaxPart } from './company-tax'

export const catalogIntervals=['one-off','weekly','monthly','quarterly','annual'] as const
/** A yearly fee is the same as an annual one, whichever word a person or an agent uses. */
const named=(interval:unknown)=>interval==='yearly'?'annual':interval
export function catalogInterval(input:unknown){
 const interval=named(input)
 need(typeof interval==='string'&&(catalogIntervals as readonly string[]).includes(interval),'Choose a supported catalog recurrence')
 return interval as typeof catalogIntervals[number]
}
export type Recurrence={interval:'weekly'|'monthly'|'quarterly'|'annual';term:number;startsOn:string}
export function recurrenceInput(input:any):{recurrence?:Recurrence} {
 const interval=named(input.interval??input.recurrence?.interval) as Recurrence['interval']|'one-off'|undefined
 if(!interval||interval==='one-off')return {}
 need(['weekly','monthly','quarterly','annual'].includes(interval),'Choose weekly, monthly, quarterly or annual as the recurring interval')
 const term=Number(input.term??input.recurrence?.term)
 need(Number.isInteger(term)&&term>=1&&term<=120,'Recurring term must be 1 to 120 installments')
 const recurrence:Recurrence={interval,term,startsOn:calendarDate(input.startsOn??input.recurrence?.startsOn)}
 calendarDate(occurrence(recurrence,term))
 return {recurrence}
}
export function occurrence(r:Recurrence,index:number):string {
 const [y,m,d]=r.startsOn.split('-').map(Number)
 if(r.interval==='weekly'){const date=new Date(Date.UTC(y,m-1,d+7*index));return date.toISOString().slice(0,10)}
 const date=new Date(Date.UTC(y,m-1+index*({monthly:1,quarterly:3,annual:12}[r.interval]),1)),last=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate()
 date.setUTCDate(Math.min(d,last));return date.toISOString().slice(0,10)
}
/** Allocate discounts and prepayments once; every displayed schedule uses these cents. */
export function recurringSelection(option:any,items:any[],total:number,deposit:number,terms:any,tax?:any,days=0) {
 const netDays=terms?.netDays??days
 const base:any[]=(option.tables??[]).flatMap((t:any)=>t.lines).map((l:any)=>({label:l.name,cents:l.lineTotalCents,recurrence:l.recurrence}))
 if(!base.length)base.push({label:option.label,cents:option.discount?.grossCents??option.cents})
 const parts=[...base,...items.map(i=>({label:i.label,cents:i.totalCents,recurrence:i.recurrence}))]
 if(!parts.some(p=>p.recurrence))return undefined
 // With the company's own tax, a line's payments carry that line's tax and nobody else's.
 const net:number[]=tax?tax.lines.map((line:any)=>line.netCents+line.taxCents):allocateNet(parts.map(p=>p.cents),total)
 const owed=(line:any):TaxPart=>({treatment:line.treatment,bps:line.bps,netCents:line.netCents,taxCents:line.taxCents})
 const oneOffTax:TaxPart[]=tax?taxSplit(tax.name,tax.lines.filter((_:any,i:number)=>!parts[i].recurrence).map(owed)).rates:[],depositTax:TaxPart[]=[],rowTax=new Map<any,TaxPart[]>()
 const starts=parts.filter(p=>p.recurrence).map(p=>p.recurrence.startsOn).sort(),start=starts[0]
 const until=occurrence({interval:'annual',term:1,startsOn:start},1),recurring:any[]=[],rows:any[]=[],oneOffCents=parts.reduce((n,p,i)=>n+(p.recurrence?0:net[i]),0)
 let firstYearCents=oneOffCents
 parts.forEach((p,i)=>{
  if(!p.recurrence)return
  const r=p.recurrence,amounts=allocateNet(Array(r.term).fill(1),net[i])
  const pool=tax?[owed(tax.lines[i])]:[],shares=amounts.map(amount=>tax?drawTax(pool,amount):[])
  // Cents that do not divide evenly go to the first payments, so the later ones are a cent less.
  const later=amounts.findIndex(amount=>amount!==amounts[0])
  recurring.push({label:p.label,...r,amountCents:amounts[0],...(later>0?{later:{amountCents:amounts[later],count:amounts.length-later,startsOn:occurrence(r,later)}}:{}),totalCents:net[i],renewalOn:occurrence(r,r.term),...(tax?{tax:taxSplit(tax.name,shares[0])}:{})})
  amounts.forEach((amountCents,index)=>{const date=occurrence(r,index),row={kind:'recurring',label:p.label,date,amountCents,netDays};if(date<until)firstYearCents+=amountCents;rows.push(row);rowTax.set(row,shares[index])})
 })
 rows.sort((a,b)=>a.date.localeCompare(b.date))
 // The existing deposit is a prepayment of the agreed term total, never an added fee.
 let credit=deposit
 const oneOffCredit=Math.min(credit,oneOffCents);credit-=oneOffCredit
 if(tax)depositTax.push(...drawTax(oneOffTax,oneOffCredit))
 const balance=oneOffCents-oneOffCredit
 const due:any[]=[]
 if(terms?.milestones?.length){let allocated=0,bps=0;for(const m of terms.milestones){bps+=m.bps;const amount=Math.round(balance*bps/10000)-allocated;allocated+=amount;due.push({kind:'milestone',label:m.label,...(m.date?{date:m.date}:{event:m.event}),amountCents:amount,netDays:terms.netDays})}}
 else if(balance)due.push({kind:'balance',label:'One-off balance',event:'Acceptance',amountCents:balance,netDays})
 if(tax)for(const row of due)row.tax=taxSplit(tax.name,drawTax(oneOffTax,row.amountCents))
 for(const row of rows){const applied=Math.min(credit,row.amountCents);credit-=applied;if(applied)row.prepaidCents=applied;row.amountCents-=applied;if(tax){const left=rowTax.get(row)!;if(applied)depositTax.push(...drawTax(left,applied));row.tax=taxSplit(tax.name,left)}}
 need(credit===0,'Deposit exceeds the agreed term value')
 return {fees:{oneOffCents,firstYearCents,termTotalCents:total,recurring},paymentSchedule:{netDays,rows:[{kind:'deposit',label:'Deposit',event:'Acceptance',amountCents:deposit,netDays:days,...(tax?{tax:taxSplit(tax.name,depositTax)}:{})},...due,...rows]}}
}
/** Names the payments that are a cent less, so the line adds up to the total. */
function laterNote(fee:any,money:(cents:number)=>string,tr:(value:string)=>string):string {
 if(!fee.later)return ''
 const {count,startsOn,amountCents}=fee.later
 return say(tr,count===1?', the last one on {date} {amount}':', the last {count} from {date} {amount}',{count:String(count),date:startsOn,amount:money(amountCents)})
}
export function feeLines(fees:any,currency:string,tr:(value:string)=>string=value=>value):string[] {
 if(!fees)return []
 const money=(n:number)=>currency+' '+(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
 return [tr('One-off total: ')+money(fees.oneOffCents),...fees.recurring.map((r:any)=>money(r.amountCents)+tr(' per ')+tr({weekly:'week',monthly:'month',quarterly:'quarter',annual:'year'}[r.interval as Recurrence['interval']])+(r.tax?.taxCents?' ('+includedTaxNote(r.tax,money,tr)+')':'')+' · '+r.label+' · '+r.term+tr(' installments from ')+r.startsOn+laterNote(r,money,tr)+tr(' · renewal date ')+r.renewalOn),tr('First-year value: ')+money(fees.firstYearCents)]
}
