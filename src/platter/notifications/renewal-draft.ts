import { copyAttachments } from '../attachments'
import { allocateNet } from '../discounts'
import { documentOf } from '../documents/blocks'
import { copyDocumentMedia } from '../documents/media'
import { newDraftWrites } from '../draft'
import { addDays } from '../expiry-time'
import { flatCostKey, optionalCostKey, tableCostKey } from '../internal-pricing'
import { need, type Actor } from '../model'
import { pricedOptions, type PriceLine } from '../pricing'
import { occurrence } from '../recurring'
import { offerSelection } from '../selection'
import { taxFlags } from '../taxes'
import { copyDefaults } from '../workspace'
import { copyNotices } from './settings'

type AcceptedLine = Omit<PriceLine,'unitPrice'>
type Increase = { increase_bps:number; increase_cents:number }

// Represent the exact agreed term price with ordinary editable pricing lines.
// If it does not divide evenly by the quantity and installments, credit the rounding difference.
function renewLine(line:AcceptedLine,total:number){
 const recurrence=line.recurrence?{...line.recurrence,startsOn:occurrence(line.recurrence,line.recurrence.term)}:undefined
 const term=BigInt(recurrence?.term??1),perInstallment=(BigInt(total)+term-1n)/term
 const [whole,fraction='']=line.quantity.split('.')
 const mills=BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0'))
 const unitCents=perInstallment===0n?1n:(perInstallment*1000n-500n+mills-1n)/mills
 const gross=(mills*unitCents+500n)/1000n*term
 return {
  name:line.name,description:line.description,quantity:line.quantity,unit:line.unit,group:line.group,
  incomeAccount:line.incomeAccount,catalogId:line.catalogId,taxable:line.taxable,taxCode:line.taxCode,recurrence,
  unitPrice:(Number(unitCents)/100).toFixed(2),discountAmount:(Number(gross-BigInt(total))/100).toFixed(2),
 }
}

export function renewalDraftContent(frozen:any,settings:Increase){
 const {selection}=frozen,offered=frozen.options.find((o:any)=>o.id===selection.optionId)
 const document=documentOf(frozen)
 need(!document.fixedPdf,'Prepare a new offer for an agreement with fixed PDF pages.')
 const tables:{name:string;lines:AcceptedLine[]}[]=offered.tables?.length?offered.tables.slice():[
  {name:'Package amount',lines:[{...taxFlags(offered),name:offered.label,description:'',quantity:'1',unit:'package',group:'',lineTotalCents:offered.discount?.grossCents??offered.cents}]},
 ]
 if(selection.items.length)tables.push({name:'Accepted add-ons',lines:selection.items.map((item:any)=>({
  ...taxFlags(item),name:item.label,description:'',quantity:String(item.quantity),unit:'each',group:'',lineTotalCents:item.totalCents,recurrence:item.recurrence,
 }))})
 const lines=tables.flatMap(t=>t.lines)
 const accepted=allocateNet(lines.map(l=>l.lineTotalCents),selection.tax?.subtotalCents??selection.totalCents)
 const recurring=accepted.map((cents,i)=>lines[i].recurrence?cents:0)
 const base=recurring.reduce((sum,cents)=>sum+cents,0)
 const increase=settings.increase_cents+Number((BigInt(base)*BigInt(settings.increase_bps)+5000n)/10000n)
 need(!increase||base,'A price increase needs a positive accepted recurring fee.')
 const increases=allocateNet(recurring,increase)
 let index=0
 const pricing=tables.map(table=>({optionId:offered.id,name:table.name,lines:table.lines.map(line=>{
  const i=index++
  return renewLine(line,accepted[i]+increases[i])
 })}))
 const options=pricedOptions([{id:offered.id,label:offered.label,cents:1,concealDiscount:true}],pricing)
 const dates=lines.flatMap(l=>l.recurrence?[l.recurrence]:[]).sort((a,b)=>a.startsOn.localeCompare(b.startsOn))
 const first=dates[0],shift=(Date.parse(occurrence(first,first.term))-Date.parse(first.startsOn))/86400000
 const payment_terms=frozen.payment_terms?{...frozen.payment_terms,milestones:frozen.payment_terms.milestones.map((m:any)=>m.date?{...m,date:addDays(m.date,shift)}:m)}:null
 offerSelection(options,frozen.deposit_bps,offered.id,[],{payment_terms})
 return {
  client_id:frozen.client_id,title:frozen.title.slice(0,190)+' (renewal)',scope:frozen.scope||offered.label,terms:frozen.terms??'',
  options,currency:frozen.currency,deposit_bps:frozen.deposit_bps,payment_terms,section_conditions:{},
  recipient_plan:frozen.recipient_plan??[],attachments:copyAttachments(frozen.attachments),client_locale:frozen.client_locale,
  document:{...document,blocks:document.blocks.filter(b=>b.type!=='pricing'||b.optionId===offered.id).map(({condition,...block})=>block)},
 }
}

export async function renewalDraftWrites(db:D1Database,owner:Actor,source:{id:string;revision:number},frozen:any,settings:Increase,noticeDate:string,renewsOn:string,at:number){
 const id=crypto.randomUUID(),row={...renewalDraftContent(frozen,settings),id}
 const [option]=row.options
 const acceptedOption=frozen.options.find((o:any)=>o.id===option.id)
 const baseTables=acceptedOption.tables?.length??0
 const costKeys=await Promise.all(option.tables!.flatMap((table,ti)=>table.lines.map(async (line,li)=>{
  const to=await tableCostKey(option.id,ti,li,table.name,line)
  if(ti<baseTables)return {from:to,to}
  if(!baseTables&&ti===0)return {from:await flatCostKey(option.id),to}
  const item=frozen.selection.items[li]
  return {from:await optionalCostKey(option.id,item.id,item.label),to}
 })))
 const costs=db.prepare(`INSERT INTO p_internal_costs(proposal_id,revision,line_key,unit_cost_cents)
  SELECT ?,1,json_extract(keys.value,'$.to'),c.unit_cost_cents FROM p_internal_costs c
  JOIN json_each(?) keys ON c.line_key=json_extract(keys.value,'$.from') WHERE c.proposal_id=? AND c.revision=?`)
  .bind(id,JSON.stringify(costKeys),source.id,source.revision)
 return [
  ...newDraftWrites(db,owner,row,at),
  db.prepare('INSERT INTO p_renewal_drafts(source_id,source_revision,draft_id,notice_date,renews_on) VALUES(?,?,?,?,?)').bind(source.id,source.revision,id,noticeDate,renewsOn),
  copyDocumentMedia(db,source.id,id,row.document),costs,copyDefaults(db,source.id,id),...copyNotices(db,source.id,id),
  db.prepare('INSERT INTO p_proposal_filing(proposal_id,folder_id) SELECT ?,folder_id FROM p_proposal_filing WHERE proposal_id=?').bind(id,source.id),
  db.prepare('INSERT INTO p_template_sources(proposal_id,template_id,template_version) SELECT ?,template_id,template_version FROM p_template_sources WHERE proposal_id=?').bind(id,source.id),
  ...(row.client_locale?[db.prepare('INSERT INTO p_client_locales(proposal_id,locale) VALUES(?,?)').bind(id,row.client_locale)]:[]),
  db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),owner.id,owner.role,'proposal.renewal.prepare',id,at),
 ]
}
