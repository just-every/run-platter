import { catalogValues, type BundleComponent } from './catalog'
import { workspaceCurrency } from './currency-setting'
import { commit, hash, need, text, type Actor } from './model'
import { businessDestination } from './movein/business-model'
import { readAmount, signFits } from './movein/amounts'

type CatalogSource={id:string;version:number;data_json:string}
type SourceComponent={catalog_id:string;sku:string;quantity:string}
const sourceRows=async(db:D1Database,ids:string[])=>(await db.prepare('SELECT id,version,data_json FROM p_catalog_items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id').bind(JSON.stringify(ids)).all<CatalogSource>()).results

function exactCentAmount(value:unknown,allowZero=false){
 const decimal=/^\+?(\d+)(?:\.(\d+))?$/.exec(String(value??'').trim())
 if(!decimal)return ''
 const whole=decimal[1].replace(/^0+(?=\d)/,'')
 const fraction=(decimal[2]??'').replace(/0+$/,'')
 if(whole.length>8||fraction.length>2)return ''
 const cents=Number(whole)*100+Number(fraction.padEnd(2,'0'))
 if(cents>1000000000||(!allowZero&&cents===0))return ''
 return fraction?whole+'.'+fraction:whole
}

// PandaDoc writes a formatted description as HTML. Buyers would read the tags.
const plainText=(text:unknown)=>typeof text==='string'&&/<\/?[a-z][^>]*>/i.test(text)?text.replace(/<(br|\/p|\/li|\/div)[^>]*>/gi,'\n').replace(/<[^>]*>/g,'').replace(/&nbsp;/g,' ').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,'&').replace(/[ \t]+/g,' ').replace(/ ?\n ?/g,'\n').trim():text

/** A price list needs a SKU on every line. A file without one gets it from the item's own name. */
export const recordSku=(record:any)=>String(record.sku??'').trim()||String(record.name??'').normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase().replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'').slice(0,100)
// Another product may write 1,200.00. A price that can be read two ways stays as written and is refused below.
const writtenPrice=(price:unknown,currency:string)=>{const read=/^\d+(\.\d+)?$/.test(String(price))?null:readAmount(String(price??''));return read&&signFits(read.sign,currency)?read.amount:price}

/** What one imported record would sell for here. Refuses, with the reason, what has no exact price in this workspace. */
export function pricedRecord(record:any,componentsById:Map<string,any>,workspace:string,unit:string|undefined,packagePrice:string,reviewedUnit?:string){
 const bundle=record.package===true
 need(!record.currency||String(record.currency).toUpperCase()===workspace,'Only imported prices in the workspace currency ('+workspace+') can be promoted',409)
 need(!record.price_type||['amount','fixed'].includes(record.price_type.toLowerCase()),'Only fixed imported prices can be promoted',409)
 need(!record.min_price&&!record.max_price&&!record.billing_mode,'Variable or provider billing needs explicit native pricing',409)
 const interval=String(record.billing_frequency||'one-off').trim().toLowerCase()
 let components:BundleComponent[]=[],unitPrice=writtenPrice(record.price,workspace)
 if(bundle){
  need(['one-off','one-time'].includes(interval),'Catalog packages must have one-time pricing',409)
  need(record.bundle_components?.length,'A catalog package must have resolved SKU components',409)
  components=record.bundle_components.map(({catalog_id,sku,quantity}:SourceComponent)=>{
   const component=componentsById.get(catalog_id)
   need(component?.sku===sku,`Bundle component ${sku} is unavailable. Review the catalog import.`,409)
   return {sku,name:component.name,quantity}
  })
  unitPrice=packagePrice||exactCentAmount(record.price)
  need(unitPrice,'Enter a reviewed '+workspace+' package price from 0.01 to 10,000,000 with at most two decimal places')
 }
 const item=catalogValues({name:record.name,sku:recordSku(record),description:plainText(record.description),unit:bundle?'each':reviewedUnit??(record.unit_name||unit),unitPrice,unitCost:bundle?exactCentAmount(record.cost,true):record.cost??'',defaultRecurrence:bundle?'one-off':interval,taxable:record.tax_exempt===false,taxCode:record.tax_code??'',incomeAccount:record.income_account??''},undefined,components)
 const bundleReview=bundle?{components,sourcePrice:record.price,retainedCost:item.unitCostCents===null?record.cost:undefined,retainedImages:record.images?.length??0}:null
 return {item,components,bundleReview,...(!bundle&&record.images?.length?{imagesLeft:record.images.length as number}:{})}
}

/** Promotion is a second, explicit review of native pricing, never an import side effect. */
export async function promoteCatalog(db:D1Database,a:Actor,p:Record<string,any>,apply:boolean){
 need(a.role==='owner','Only the owner promotes imported prices',403)
 const selected=p.itemIds??Object.keys(p).filter(k=>k.startsWith('promote:')&&p[k]==='yes').map(k=>k.slice(8))
 need(Array.isArray(selected)&&selected.length>0&&selected.length<=50&&new Set(selected).size===selected.length,'Select 1 to 50 distinct imported items')
 const ids=selected.map(id=>text(id,'an imported item')).sort()
 const sources=await sourceRows(db,ids)
 need(sources.length===ids.length,'Imported item no longer exists',409)
 const records=sources.map(source=>({source,record:JSON.parse(source.data_json)}))
 const componentIds=[...new Set(records.flatMap(({record})=>(record.bundle_components??[]).map((component:SourceComponent)=>component.catalog_id)))].filter(Boolean)
 const componentRows=componentIds.length?await sourceRows(db,componentIds):[]
 const componentsById=new Map(componentRows.map(source=>[source.id,JSON.parse(source.data_json)]))
 const workspace=await workspaceCurrency(db)
 const reviewed=records.map(({source,record})=>({source,...pricedRecord(record,componentsById,workspace,p.fallbackUnit,String(p['bundlePrice:'+source.id]??'').trim(),p.units?.[recordSku(record)])}))
 need(!await db.prepare('SELECT id FROM p_priced_catalog WHERE source_id IN (SELECT value FROM json_each(?)) OR sku COLLATE NOCASE IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids),JSON.stringify(reviewed.map(r=>r.item.sku))).first(),'This record or SKU already has a priced item',409)
 const fingerprint=await hash(JSON.stringify({owner:a.id,reviewed,componentRows}))
 if(!apply)return {kit:'Catalog promotion',fingerprint,items:reviewed.map(({source,item,bundleReview,imagesLeft})=>({sourceId:source.id,...item,...bundleReview,...(imagesLeft?{retainedImages:imagesLeft}:{})}))}
 need(p.fingerprint===fingerprint,'Imported records or pricing choices changed. Review promotion again.',409)
 const at=Date.now(),items=reviewed.map(review=>({id:crypto.randomUUID(),...review}))
 await commit(db,a,items.map(({id,source,item,components})=>db.prepare('INSERT INTO p_priced_catalog(id,sku,name,description,unit,unit_cents,unit_cost_cents,default_recurrence,taxable,tax_code,income_account,source_id,source_version,updated_by,updated_at,bundle_components) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,item.sku,item.name,item.description,item.unit,item.unitCents,item.unitCostCents,item.defaultRecurrence,item.taxable?1:0,item.taxCode,item.incomeAccount,source.id,source.version,a.id,at,JSON.stringify(components))),false,{
  sql:`NOT EXISTS(SELECT 1 FROM json_each(?) r LEFT JOIN p_catalog_items c ON c.id=json_extract(r.value,'$.id')
   WHERE c.id IS NULL OR c.version!=json_extract(r.value,'$.version') OR c.data_json!=json_extract(r.value,'$.data_json')
   OR EXISTS(SELECT 1 FROM ik_provenance p JOIN ik_jobs j ON j.id=p.job_id
    WHERE p.destination=? AND p.target_kind='catalog' AND p.target_id=c.id AND p.reversed=0 AND j.state!='completed'))`,
  values:[JSON.stringify([...sources,...componentRows]),businessDestination],
 })
 return {items:items.map(({id,source})=>({id,sourceId:source.id,version:1}))}
}
