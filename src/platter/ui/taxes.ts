import { isCompanyTax, taxCountries, type CompanyTaxEntry } from '../company-tax'
import { optionTax } from '../taxes'
import { area, escape, field, form, hidden, panel } from './shared'

// The company's own VAT or GST, as every pricing form on the page needs it. renderApp sets it beside the page currency.
let companyTax: { name: string; reduced: boolean } | undefined
export function inCompanyTax<T>(setting: any, render: () => T): T {
 const previous = companyTax
 companyTax = setting ? { name: setting.name, reduced: setting.percent.reduced !== undefined } : undefined
 try { return render() } finally { companyTax = previous }
}
const choice = (value: string, label: string, chosen: boolean) => `<option value="${escape(value)}"${chosen ? ' selected' : ''}>${escape(label)}</option>`
const percent = (bps: number) => bps / 100 + '%'

/** Set once by the owner: country, name, number, rates and the date they start. A later date adds the next rates. */
export function companyTaxPanel(s:any){
 if(s.actor?.role!=='owner'||!s.taxSettings)return ''
 const entries:CompanyTaxEntry[]=s.taxSettings.rates.filter((r:any)=>r.level==='company').sort((a:any,b:any)=>a.startsOn.localeCompare(b.startsOn)),last=entries.at(-1),version=hidden('version',s.taxSettings.version)
 const describe=(r:CompanyTaxEntry)=>r.ended?`No ${r.jurisdiction} from ${r.startsOn}`:`${r.jurisdiction} · ${taxCountries[r.region].name} · ${taxCountries[r.region].registration} ${r.registration} · standard ${percent(r.bps)}${r.reducedBps===null?'':` · reduced ${percent(r.reducedBps)}`} · prices ${r.pricesIncludeTax?'include':'exclude'} ${r.jurisdiction} · from ${r.startsOn}`
 const saved=entries.length?'<ul>'+entries.map(r=>'<li>'+escape(describe(r))+form('tax.company','/app/settings',version+hidden('startsOn',r.startsOn)+hidden('remove','yes')+`<button class="secondary">Remove the setting from ${escape(r.startsOn)}</button>`)+'</li>').join('')+'</ul>':'<p>No VAT or GST is set up. Offers say nothing about it.</p>'
 return panel('VAT or GST','<p>For a company in the United Kingdom, Ireland, Australia or New Zealand. Set it once and every new offer uses it. You decide the rates and who is charged: Platter never works them out from an address. Offers already sent or signed keep what they say.</p>'+saved
  +form('tax.company','/app/settings',version+`<label>Country<select name="country">${Object.entries(taxCountries).map(([code,c])=>choice(code,`${c.name} (${c.tax})`,last?.region===code)).join('')}</select></label>`
   +field('What the tax is called (VAT or GST if left empty)','name',last?.jurisdiction??'','maxlength="20"')+field('Registration number (VAT number, ABN or GST number)','registration',last?.registration??'','required maxlength="60"')
   +field('Standard rate (%)','standardRate',last&&!last.ended?last.bps/100:'','required inputmode="decimal"')+field('Reduced rate (%), if you charge one','reducedRate',last&&last.reducedBps!==null?last.reducedBps/100:'','inputmode="decimal"')
   +field('Applies from','startsOn',last&&!last.ended?last.startsOn:'','required type="date"')+(last&&!last.ended?'<p class="muted">Keep this day to correct what is saved. For a new rate, enter the first day it applies.</p>':'')
   +`<label>Prices you enter<select name="pricesIncludeTax">${choice('no','Do not include it; it is added on top',!last?.pricesIncludeTax)}${choice('yes','Already include it',Boolean(last?.pricesIncludeTax))}</select></label>`
   +area('Reasons for charging none, one per line. The client sees the one chosen for their offer','reasons',(last?.reasons??[]).join('\n'),'rows="4" maxlength="6000"')+'<button>Save VAT or GST</button>')
  +(last&&!last.ended?`<details><summary>Stop charging ${escape(last.jurisdiction)}</summary>${form('tax.company','/app/settings',version+hidden('country',last.region)+hidden('name',last.jurisdiction)+hidden('ended','yes')+field('No tax on new offers from','startsOn','','required type="date"')+`<button class="secondary">Stop charging ${escape(last.jurisdiction)}</button>`)}</details>`:''))
}
export function taxRatePanel(s:any){
 if(s.actor?.role!=='owner'||!s.taxSettings)return ''
 const settings=s.taxSettings,rates=settings.rates.filter((r:any)=>r.level!=='company'),company=companyTaxPanel(s),ownTax=rates.length<settings.rates.length
 // A company with its own VAT or GST and no other rate is not asked about states or countries.
 if(!rates.length&&ownTax)return company
 return panel('Sales tax rates','<p>Owner-configured rates for one-off offers. US rates apply to USD offers by address. A company in the United Kingdom, Ireland, Australia or New Zealand uses VAT or GST below instead. For another national tax choose Country, enter its two-letter code and name the tax; it applies in any currency and an agent may use it. Enter the applicable jurisdictions explicitly; Platter does not look up addresses or determine tax obligations. Future effective rates apply only when a new tax snapshot is requested. Stripe Tax, AvaTax, certificates and accounting tax exports are not supported.</p>'+ (rates.length?'<ul>'+rates.map((r:any)=>'<li>'+escape(r.region)+' · '+escape(r.jurisdiction)+' · '+escape(r.level)+' · '+escape(r.bps/100)+'% from '+escape(r.startsOn)+'</li>').join('')+'</ul>':'<p>No tax rates configured.</p>')+form('tax.rate','/app/settings',hidden('version',settings.version)+'<label>Jurisdiction component<select name="level"><option value="state">State</option><option value="county">County</option><option value="city">City</option><option value="district">Special district</option>'+(ownTax?'':'<option value="country">Country (VAT, GST)</option>')+'</select></label>'+field('State code','region','','required maxlength="2" placeholder="TX, or a country code"')+field('Jurisdiction name','jurisdiction','','maxlength="100"')+field('Tax rate (%)','percent','','required inputmode="decimal"')+field('Effective from','startsOn','','required type="date"')+'<button>Save tax rate</button>'))+company
}
export function taxFields(value:any={},kind='package'){
 if(companyTax){
  const chosen=value.taxCode||'standard',known=[['standard','Standard rate'],...(companyTax.reduced||chosen==='reduced'?[['reduced','Reduced rate']]:[]),['zero','Zero rate'],['exempt','Exempt']]
  return `<input type="hidden" data-${kind}-field="taxable" value="no"><label>${escape(companyTax.name)}<select data-${kind}-field="taxCode">${known.map(([code,label])=>choice(code,label,code===chosen)).join('')}${known.some(([code])=>code===chosen)?'':choice(chosen,`${chosen} (choose a rate)`,true)}</select></label>`
 }
 return `<label>Tax treatment<select data-${kind}-field="taxable"><option value="no"${!value.taxable?' selected':''}>Non-taxable</option><option value="yes"${value.taxable?' selected':''}>Taxable</option></select></label><label>Tax code<input data-${kind}-field="taxCode" value="${escape(value.taxCode??'')}" maxlength="80"></label>`
}
/** Who this offer charges. The saved reasons are the owner's; only the owner can write another. */
export function companyTaxEditor(options:any[],setting:any,owner:boolean){
 if(!setting)return ''
 const tax=optionTax(options),own=isCompanyTax(tax)?tax:undefined,older=options.length>0&&!own,none=own?.charge==='none',reasons:string[]=[...new Set([...setting.noTaxReasons,...(own?.reason?[own.reason]:[])])],includes=own?.pricesIncludeTax??setting.pricesIncludeTax,name=setting.name
 return `<fieldset data-company-tax><legend>${escape(name)}</legend><label>${escape(name)} on this offer<select name="taxCharge">${older?choice('keep',tax?'The tax already saved on this draft':`None, as this draft was saved before ${name} was set up`,true):''}${choice('lines',`Charge ${name} by line`,!older&&!none)}${choice('none',`Charge no ${name}, for the reason below`,none)}</select></label>`
  +`<label>Prices entered<select name="taxPricesInclude">${choice('no',`Before ${name}`,!includes)}${choice('yes',`Including ${name}`,includes)}</select></label>`
  +`<label>Reason no ${escape(name)} is charged (printed on the offer)<select name="taxReason">${choice('','Choose a saved reason',!own?.reason)}${reasons.map(reason=>choice(reason,reason,reason===own?.reason)).join('')}</select></label>${owner?field('Or write another reason','taxReasonOther','','maxlength="300"'):''}</fieldset>`
}
export function taxEditor(options:any[],currency='USD',rates:any[]=[]){
 const found=optionTax(options),tax=isCompanyTax(found)?undefined:found
 if(currency!=='USD'){
  const countries=[...new Set(rates.filter(r=>r.level==='country').map(r=>r.region))]
  if(!tax&&!countries.length)return ''
  return '<details><summary>VAT, GST or other national tax</summary><p>Uses the country rate saved in Settings that applies today. Mark each taxable package or line. Discounts and chosen extras are included, and the client sees the rate and the amount.</p><label>Tax method<select name="taxMethod" aria-label="Tax method">'+(tax?'<option value="keep">Keep this revision’s saved rate</option>':'')+'<option value="none">No tax calculation</option>'+countries.map(c=>'<option value="country:'+escape(c)+'">Saved rate for '+escape(c)+'</option>').join('')+'</select></label></details>'
 }
 const address=(kind:string,label:string)=>{const a=(tax as any)?.[kind+'Address']??{};return '<fieldset><legend>'+label+' address</legend>'+[['Street','line1'],['City','city'],['State code','region'],['ZIP code','postalCode'],['County','county']].map(([label,key])=>field(label,'tax.'+kind+'.'+key,a[key]??'','maxlength="200"')).join('')+field('Special districts (comma separated)','tax.'+kind+'.districts',(a.districts??[]).join(', '),'maxlength="2000"')+hidden('tax.'+kind+'.country','US')+'</fieldset>'}
 return '<details><summary>Sales tax and addresses</summary><p>Use rates configured by the owner in Settings. Tax includes selected optional quantities and allocated discounts. Only one-off USD offers are supported. Enter both addresses and the applicable county and special districts.</p><label>Tax method<select name="taxMethod" aria-label="Tax method">'+(tax?'<option value="keep">Keep this revision’s saved rates and addresses</option>':'')+'<option value="none">No tax calculation</option><option value="owner">Owner-configured rates — take a new snapshot</option></select></label><label>Address used for tax<select name="taxAddressKind"><option value="service"'+(tax?.addressKind!=='billing'?' selected':'')+'>Service address</option><option value="billing"'+(tax?.addressKind==='billing'?' selected':'')+'>Billing address</option></select></label>'+address('service','Service')+address('billing','Billing')+'</details>'
}
