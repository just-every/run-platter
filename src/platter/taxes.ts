import { allocateNet, percentBps } from './discounts'
import { calendarDate, localDate } from './expiry-time'
import { commit, need, text, type Actor } from './model'
import { companyEntries, companyEntryOn, companySelectionTax, companyTaxEntry, companyTaxFor, companyTaxLines, includedTaxNote, isCompanyTax, treatedOptions, treatments, untreatedOptions, type CompanyTax } from './company-tax'
import { installationZone } from './installation-zone'

export type TaxAddress = { line1:string; city:string; region:string; postalCode:string; country:'US'; county:string; districts:string[] }
export type TaxRate = { level:'state'|'county'|'city'|'district'|'country'; region:string; jurisdiction:string; startsOn:string; bps:number }
type TaxBasis = { method:'owner'; calculatedOn:string; settingsVersion:number; components:TaxRate[] }
/** US sales tax follows an address. A national rate follows only the firm's own country. */
export type OwnerTax = TaxBasis & ({ addressKind:'service'|'billing'; serviceAddress:TaxAddress; billingAddress:TaxAddress; country?:undefined } | { country:string; addressKind?:undefined })
export type TaxSnapshot = OwnerTax | CompanyTax
const parse=(value:any)=>{if(typeof value!=='string')return value;try{return JSON.parse(value)}catch{need(false,'Enter valid tax settings')}}
const key=(value:string)=>value.trim().toLowerCase()
export function taxFlags(input:any){
 // An offer keeps its tax snapshot under the same name; only a word is a line's treatment.
 if(typeof input.tax==='string'&&input.tax){need(treatments.includes(input.tax as any),`"${input.tax.slice(0,40)}" is not a tax treatment. Choose standard, reduced, zero or exempt.`);return {taxable:input.tax!=='exempt',taxCode:input.tax}}
 const raw=input.taxable??false
 need([true,false,'yes','no'].includes(raw),'Choose whether this item is taxable')
 const taxable=raw===true||raw==='yes',taxCode=input.taxCode?text(input.taxCode,'a tax code',80):''
 need(!taxable||taxCode,'Enter a tax code for each taxable item')
 return taxable||taxCode?{taxable,taxCode}:{}
}
function address(input:any):TaxAddress {
 need(input&&typeof input==='object'&&!Array.isArray(input),'Supply both service and billing addresses')
 need(input.country==='US','Only US tax addresses are supported')
 const region=text(input.region,'a two-letter state',2).toUpperCase();need(/^[A-Z]{2}$/.test(region),'Enter a two-letter state')
 let districts=input.districts??[];if(typeof districts==='string')districts=districts.split(',').map((s:string)=>s.trim()).filter(Boolean)
 need(Array.isArray(districts)&&districts.length<=20,'Enter the applicable special districts')
 districts=districts.map((s:any)=>text(s,'a special district',100));need(new Set(districts.map(key)).size===districts.length,'Enter each special district once')
 return {line1:text(input.line1,'a street address',200),city:text(input.city,'a city',100),region,postalCode:text(input.postalCode,'a ZIP code',10),country:'US',county:input.county?text(input.county,'a county',100):'',districts}
}
export async function taxSettings(db:D1Database){const row=await db.prepare('SELECT * FROM p_tax_settings WHERE singleton=1').first<any>();return {version:row?.version??0,rates:row?JSON.parse(row.rates) as TaxRate[]:[]}}
/** The company's own VAT or GST: what applies today, and every dated entry the owner saved. */
export async function companyTax(db:D1Database,at:number){
 const settings=await taxSettings(db),date=localDate(at,await installationZone(db))
 return {version:settings.version,date,current:companyEntryOn(settings.rates,date),entries:companyEntries(settings.rates)}
}
export async function saveCompanyTax(db:D1Database,a:Actor,p:Record<string,any>){
 need(a.role==='owner','Only the owner sets the company’s VAT or GST',403)
 const old=await taxSettings(db);need(Number(p.version)===old.version,'Tax settings changed. Reload before saving.',409)
 const remove=p.remove===true||p.remove==='yes',startsOn=calendarDate(p.startsOn),rates:any[]=old.rates.filter((r:any)=>!(r.level==='company'&&r.startsOn===startsOn))
 if(remove)need(rates.length<old.rates.length,'No VAT or GST setting starts on that date',404);else rates.push(companyTaxEntry(p))
 await commit(db,a,[db.prepare('INSERT INTO p_tax_settings(singleton,rates,version) VALUES(1,?,1) ON CONFLICT(singleton) DO UPDATE SET rates=excluded.rates,version=p_tax_settings.version+1').bind(JSON.stringify(rates))],false,{sql:'COALESCE((SELECT version FROM p_tax_settings WHERE singleton=1),0)=?',values:[old.version]})
 return {id:'company-tax',version:old.version+1}
}
/**
 * A new offer takes the company's current VAT or GST. A revision keeps what the offer said and reads today's rates.
 * Undefined leaves the offer as it is; null says the company no longer charges the tax this offer carried.
 */
export async function resolveCompanyTax(db:D1Database,a:Actor,input:any,prior:any,at:number):Promise<CompanyTax|null|undefined>{
 const asked=typeof input==='string'?parse(input):input;need(asked===undefined||asked&&typeof asked==='object'&&!Array.isArray(asked),'Give the offer’s tax as charge, reason and pricesIncludeTax')
 const {version,date,current}=await companyTax(db,at)
 if(!current){need(asked===undefined,'This company has no VAT or GST set up, so an offer cannot carry it. The owner sets it under Settings, VAT or GST.',409);return prior?null:undefined}
 return companyTaxFor(current,version,date,asked,prior,a.role==='owner')
}
/** Options copied from a template or another client's offer. Another client's no-tax reason never travels. */
export async function startingOptions(db:D1Database,a:Actor,options:any[],at:number,sameClient=false,request?:any){
 const prior=optionTax(options) as any
 if(prior&&prior.method!=='company')return sameClient?options:withoutTaxAddresses(options)
 const tax=options.length?await resolveCompanyTax(db,a,request,sameClient?prior:prior&&{pricesIncludeTax:prior.pricesIncludeTax},at):undefined
 const bare=options.map(({tax,...option})=>option)
 return tax?treatedOptions(bare,tax):tax===null?untreatedOptions(bare):bare
}
export async function saveTaxRate(db:D1Database,a:Actor,p:Record<string,any>){
 need(a.role==='owner','Only the owner configures tax rates',403)
 const old=await taxSettings(db);need(Number(p.version)===old.version,'Tax rates changed. Reload before saving.',409)
 const level=String(p.level) as TaxRate['level'];need(['state','county','city','district','country'].includes(level),'Choose a jurisdiction component')
 const national=level==='country',place=national?'a two-letter country':'a two-letter state'
 const region=text(p.region,place,2).toUpperCase();need(/^[A-Z]{2}$/.test(region),'Enter '+place)
 need(!national||region!=='US','US sales tax is set by state, county, city and district')
 const jurisdiction=level==='state'?region:text(p.jurisdiction,national?'the tax name, such as VAT or GST':'a jurisdiction',100),startsOn=calendarDate(p.startsOn),bps=percentBps(p.percent,'a tax rate')
 // A country has one rate from a date, whatever it is called.
 const rate={level,region,jurisdiction,startsOn,bps},rates=old.rates.filter(r=>!(r.level===level&&r.region===region&&(national||key(r.jurisdiction)===key(jurisdiction))&&r.startsOn===startsOn))
 rates.push(rate)
 await commit(db,a,[db.prepare('INSERT INTO p_tax_settings(singleton,rates,version) VALUES(1,?,1) ON CONFLICT(singleton) DO UPDATE SET rates=excluded.rates,version=p_tax_settings.version+1').bind(JSON.stringify(rates))],false,{sql:'COALESCE((SELECT version FROM p_tax_settings WHERE singleton=1),0)=?',values:[old.version]})
 return {id:'tax-rates',version:old.version+1}
}
/** A revision carries explicit owner-entered jurisdiction facts, never a geolocation guess. */
export async function resolveTax(db:D1Database,a:Actor,input:any,at:number):Promise<OwnerTax|undefined>{
 const p=parse(input),national=p&&typeof p==='object'&&!Array.isArray(p)&&p.method==='owner'&&Boolean(p.country)
 // The owner already decided a country's rate when saving it, so any editor may apply it.
 need(a.role==='owner'||national,'Only the owner selects tax addresses and methods',403)
 need(p&&typeof p==='object'&&!Array.isArray(p),'Choose a tax method')
 if(p.method==='none')return undefined
 need(p.method==='owner','Stripe Tax and AvaTax are not supported. Use owner-configured rates.',409)
 if(national){
  need(Object.keys(p).every(k=>['method','country'].includes(k)),'A national rate takes only a country. The owner sets the rate in Settings.')
  need(!(await companyTax(db,at)).current,'The company’s VAT or GST setting already states the tax on every new offer. Leave out method and country. For a client who is charged none, give tax charge "none" with a saved reason.',409)
  const country=text(p.country,'a two-letter country',2).toUpperCase(),calculatedOn=new Date(at).toISOString().slice(0,10),settings=await taxSettings(db)
  const rate=settings.rates.filter(r=>r.level==='country'&&r.region===country&&r.startsOn<=calculatedOn).sort((x,y)=>x.startsOn<y.startsOn?1:-1)[0]
  need(rate,'The owner has not saved a tax rate for '+country+' in Settings that applies today. Ask the owner. Do not work the tax out yourself.',409)
  return {method:'owner',country,calculatedOn,settingsVersion:settings.version,components:[rate]}
 }
 need(['service','billing'].includes(p.addressKind),'Choose the service or billing address for tax')
 const serviceAddress=address(p.serviceAddress),billingAddress=address(p.billingAddress),selected=p.addressKind==='service'?serviceAddress:billingAddress,calculatedOn=new Date(at).toISOString().slice(0,10),settings=await taxSettings(db),latest=new Map<string,TaxRate>()
 for(const r of settings.rates){
  const matches=r.region===selected.region&&(r.level==='state'||r.level==='city'&&key(r.jurisdiction)===key(selected.city)||r.level==='county'&&key(r.jurisdiction)===key(selected.county)||r.level==='district'&&selected.districts.some(d=>key(d)===key(r.jurisdiction)))
  if(!matches||r.startsOn>calculatedOn)continue
  const id=r.level+':'+key(r.jurisdiction),prior=latest.get(id);if(!prior||prior.startsOn<r.startsOn)latest.set(id,r)
 }
 const components=[...latest.values()];need(components.some(c=>c.level==='state'),'Configure an effective state rate, including an explicit zero rate, before quoting this address.',409)
 return {method:'owner',addressKind:p.addressKind,serviceAddress,billingAddress,calculatedOn,settingsVersion:settings.version,components}
}
export const optionTax=(options:any[]):TaxSnapshot|undefined=>options.find(o=>o.tax)?.tax
export function validateTaxOptions(options:any[],terms?:any){
 const tax=optionTax(options);if(!tax)return
 if(isCompanyTax(tax)){for(const option of options)need(packageTotal(option)<=1000000000,'Package total including '+tax.name+' must not exceed 10,000,000');return}
 need(!tax.country||options.every(o=>hasTaxable([o])),'Mark what is taxable in every package: taxable true and a taxCode, such as standard, on the package or its lines.',409)
 need(!terms?.retainer&&!options.some(o=>o.optionalItems?.some((i:any)=>i.recurrence)||o.tables?.some((t:any)=>t.lines.some((l:any)=>l.recurrence))),'Tax on recurring pricing or retainers is not supported. Use a one-off offer.',409)
 for(const option of options)need(option.cents+(selectionTax(option,[],option.cents)?.taxCents??0)<=1000000000,'Tax-inclusive package total must not exceed $10,000,000')
}
/** Allocate the package reduction across net lines and chosen extras before each jurisdiction rounds. */
export function selectionTax(option:any,items:any[],subtotalCents:number):any{
 if(!option.tax||option.tax.method==='company'&&!isCompanyTax(option.tax))return undefined
 const lines=(option.tables??[]).flatMap((t:any)=>t.lines),parts=[...(lines.length?lines.map((l:any)=>({label:l.name,cents:l.lineTotalCents,taxable:Boolean(l.taxable),taxCode:l.taxCode??''})):[{label:option.label,cents:option.discount?.grossCents??option.cents,taxable:Boolean(option.taxable),taxCode:option.taxCode??''}]),...items.map(i=>({label:i.label,cents:i.totalCents,taxable:Boolean(i.taxable),taxCode:i.taxCode??''}))]
 const net=allocateNet(parts.map(p=>p.cents),subtotalCents)
 if(isCompanyTax(option.tax))return companySelectionTax(option.tax,parts,net)
 const taxableCents=parts.reduce((n,p,i)=>n+(p.taxable?net[i]:0),0)
 const components=option.tax.components.map((r:TaxRate)=>({...r,taxableCents,taxCents:Number((BigInt(taxableCents)*BigInt(r.bps)+5000n)/10000n)})),taxCents=components.reduce((n:number,r:any)=>n+r.taxCents,0)
 return {...option.tax,subtotalCents,taxableCents,taxCents,components,lines:parts.map((p,i)=>({label:p.label,taxable:p.taxable,taxCode:p.taxCode,netCents:net[i]}))}
}
/** What the client pays for an offered package before optional items. US sales tax stays outside this price, as before. */
export const packageTotal=(option:any):number=>isCompanyTax(option.tax)?selectionTax(option,[],option.cents).totalCents:option.cents
export const packageTaxNote=(option:any,amount:(cents:number)=>string,tr?:(value:string)=>string):string=>isCompanyTax(option.tax)?includedTaxNote({...selectionTax(option,[],option.cents)},amount,tr):''
export function taxLines(tax:any,currency='USD',tr:(value:string)=>string=value=>value){
 if(!tax)return []
 if(tax.method==='company')return companyTaxLines(tax,currency,tr)
 const money=(n:number)=>currency+' '+(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}),a=tax.addressKind==='service'?tax.serviceAddress:tax.billingAddress
 if(tax.country)return [tr('Subtotal before tax: ')+money(tax.subtotalCents),...tax.components.map((c:any)=>c.jurisdiction+' ('+c.bps/100+'%): '+money(c.taxCents))]
 return [tr('Subtotal before tax: ')+money(tax.subtotalCents),tr('Sales tax: ')+money(tax.taxCents),...tax.components.map((c:any)=>c.jurisdiction+' '+tr(c.level)+tr(' tax (')+c.bps/100+'%): '+money(c.taxCents)), tr('Tax address (')+tr(tax.addressKind)+'): '+[a.line1,a.city,a.region,a.postalCode,a.country].join(', ')]
}

export function taxRequest(p:Record<string,any>){
 if(p.tax!==undefined)return p.tax
 if(p.taxCharge!==undefined&&p.taxCharge!=='')return p.taxCharge==='keep'?undefined:{charge:p.taxCharge,...(p.taxReasonOther||p.taxReason?{reason:p.taxReasonOther||p.taxReason}:{}),...(p.taxPricesInclude?{pricesIncludeTax:p.taxPricesInclude}:{})}
 if(p.taxMethod===undefined||p.taxMethod==='keep')return undefined
 if(String(p.taxMethod).startsWith('country:'))return {method:'owner',country:String(p.taxMethod).slice(8)}
 return {method:p.taxMethod,addressKind:p.taxAddressKind,...Object.fromEntries(['service','billing'].map(kind=>[kind+'Address',Object.fromEntries(['line1','city','region','postalCode','county','districts','country'].map(k=>[k,p['tax.'+kind+'.'+k]]))]))}
}
export const hasTaxable=(options:any[])=>options.some(o=>o.taxable||o.optionalItems?.some((i:any)=>i.taxable)||o.tables?.some((t:any)=>t.lines.some((l:any)=>l.taxable)))
/** How the prices were entered is part of a template; whose tax was charged, and why not, is not. */
export const withoutTaxAddresses=(options:any[])=>options.map(({tax,...o})=>tax?.method==='company'?{...o,tax:{method:'company',pricesIncludeTax:tax.pricesIncludeTax}}:o)
/** Pricing rebuilds options without their tax; the company's own goes back on the same offer. */
export const keepCompanyTax=(options:any[],tax:any)=>tax?.method==='company'?options.map(option=>({...option,tax})):options
/** The treatments a request names,before pricing turns them into line flags. */
export function requestedTreatments(p:Record<string,any>){
 const list=(value:any)=>{const v=typeof value==='string'?(()=>{try{return JSON.parse(value)}catch{return []}})():value;return Array.isArray(v)?v.filter(x=>x&&typeof x==='object'):[]}
 const packages=list(p.packages),lines=[...packages,...packages.flatMap(o=>list(o.optionalItems)),...list(p.pricingTables).flatMap(t=>list(t.lines))]
 return {named:lines.some(l=>typeof l.tax==='string'&&l.tax),untaxed:lines.find(l=>l.taxable===false&&!l.taxCode&&!l.tax)}
}
