import { allocateNet, discountedCents, percentBps } from './discounts'
import type { Bindings } from '../auth.server'
import { commit, dollars, exact, hash, need, snapshot, text, type Actor } from './model'
import { groupRows } from './proposal-rows'
import { permitted } from './permissions'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { editablePackages, pricingInput, type PriceLine, type PriceTable } from './pricing'
import { addDays } from './expiry-time'
import { documentOf, proposalDocument, type ProposalBlock, type ProposalDocument } from './documents/blocks'
import { selectionTax, taxFlags, type TaxSnapshot } from './taxes'
import { isCompanyTax, revenueBeforeTax } from './company-tax'
import { editableVariableFields } from './variables'
import { PdfText } from './documents/pdf-text'
import { pdfFonts } from './documents/pdf-fonts'
export const costReaders=['owner','admin','manager','billing']
export interface CostPatch {key:string;cents:number}
const exactInteger=(n:bigint):number|string=>n<=BigInt(Number.MAX_SAFE_INTEGER)&&n>=BigInt(Number.MIN_SAFE_INTEGER)?Number(n):n.toString()
const marginRate=(margin:bigint,revenue:number)=>{if(revenue===0)return null;const negative=margin<0n,absolute=(negative?-margin:margin)*10000n,denominator=BigInt(revenue);return exactInteger((negative?-1n:1n)*((absolute+denominator/2n)/denominator))}
const fixed=(value:number|string)=>{const n=BigInt(value),absolute=n<0n?-n:n;return (n<0n?'-':'')+(absolute/100n).toString()+'.'+(absolute%100n).toString().padStart(2,'0')}
export const costMoney=(value:number|string,currency:string)=>currency+' '+fixed(value)
export const costPercent=(value:number|string)=>fixed(value)+'%'
export const copyCosts=(db:D1Database,source:string,from:number,destination:string,to:number)=>db.prepare('INSERT INTO p_internal_costs(proposal_id,revision,line_key,unit_cost_cents) SELECT ?,?,line_key,unit_cost_cents FROM p_internal_costs WHERE proposal_id=? AND revision=?').bind(destination,to,source,from)
export const patchCosts=(db:D1Database,id:string,revision:number,patch:CostPatch[])=>patch.map(p=>db.prepare('INSERT INTO p_internal_costs(proposal_id,revision,line_key,unit_cost_cents) VALUES(?,?,?,?) ON CONFLICT(proposal_id,revision,line_key) DO UPDATE SET unit_cost_cents=excluded.unit_cost_cents').bind(id,revision,p.key,p.cents))
export const saveTemplateCosts=(db:D1Database,id:string,revision:number,template:string)=>[db.prepare('DELETE FROM p_template_costs WHERE template_id=?').bind(template),db.prepare('INSERT INTO p_template_costs(template_id,line_key,unit_cost_cents) SELECT ?,line_key,unit_cost_cents FROM p_internal_costs WHERE proposal_id=? AND revision=?').bind(template,id,revision)]
export const startTemplateCosts=(db:D1Database,template:string,id:string)=>db.prepare('INSERT INTO p_internal_costs(proposal_id,revision,line_key,unit_cost_cents) SELECT ?,1,line_key,unit_cost_cents FROM p_template_costs WHERE template_id=?').bind(id,template)

/** Private amounts never enter the public offer snapshot or its option objects. */
export const flatCostKey=(optionId:string)=>hash(JSON.stringify(['package',optionId]))
export const optionalCostKey=(optionId:string,itemId:string,label:string)=>hash(JSON.stringify(['optional',optionId,itemId,label]))
export const tableCostKey=(optionId:string,tableIndex:number,lineIndex:number,tableName:string,line:{name:string;description:string;unit:string})=>hash(JSON.stringify([optionId,tableIndex,lineIndex,tableName,line.name,line.description,line.unit]))
export async function proposalPricing(db: D1Database, a: Actor, working: {id:string;revision:number}[]) {
 if (!costReaders.includes(a.role)) return
 const revisions = JSON.stringify(working.map(p => [p.id,p.revision]))
 const rows = (await db.prepare(`SELECT c.proposal_id,c.line_key,c.unit_cost_cents
  FROM json_each(?) w JOIN p_internal_costs c
  ON c.proposal_id=json_extract(w.value,'$[0]') AND c.revision=json_extract(w.value,'$[1]')`).bind(revisions).all<any>()).results
 const costsFor = groupRows(rows,'proposal_id')
 return (row:any,accepted:any) => priceLines(row,costsFor(row.id),accepted?.revision===row.revision ? accepted : undefined)
}

export async function internalPricing(db:D1Database,row:any,a:Actor){
 if(!costReaders.includes(a.role))return undefined
 const [costs,accepted]=await Promise.all([db.prepare('SELECT line_key,unit_cost_cents FROM p_internal_costs WHERE proposal_id=? AND revision=?').bind(row.id,row.revision).all<any>(),db.prepare('SELECT option_id,snapshot FROM p_acceptances WHERE proposal_id=? AND revision=?').bind(row.id,row.revision).first<any>()])
 return priceLines(row,costs.results,accepted)
}

async function priceLines(row:any,records:any[],accepted:any){
 const options=typeof row.options==='string'?JSON.parse(row.options):row.options
 const acceptedItems=accepted?JSON.parse(accepted.snapshot).selection?.items??[]:[],lines:any[]=[]
 const add=(key:string,option:any,table:string,name:string,quantity:string,unit:string,revenueCents:number,extra:any={})=>{
  const record=records.find(r=>r.line_key===key),unitCostCents=record?.unit_cost_cents??null,[whole,fraction='']=quantity.split('.'),mills=BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0')),extended=unitCostCents===null?null:((BigInt(unitCostCents)*mills+500n)/1000n)*BigInt(extra.installments??1)
  need(extended===null||extended<=BigInt(Number.MAX_SAFE_INTEGER),'Internal cost exceeds the supported range')
  const costCents=extended===null?null:Number(extended),marginCents=costCents===null?null:revenueCents-costCents
  lines.push({key,optionId:option.id,option:option.label,table,name,quantity,unit,revenueCents,unitCostCents,costCents,marginCents,marginBps:marginCents===null?null:marginRate(BigInt(marginCents),revenueCents),kind:'base',selected:true,...extra})
 }
 for(const option of options){
  if(!option.tables?.length)add(await flatCostKey(option.id),option,'Package amount',option.label,'1','package',option.discount?.grossCents??option.cents)
  for(const [ti,table] of (option.tables??[]).entries())for(const [li,line] of table.lines.entries())add(await tableCostKey(option.id,ti,li,table.name,line),option,table.name,line.name,String(line.quantity),line.unit,line.lineTotalCents,{tableIndex:ti,lineIndex:li,installments:line.recurrence?.term??1})
  for(const item of option.optionalItems??[]){const selected=accepted?.option_id===option.id?acceptedItems.find((i:any)=>i.id===item.id):null,quantity=selected?.quantity??item.quantity;add(await optionalCostKey(option.id,item.id,item.label),option,selected?'Selected optional items':'Optional items (not selected)',item.label,String(quantity),'each',item.unitCents*quantity*(item.recurrence?.term??1),{installments:item.recurrence?.term??1,kind:'optional',selected:Boolean(selected),itemId:item.id})}
  if(option.discount){const rows=lines.filter(l=>l.optionId===option.id),active=rows.filter(l=>l.selected),gross=active.map(l=>l.revenueCents),net=discountedCents(gross.reduce((n,v)=>n+v,0),option.discount.bps)-(option.discount.fixedCents??0),allocated=allocateNet(gross,net);for(const [i,line] of active.entries())line.revenueCents=allocated[i];for(const line of rows){if(!line.selected)line.revenueCents=discountedCents(line.revenueCents,option.discount.bps);line.marginCents=line.costCents===null?null:line.revenueCents-line.costCents;line.marginBps=line.marginCents===null?null:marginRate(BigInt(line.marginCents),line.revenueCents)}}
  // VAT or GST inside an entered price is owed to the tax office, so it is never margin.
  if(isCompanyTax(option.tax)&&option.tax.pricesIncludeTax&&option.tax.charge==='lines'){
   const priced=[...(option.tables?.length?option.tables.flatMap((t:any)=>t.lines):[option]),...(option.optionalItems??[])]
   for(const [i,line] of lines.filter(l=>l.optionId===option.id).entries()){line.revenueCents=revenueBeforeTax(option.tax,priced[i],line.revenueCents);line.marginCents=line.costCents===null?null:line.revenueCents-line.costCents;line.marginBps=line.marginCents===null?null:marginRate(BigInt(line.marginCents),line.revenueCents)}
  }
 }
 const packages=options.map((o:any)=>{const rows=lines.filter(l=>l.optionId===o.id&&l.selected),revenue=rows.reduce((n,l)=>n+l.revenueCents,0),known=rows.length>0&&rows.every(l=>l.costCents!==null),cost=known?rows.reduce((n,l)=>n+BigInt(l.costCents),0n):null,margin=cost===null?null:BigInt(revenue)-cost;return{id:o.id,label:o.label,revenueCents:revenue,costCents:cost===null?null:exactInteger(cost),marginCents:margin===null?null:exactInteger(margin),marginBps:margin===null?null:marginRate(margin,revenue)}})
 const defaultOptionId=accepted?.option_id??options[0]?.id
 return {lines,packages,defaultOptionId,total:packages.find((p:any)=>p.id===defaultOptionId)}
}

export async function saveCost(env:Bindings,a:Actor,p:Record<string,unknown>,revise:(fields:Record<string,unknown>,patch:CostPatch[])=>Promise<unknown>){
 need(costReaders.includes(a.role),'Your role cannot read or change internal costs',403)
 const original=await permitted(env.DB,a,p.id,'edit');exact(original,p)
 const row=negotiatedView(original,await pendingNegotiation(env.DB,original.id))
 need(['draft','approved'].includes(row.status),'Change costs on an unsent draft or negotiated revision',409)
 const detail=await internalPricing(env.DB,row,a),line=detail?.lines.find(l=>l.key===p.lineKey)
 need(line,'Choose a current pricing line')
 const written=String(p.unitCost??'');need(/^\d{1,8}(\.\d{1,2})?$/.test(written),'Enter a nonnegative unit cost with at most two decimal places')
 const cents=Math.round(Number(written)*100);need(cents<=1000000000,'Unit cost must not exceed $10,000,000')
 const publicOffer=snapshot(row)
 return revise({id:row.id,version:original.version,clientId:row.client_id,title:row.title,scope:row.scope,terms:row.terms??'',sectionConditions:publicOffer.section_conditions??{},depositPercent:row.deposit_bps/100,packages:editablePackages(publicOffer.options),pricingTables:pricingInput(publicOffer.options)},[{key:line.key,cents}])
}

/** A separately authorized internal PDF; public offer PDFs never call this renderer. */
export async function internalPricingPdf(env:Bindings,a:Actor,query:URLSearchParams){
 need(costReaders.includes(a.role),'Your role cannot export internal pricing',403)
 const original=await permitted(env.DB,a,query.get('id')),row=negotiatedView(original,await pendingNegotiation(env.DB,original.id))
 need(Number(query.get('revision'))===row.revision,'This revision changed. Reload before exporting.',409)
 const detail=await internalPricing(env.DB,row,a);need(detail,'This proposal has no pricing-table lines',409)
 const pdf=await PdfText.create(row.revision,await pdfFonts(env)),money=(n:number|string)=>costMoney(n,row.currency)
 pdf.document.setTitle('Internal pricing: '+row.title);pdf.document.setSubject('Internal use only')
 pdf.text('Internal pricing — firm use only',20);pdf.text(row.title,16);pdf.text('Revision '+row.revision)
 for(const line of detail.lines){pdf.heading(line.option+' / '+line.table+' / '+line.name);pdf.text('Revenue: '+money(line.revenueCents));pdf.text(line.costCents===null?'Cost and margin not recorded':`Internal cost: ${money(line.costCents)}; margin: ${money(line.marginCents)}${line.marginBps===null?'':` (${costPercent(line.marginBps)})`}`)}
 for(const option of detail.packages){pdf.heading('Package total: '+option.label);pdf.text('Revenue: '+money(option.revenueCents));pdf.text(option.costCents===null?'Total cost and margin not recorded':'Total cost: '+money(option.costCents)+'; total margin: '+money(option.marginCents!))}
 return new Response(new Uint8Array(await pdf.document.save()).buffer,{headers:{'content-type':'application/pdf','content-disposition':'attachment; filename="internal-pricing.pdf"','cache-control':'no-store','x-content-type-options':'nosniff'}})
}

interface DeliveryJob {
 reference:string
 planned_hour_units:number
 actual_hour_units:number
 actual_cost_cents:number
}
interface DeliverySettings {
 margin_floor_bps:number|null
 version:number
}
interface DeliveryCapacity {
 week_of:string
 available_hour_units:number
}
interface DeliveryOption {
 id:string
 label:string
 cents:number
 discount?:{grossCents:number;bps:number;fixedCents?:number}
 tables?:PriceTable[]
 tax?:TaxSnapshot
 taxable?:boolean
 taxCode?:string
}

const maximumPriceCents=1000000000
const forecastWeeks=12
const hourUnits=(value:unknown,label:string,max:number)=>{
 const input=String(value??'').trim()
 need(/^\d{1,5}(\.\d{1,2})?$/.test(input),'Enter '+label+' with up to two decimal places')
 const units=Math.round(Number(input)*100)
 need(units<=max*100,'Enter '+label+' up to '+max+' hours')
 return units
}
const weekOf=(value:unknown)=>{
 const date=String(value??''),parsed=new Date(date+'T00:00:00Z')
 need(/^\d{4}-\d{2}-\d{2}$/.test(date)&&date>='0100-01-01'&&date<='9998-01-01'&&
  parsed.getUTCDay()===1&&parsed.toISOString().slice(0,10)===date,'Choose a Monday for the week start')
 return date
}
const ceilDivide=(n:bigint,d:bigint)=>(n+d-1n)/d

export async function recordDeliveryEvidence(db:D1Database,a:Actor,name:string,p:Record<string,unknown>,at:number){
 need(a.role==='owner','Only the owner records delivery evidence',403)
 let write:D1PreparedStatement
 if(name==='pricing.delivery.floor'){
  need(String(p.marginFloor??'').trim(),'Enter the company margin floor')
  write=db.prepare('UPDATE p_delivery_review_settings SET margin_floor_bps=? WHERE singleton=1')
   .bind(percentBps(p.marginFloor,'the company margin floor',9999))
 }else if(name==='pricing.delivery.job'){
  const currency=String(p.currency??''),reference=text(p.reference,'a job reference',160),jobType=text(p.jobType,'a job type',100)
  need(['USD','AUD'].includes(currency),'Choose USD or AUD')
  const planned=hourUnits(p.plannedHours,'planned hours',12000),actual=hourUnits(p.actualHours,'actual hours',12000)
  need(planned>0&&actual>0,'Planned and actual hours must both be positive')
  write=db.prepare(`INSERT INTO p_delivery_review_jobs(currency,reference,job_type,planned_hour_units,actual_hour_units,actual_cost_cents,updated_at)
   VALUES(?,?,?,?,?,?,?) ON CONFLICT(currency,reference) DO UPDATE SET job_type=excluded.job_type,
   planned_hour_units=excluded.planned_hour_units,actual_hour_units=excluded.actual_hour_units,
   actual_cost_cents=excluded.actual_cost_cents,updated_at=excluded.updated_at`)
   .bind(currency,reference,jobType.toLowerCase(),planned,actual,/^0(?:\.0{1,2})?$/.test(String(p.actualCost).trim())?0:dollars(p.actualCost),at)
 }else{
  write=db.prepare(`INSERT INTO p_delivery_review_capacity(week_of,available_hour_units) VALUES(?,?)
   ON CONFLICT(week_of) DO UPDATE SET available_hour_units=excluded.available_hour_units`)
   .bind(weekOf(p.weekOf),hourUnits(p.availableHours,'available staffing hours',12000))
 }
 const update=db.prepare(`INSERT INTO p_delivery_review_settings(singleton,version) VALUES(1,1)
  ON CONFLICT(singleton) DO UPDATE SET version=version+1`)
 await commit(db,a,[update,write],true)
 return {saved:true}
}

async function deliveryDraft(db:D1Database,a:Actor,id:unknown){
 need(a.role==='owner','Only the owner reviews delivery feasibility',403)
 const original=await permitted(db,a,id,'edit'),row=negotiatedView(original,await pendingNegotiation(db,original.id))
 need(['draft','approved'].includes(row.status),'Review delivery on an unsent draft or negotiated revision',409)
 return {original,row}
}

const deliveryBlockId=async(optionId:string)=>'delivery-start-'+(await hash(optionId)).slice(0,24)
const deliveryBlockTitle='Delivery start date'
const isDeliveryDateBlock=(block:ProposalBlock,optionId:string)=>
 block.type==='text'&&block.condition===optionId&&block.title===deliveryBlockTitle&&/^\d{4}-\d{2}-\d{2}$/.test(block.text)
function withDeliveryDate(document:ProposalDocument,optionId:string,id:string,date:string){
 const existing=document.blocks.find(block=>block.id===id)
 if(existing&&!isDeliveryDateBlock(existing,optionId))return null
 const block:ProposalBlock={id,type:'text',title:deliveryBlockTitle,text:date,condition:optionId}
 const blocks=existing?document.blocks.map(current=>current===existing?block:current):[...document.blocks,block]
 try{return proposalDocument({...document,blocks})}catch(error){
  if((error as {status?:number}).status===400)return null
  throw error
 }
}
const settingsQuery=(db:D1Database)=>db.prepare('SELECT margin_floor_bps,version FROM p_delivery_review_settings WHERE singleton=1')
export async function deliveryReviewContext(db:D1Database,currency:string,options:{id:string}[],document:ProposalDocument){
 const [settings,types,starts]=await Promise.all([
  settingsQuery(db).first<DeliverySettings>(),
  db.prepare('SELECT DISTINCT job_type FROM p_delivery_review_jobs WHERE currency=? ORDER BY job_type LIMIT 100').bind(currency).all<{job_type:string}>(),
  Promise.all(options.map(async ({id})=>{
   const key=await deliveryBlockId(id)
   return [id,document.blocks.find(b=>b.id===key&&isDeliveryDateBlock(b,id))?.text??''] as const
  })),
 ])
 return {marginFloorBps:settings?.margin_floor_bps??null,jobTypes:types.results.map(r=>r.job_type),draftStarts:Object.fromEntries(starts)}
}

/** What the company keeps of a package's price: without the VAT or GST an entered price already contains. */
const revenueOf=(option:DeliveryOption):number=>isCompanyTax(option.tax)?selectionTax(option,[],option.cents).subtotalCents:option.cents
function proposedPrice(option:DeliveryOption,minimumCents:number){
 // The minimum is before tax. A price that includes tax is raised by a person in the editor.
 if(isCompanyTax(option.tax)&&option.tax.pricesIncludeTax&&option.tax.charge==='lines')return null
 const originalGross=option.discount?.grossCents??option.cents
 const discount=option.discount?.bps??0,fixed=option.discount?.fixedCents??0
 const net=(gross:number)=>discountedCents(gross,discount)-fixed
 const tax=(line:{taxable?:boolean;taxCode?:string})=>JSON.stringify([Boolean(line.taxable),line.taxCode??''])
 const first=option.tables?.[0]?.lines[0]
 // A single adjustment line needs an unambiguous tax treatment.
 if(net(maximumPriceCents)<minimumCents ||
  first&&option.tables?.some(table=>table.lines.some(line=>tax(line)!==tax(first))))return null
 let low=originalGross+1,high=maximumPriceCents
 while(low<high){
  const middle=Math.floor((low+high)/2)
  if(net(middle)>=minimumCents)high=middle
  else low=middle+1
 }
 const netCents=net(low)
 // The mixed-tax case is left for an explicit line edit above. For uniform
 // treatment, the taxable base is either the full adjusted package or zero.
 const taxable=first?first.taxable:option.taxable
 const taxCents=taxable?(selectionTax({tax:option.tax,cents:netCents,taxable:true,taxCode:first?first.taxCode:option.taxCode},[],netCents)?.taxCents??0):0
 if(netCents+taxCents>maximumPriceCents)return null
 return {grossCents:low,netCents,increaseCents:low-originalGross}
}

export async function reviewDelivery(db:D1Database,a:Actor,p:Record<string,unknown>){
 const {original,row}=await deliveryDraft(db,a,p.id)
 return calculateDeliveryReview(db,original,row,p)
}

async function calculateDeliveryReview(db:D1Database,original:any,row:any,p:Record<string,unknown>){
 const offer=snapshot(row),document=documentOf(row)
 const option=(offer.options as DeliveryOption[]).find(o=>o.id===p.optionId)
 need(option,'Choose a current package')
 const jobType=text(p.jobType,'a job type',100).toLowerCase(),startDate=weekOf(p.startDate)
 const rawHours=String(p.weeklyHours??'').split(',')
 need(rawHours.length<=forecastWeeks,'Enter up to '+forecastWeeks+' weeks of planned hours')
 const plannedHours=rawHours.map(value=>hourUnits(value,'weekly planned hours',1000))
 const totalHours=plannedHours.reduce((sum,hours)=>sum+hours,0)
 need(totalHours>0,'Enter positive planned hours for at least one week')
 const contingencyBps=percentBps(p.contingency,'a cost contingency')
 const [settingRows,jobRows,capacityRows]=await db.batch([
  settingsQuery(db),
  db.prepare(`SELECT reference,planned_hour_units,actual_hour_units,actual_cost_cents
   FROM p_delivery_review_jobs WHERE currency=? AND job_type=? ORDER BY updated_at DESC,reference LIMIT 50`).bind(row.currency,jobType),
  db.prepare('SELECT week_of,available_hour_units FROM p_delivery_review_capacity WHERE week_of BETWEEN ? AND ?')
   .bind(startDate,addDays(startDate,(forecastWeeks+plannedHours.length-1)*7)),
 ])
 const settings=settingRows.results[0] as unknown as DeliverySettings|undefined
 const jobs=jobRows.results as unknown as DeliveryJob[]
 const floor=settings?.margin_floor_bps??null,deliveryVersion=settings?.version??0
 const revenueCents=revenueOf(option)
 const base={id:row.id,version:Number(original.version),revision:Number(row.revision),optionId:option.id,label:option.label,
  currency:row.currency as string,revenueCents,jobType,startDate,plannedHours,contingencyBps,marginFloorBps:floor}
 if(!jobs.length)return {...base,estimate:null}

 // Each job is scaled to the draft's planned hours. Cost includes the recorded job's labor and expenses.
 const expectedCosts=jobs.map(job=>ceilDivide(BigInt(totalHours)*BigInt(job.actual_cost_cents),BigInt(job.planned_hour_units)))
 const lowCost=expectedCosts.reduce((low,cost)=>cost<low?cost:low)
 const highCost=ceilDivide(expectedCosts.reduce((high,cost)=>cost>high?cost:high)*BigInt(10000+contingencyBps),10000n)
 const expectedHours=jobs.map(job=>Number(ceilDivide(BigInt(totalHours)*BigInt(job.actual_hour_units),BigInt(job.planned_hour_units))))
 const required=plannedHours.map(hours=>Math.max(...jobs.map(job=>Number(ceilDivide(BigInt(hours)*BigInt(job.actual_hour_units),BigInt(job.planned_hour_units))))))
 const available=new Map((capacityRows.results as DeliveryCapacity[]).map(r=>[r.week_of,r.available_hour_units]))
 const staffing=(date:string)=>required.map((hours,i)=>{
  const week=addDays(date,i*7),free=available.get(week)??null
  const status=hours===0?'available':free===null?'unknown':hours>free?'conflict':'available'
  return {week,required:hours,available:free,status,utilizationBps:free?Math.round(hours*10000/free):null}
 })
 const weeks=staffing(startDate)
 const blockId=await deliveryBlockId(option.id)
 const currentStart=document.blocks.find(b=>b.id===blockId&&isDeliveryDateBlock(b,option.id))?.text
 const fits=(weeks:ReturnType<typeof staffing>)=>weeks.every(week=>week.status==='available')
 let suggestedDate=fits(weeks)&&currentStart!==startDate?startDate:null
 if(!fits(weeks)){
  for(let offset=1;offset<=forecastWeeks;offset++){
   const candidate=addDays(startDate,offset*7)
   if(fits(staffing(candidate))){if(candidate!==currentStart)suggestedDate=candidate;break}
  }
 }
 if(suggestedDate&&!withDeliveryDate(document,option.id,blockId,suggestedDate))suggestedDate=null

 const marginLow=marginRate(BigInt(revenueCents)-highCost,revenueCents),marginHigh=marginRate(BigInt(revenueCents)-lowCost,revenueCents)
 const minimum=floor===null?null:ceilDivide(highCost*10000n,BigInt(10000-floor))
 const minPriceCents=minimum!==null&&minimum>BigInt(revenueCents)?exactInteger(minimum):null
 const price=typeof minPriceCents==='number'?proposedPrice(option,minPriceCents):null
 const reviewId=await hash(JSON.stringify([base,deliveryVersion]))
 const estimate={reviewId,deliveryVersion,jobs,weeks,expectedHours,totalHours,marginLow,marginHigh,lowCost:Number(lowCost),
  highCost:Number(highCost),blendedCostCents:Number(ceilDivide(jobs.reduce((sum,j)=>sum+BigInt(j.actual_cost_cents)*100n,0n),jobs.reduce((sum,j)=>sum+BigInt(j.actual_hour_units),0n))),
  minPriceCents,price,currentStart:currentStart??null,suggestedDate,
  entireRangeBelowFloor:floor!==null&&lowCost*10000n>BigInt(revenueCents)*BigInt(10000-floor)}
 return {...base,estimate}
}

export async function applyDeliverySuggestion(db:D1Database,a:Actor,p:Record<string,unknown>,revise:(
 fields:Record<string,unknown>,patch:CostPatch[],guard:{sql:string;values:number[]}
)=>Promise<unknown>){
 const {original,row}=await deliveryDraft(db,a,p.id)
 exact(original,p)
 const review=await calculateDeliveryReview(db,original,row,p),estimate=review.estimate
 need(estimate&&p.reviewId===estimate.reviewId,'Delivery evidence or the draft changed. Review again before applying.',409)
 const fields=editableVariableFields(row),patch:CostPatch[]=[]
 if(p.change==='price'){
  need(estimate.price,'There is no applicable price suggestion. Review the package in the editor.',409)
  const selected=fields.packages.find(o=>o.id===review.optionId)!
  const table=fields.pricingTables.find(t=>t.optionId===review.optionId)
  if(table){
   const line={name:'Delivery adjustment',description:'',quantity:'1',unit:'project',
    unitPrice:(estimate.price.increaseCents/100).toFixed(2),group:'',...taxFlags(table.lines[0])}
   patch.push({key:await tableCostKey(review.optionId,0,table.lines.length,table.name,line),cents:0})
   table.lines.push(line)
  }else selected.price=(estimate.price.grossCents/100).toFixed(2)
 }else{
  need(p.change==='date'&&estimate.suggestedDate,'Choose an available delivery date suggestion',409)
  const document=withDeliveryDate(documentOf(row),review.optionId,await deliveryBlockId(review.optionId),estimate.suggestedDate)
  need(document,'The delivery date needs to be edited in the proposal document',409)
  fields.document=document
 }
 return revise({...fields,id:row.id,version:original.version},patch,{
  sql:'COALESCE((SELECT version FROM p_delivery_review_settings WHERE singleton=1),0)=?',values:[estimate.deliveryVersion],
 })
}
