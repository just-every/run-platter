import { catalogPriceLine, catalogPricingRows } from './catalog'
import { tableCostKey } from './internal-pricing'
import { need, text } from './model'

export interface DiscoveryNote {
 timestamp:string
 kind:'requirement'|'optional'|'assumption'|'exclusion'
 text:string
 unmatched?:string
}

const catalogKey=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim()
const simpleRequest=/^(?:[\p{L}\p{M}][\p{L}\p{M} .'’-]{0,59}:\s*)?(?:we (?:need|want)|(?:please )?(?:add|include|quote))\s+(?:(?:a|an|the)\s+)?(.+)$/iu

export async function discoveryDraft(db:D1Database,input:unknown){
 const notes=text(input,'timestamped discovery notes',10000).split(/\r?\n/).map(line=>line.trim()).filter(Boolean)
 const sources:DiscoveryNote[]=notes.map((line,index)=>{
  const timestamp=/^(?:\[([0-9]{1,3}:[0-5][0-9](?::[0-5][0-9])?)\]|([0-9]{1,3}:[0-5][0-9](?::[0-5][0-9])?))\s+(.+)$/u.exec(line)
  need(timestamp,'Start note '+(index+1)+' with a timestamp such as [04:12], followed by its text')
  const content=timestamp[3].trim(),tag=/^(requirement|optional|assumption|exclusion):\s*/i.exec(content)
  const body=content.slice(tag?.[0].length??0).trim()
  need(body,'Write the text for note '+(index+1))
  return {timestamp:timestamp[1]??timestamp[2],kind:(tag?.[1].toLowerCase()??'requirement') as DiscoveryNote['kind'],text:body}
 })
 const catalog=await catalogPricingRows(db)
 need(catalog.length,'Add a priced item to the company catalog before drafting from notes')
 const entries=catalog.map(item=>({item,sku:catalogKey(item.sku),name:catalogKey(item.name)}))
 const lookup=(value:string)=>{
  const key=catalogKey(value)
  const bySku=entries.filter(entry=>entry.sku===key)
  return bySku.length ? bySku : entries.filter(entry=>entry.name===key)
 }
 const matches=sources.flatMap(note=>{
  if(note.kind==='assumption'||note.kind==='exclusion')return []
  const quantity=/^(\d+(?:\.\d{1,3})?)\s*[x×]\s+/i.exec(note.text)
  const schedule=/;\s*(\d+) installments? from (\d{4}-\d{2}-\d{2})\s*$/i.exec(note.text)
  const requested=note.text.slice(quantity?.[0].length??0,schedule?.index).trim()
  const exact=lookup(requested)
  // Price a single named item. A mention inside a longer request may carry
  // qualifications or additional work that the catalog line would drop.
  const itemName=(simpleRequest.exec(requested)?.[1]??requested).replace(/[.!?]+$/u,'')
  const candidates=exact.length?exact:lookup(itemName)
  if(candidates.length!==1){
   note.unmatched=candidates.length?'Several catalog items match. Specify one SKU.':'No matching catalog item.'
   return []
  }
  const {item}=candidates[0]
  if(item.default_recurrence!=='one-off'&&!schedule){
   note.unmatched='Recurring catalog item needs an installment count and start date.'
   return []
  }
  if(item.default_recurrence==='one-off'&&schedule){
   note.unmatched='Catalog item has a one-off price.'
   return []
  }
  const line=catalogPriceLine(item,quantity?.[1],schedule?.[1],schedule?.[2])
  const citation='Discovery notes ['+note.timestamp+']'
  line.description=line.description ? citation+'\n'+line.description.slice(0,2000-citation.length-1) : citation
  return [{note,item,line}]
 })
 const required=matches.filter(match=>match.note.kind==='requirement')
 need(required.length,'Include at least one required line that matches an item name or SKU in your catalog')
 const packages=[{id:'one',label:'Core scope'},{id:'two',label:'Expanded scope'}]
 const tableName='Catalog items'
 const selections=[required,matches]
 const pricingTables=packages.map(({id},index)=>({optionId:id,name:tableName,lines:selections[index].map(match=>match.line)}))
 const labels={requirement:'Requirement',optional:'Expanded package only',assumption:'Assumption',exclusion:'Exclusion'}
 const matchedNames=new Map(matches.map(({note,item})=>[note,item.name]))
 const scope=sources.filter(note=>!note.unmatched).map(note=>
  '['+note.timestamp+'] '+labels[note.kind]+': '+(matchedNames.get(note)??note.text)
 ).join('\n')
 const costs=await Promise.all(packages.flatMap(({id},index)=>selections[index].flatMap(({item,line},lineIndex)=>
  item.unit_cost_cents===null?[]:[tableCostKey(id,0,lineIndex,tableName,line).then(key=>({key,cents:item.unit_cost_cents!}))]
 )))
 const versions=Object.fromEntries(matches.map(({item})=>[item.id,item.version]))
 const catalogGuard={
  sql:'NOT EXISTS(SELECT 1 FROM json_each(?) chosen LEFT JOIN p_priced_catalog c ON c.id=chosen.key WHERE c.version IS NOT chosen.value)',
  values:[JSON.stringify(versions)],
 }
 return {sources,fields:{scope,packages,pricingTables},costs,catalogGuard}
}
