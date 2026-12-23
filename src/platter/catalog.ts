import { recurrenceInput, catalogInterval } from './recurring'
import { workspaceCurrency } from './currency-setting'
import { companyTax, optionTax, taxFlags } from './taxes'
import { isCompanyTax } from './company-tax'
import { taxChoices } from './tax-summary'
import { currentTime } from './expiry-time'
import { costReaders, flatCostKey, tableCostKey, type CostPatch } from './internal-pricing'
import { permitted } from './permissions'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { editablePackages, pricingInput } from './pricing'
import { commit, dollars, exact, need, snapshot, text, type Actor } from './model'

interface CatalogItem {
 id:string; sku:string; name:string; description:string; unit:string; unit_cents:number; unit_cost_cents:number|null
 income_account:string; taxable:number; tax_code:string; default_recurrence:string; version:number
 source_id?:string; source_version?:number; bundle_components:string
}

export const catalogEditors=['owner','admin','manager']
export const catalogReaders=[...catalogEditors,'sales','content_editor','billing']
export type BundleComponent={sku:string;name:string;quantity:string}

export function bundleDescription(description:string,components:BundleComponent[]){
 return [description,...components.map(({sku,name,quantity})=>`${quantity} × ${name} (SKU: ${sku})`)].filter(Boolean).join('\n')
}

export const catalogPricingRows=async(db:D1Database)=>(await db.prepare('SELECT * FROM p_priced_catalog ORDER BY name,id').all<CatalogItem>()).results
export function catalogPriceLine(item:CatalogItem,quantity:unknown,term:unknown,startsOn:unknown){
 return {
  ...catalogLine(item,quantity),
  ...recurrenceInput({interval:item.default_recurrence,term,startsOn}),
 }
}
// Price lookup for a scoped integration, without costs, source IDs or accounts.
export async function agentCatalog(db:D1Database,a:Actor){
 need(a.role==='agent'&&a.scopes?.includes('catalog.read'),'Catalog read access required',403)
 const currency=await workspaceCurrency(db)
 const {results}=await db.prepare('SELECT sku,name,description,unit,unit_cents AS unitCents,default_recurrence AS recurrence,version FROM p_priced_catalog ORDER BY name,id').all()
 const {current}=await companyTax(db,await currentTime(db))
 return {currency,items:results,...(current?{tax:taxChoices(current)}:{})}
}
export async function catalogState(db:D1Database,a:Actor){
 if(!catalogReaders.includes(a.role))return []
 const rows=await catalogPricingRows(db)
 return rows.map(({unit_cost_cents,source_id,source_version,bundle_components,...row})=>({...row,...(bundle_components!=='[]'?{components:JSON.parse(bundle_components) as BundleComponent[]}:{}),...(a.role==='owner'?{source_id,source_version}:{}),...(costReaders.includes(a.role)?{unitCostCents:unit_cost_cents}:{})}))
}
export function catalogValues(p:Record<string,any>,old?:any,components:BundleComponent[]=[]){
 const sku=text(p.sku,'a SKU',100),name=text(p.name,'an item name'),unit=String(p.unit),description=String(p.description??''),unitCents=dollars(p.unitPrice,'a USD unit price')
 need(['hour','day','month','project','each'].includes(unit),'Choose a catalog unit: hour, day, month, project or each'+(p.unit?', not '+unit.slice(0,60):''));need(description.length<=2000,'Use at most 2000 description characters')
 const unitCostCents=p.unitCost===undefined?old?.unit_cost_cents??null:p.unitCost===''?null:/^0(?:\.0{1,2})?$/.test(String(p.unitCost).trim())?0:dollars(p.unitCost,'an internal unit cost')
 const flags=taxFlags({taxable:p.taxable??Boolean(old?.taxable),taxCode:p.taxCode??old?.tax_code??''})
 const incomeAccount=p.incomeAccount===undefined?old?.income_account??'':p.incomeAccount===''?'':text(p.incomeAccount,'an income account',100)
 const defaultRecurrence=catalogInterval(p.defaultRecurrence??old?.default_recurrence??'one-off')
 if(components.length){
  need(unit==='each'&&defaultRecurrence==='one-off','Catalog packages have one fixed, one-time charge')
  need(bundleDescription(description,components).length<=2000,'Use at most 2000 characters for the package description and its components')
 }
 return {sku,name,description,unit,unitCents,unitCostCents,defaultRecurrence,taxable:flags.taxable??false,taxCode:flags.taxCode??'',incomeAccount}
}
export async function saveCatalog(db:D1Database,a:Actor,p:Record<string,unknown>){
 need(catalogEditors.includes(a.role),'Only owner, admins and managers edit catalog items and prices',403)
 const id=p.id?text(p.id,'a catalog item'):crypto.randomUUID(),old=p.id?await db.prepare('SELECT * FROM p_priced_catalog WHERE id=?').bind(id).first<any>():null
 if(p.id)need(old,'Catalog item not found',404);if(old)exact(old,p)
 const item=catalogValues(p,old,old?JSON.parse(old.bundle_components):[]),at=Date.now()
 const values=[item.sku,item.name,item.description,item.unit,item.unitCents,item.unitCostCents,item.defaultRecurrence,item.taxable?1:0,item.taxCode,item.incomeAccount,a.id,at]
 await commit(db,a,[old?db.prepare('UPDATE p_priced_catalog SET sku=?,name=?,description=?,unit=?,unit_cents=?,unit_cost_cents=?,default_recurrence=?,taxable=?,tax_code=?,income_account=?,updated_by=?,updated_at=?,version=version+1 WHERE id=?').bind(...values,id):db.prepare('INSERT INTO p_priced_catalog(sku,name,description,unit,unit_cents,unit_cost_cents,default_recurrence,taxable,tax_code,income_account,updated_by,updated_at,id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(...values,id)],false,old?{sql:'EXISTS(SELECT 1 FROM p_priced_catalog WHERE id=? AND version=?)',values:[id,old.version]}:undefined)
 return{id,version:(old?.version??0)+1}
}
export function catalogLine(item:any,quantity:unknown) {
 return {catalogId:item.id,incomeAccount:item.income_account,...taxFlags({taxable:Boolean(item.taxable),taxCode:item.tax_code}),name:item.name,description:item.description,unit:item.unit,quantity:String(quantity??'1'),unitPrice:(item.unit_cents/100).toFixed(2)}
}
export async function catalogInsertion(db:D1Database,a:Actor,p:Record<string,unknown>){
 const original=await permitted(db,a,p.id,'edit');exact(original,p)
 const row=negotiatedView(original,await pendingNegotiation(db,original.id));need(['draft','approved'].includes(row.status),'Add catalog items to an unsent draft',409);need(row.currency===await workspaceCurrency(db),'Catalog prices are in the workspace currency and do not convert historical agreements',409)
 const item=await db.prepare('SELECT * FROM p_priced_catalog WHERE id=?').bind(text(p.catalogId,'a catalog item')).first<any>();need(item,'Catalog item not found',404);need(item.version===Number(p.catalogVersion),'Catalog item changed. Reload before choosing its price.',409)
 const publicOffer=snapshot(row),options=publicOffer.options,tables=pricingInput(options),offerTax=optionTax(options)
 if(isCompanyTax(offerTax)){const {current}=await companyTax(db,await currentTime(db));need(!current||current.pricesIncludeTax===offerTax.pricesIncludeTax,`Catalog prices ${current?.pricesIncludeTax?'include':'exclude'} ${offerTax.name}, and this offer’s prices do not match that. Add the line by hand with the right price.`,409)}
 const fields={id:row.id,version:original.version,clientId:row.client_id,title:row.title,scope:row.scope,terms:row.terms??'',sectionConditions:publicOffer.section_conditions??{},depositPercent:row.deposit_bps/100,packages:editablePackages(options),pricingTables:tables}
 const components=JSON.parse(item.bundle_components) as BundleComponent[]
 if(components.length){
  need(p.optionId===undefined&&(p.quantity===undefined||String(p.quantity)==='1')&&!p.term&&!p.startsOn,'Add this bundle as a separate package with its reviewed quantities')
  const optionId=crypto.randomUUID(),tableName='Package contents',line={...catalogLine(item,1),description:bundleDescription(item.description,components)}
  tables.push({optionId,name:tableName,lines:[line]})
  const key=await tableCostKey(optionId,0,0,tableName,line)
  return {fields:{...fields,packages:editablePackages([...options,{id:optionId,label:item.name,cents:item.unit_cents}])},costs:item.unit_cost_cents===null?[]:[{key,cents:item.unit_cost_cents}]}
 }
 const option=options.find((o:any)=>o.id===p.optionId);need(option,'Choose a package')
 const existing=option.tables??[],line=catalogPriceLine(item,p.quantity,p.term,p.startsOn),baseline=existing.length?[]:[{name:'Original package amount',description:'',unit:'project',quantity:'1',unitPrice:((option.discount?.grossCents??option.cents)/100).toFixed(2)}],tableName='Catalog items'
 tables.push({optionId:option.id,name:tableName,lines:[...baseline,line]})
 const costs:CostPatch[]=item.unit_cost_cents===null?[]:[{key:await tableCostKey(option.id,existing.length,baseline.length,tableName,line),cents:item.unit_cost_cents}]
 if(baseline.length){const oldCost=await db.prepare('SELECT unit_cost_cents FROM p_internal_costs WHERE proposal_id=? AND revision=? AND line_key=?').bind(row.id,row.revision,await flatCostKey(option.id)).first<any>();if(oldCost)costs.push({key:await tableCostKey(option.id,0,0,tableName,baseline[0]),cents:oldCost.unit_cost_cents})}
 return {fields,costs}
}
