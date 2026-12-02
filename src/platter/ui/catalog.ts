import { catalogIntervals } from '../recurring'
import { catalogEditors, catalogReaders, type BundleComponent } from '../catalog'
import { currencyCode, area, escape, field, form, hidden, money, panel, proposalPath } from './shared'

export function packageComponents(components:BundleComponent[]){
 return '<ul>'+components.map(({quantity,name,sku})=>`<li>${escape(quantity)} × ${escape(name)} (SKU: ${escape(sku)})</li>`).join('')+'</ul>'
}

export function catalogPage(s:any){
 const controls=(r:any={})=>field('Item name','name',r.name,'required maxlength="200"')+field('SKU','sku',r.sku,'required maxlength="100"')+area('Item description','description',r.description,'maxlength="2000"')+(r.components?hidden('unit',r.unit)+hidden('defaultRecurrence',r.default_recurrence):'<label>Unit<select name="unit" aria-label="Unit">'+['hour','day','month','project','each'].map(u=>'<option value="'+u+'"'+(r.unit===u?' selected':'')+'>'+u+'</option>').join('')+'</select></label><label>Default recurrence<select name="defaultRecurrence">'+catalogIntervals.map(i=>'<option value="'+i+'"'+((r.default_recurrence??'one-off')===i?' selected':'')+'>'+i+'</option>').join('')+'</select></label>')+field(r.components?currencyCode()+' package price':currencyCode()+' unit price','unitPrice',r.unit_cents===undefined?'':(r.unit_cents/100).toFixed(2),'required inputmode="decimal"')+'<label>Taxable item<select name="taxable"><option value="no"'+(!r.taxable?' selected':'')+'>No</option><option value="yes"'+(r.taxable?' selected':'')+'>Yes</option></select></label>'+field('Tax code','taxCode',r.tax_code??'','maxlength="80"')+field('Income account','incomeAccount',r.income_account??'','maxlength="100"')+field('Internal unit cost (optional)','unitCost',r.unitCostCents===null||r.unitCostCents===undefined?'':(r.unitCostCents/100).toFixed(2),'inputmode="decimal"')
 const editable=catalogEditors.includes(s.actor.role)
 return panel('Priced catalog','<p>Create explicitly priced '+currencyCode()+' items for the firm. Inserting copies the reviewed price into a draft. Use Move in to review imported prices and bundles. Image originals stay with the import records.</p>'+(s.catalogItems??[]).map((r:any)=>'<article><h3>'+escape(r.name)+'</h3><p>'+escape(r.sku)+' · '+money(r.unit_cents,currencyCode())+(r.components?' per package':' / '+escape(r.unit))+'</p>'+(r.components?packageComponents(r.components):'')+'<p>Default: '+escape(r.default_recurrence)+' · '+(r.taxable?'Taxable':'Non-taxable')+(r.tax_code?' · '+escape(r.tax_code):'')+(r.income_account?' · Income account '+escape(r.income_account):'')+'</p>'+(r.unitCostCents===undefined?'':'<p>Internal unit cost: '+(r.unitCostCents===null?'Not recorded':money(r.unitCostCents,currencyCode()))+'</p>')+(editable?form('catalog.save','/app/catalog',hidden('id',r.id)+hidden('version',r.version)+controls(r)+'<button>Save catalog item</button>'):'<p>'+escape(r.description)+'</p>')+'</article>').join(''))+(editable?panel('Create priced item',form('catalog.save','/app/catalog',controls()+'<button>Create catalog item</button>')):'')
}
export function catalogPanel(s:any,p:any){
 if(!p.canEdit||!['draft','approved'].includes(p.status)||p.currency!==currencyCode()||!s.catalogItems?.length||!catalogReaders.includes(s.actor.role))return ''
 return panel('Add from catalog','<p>Catalog items go into a package you choose. Catalog bundles become separate options at their reviewed price.</p>'+s.catalogItems.map((r:any)=>{
  const fields=hidden('id',p.id)+hidden('version',p.version)+hidden('catalogId',r.id)+hidden('catalogVersion',r.version)+'<h3>'+escape(r.name)+' · '+money(r.unit_cents,currencyCode())+'</h3>'
  if(r.components)return form('catalog.insert',proposalPath(p.id),fields+packageComponents(r.components)+'<button>Add '+escape(r.name)+' as a package</button>')
  const options=p.options.map((o:any)=>'<option value="'+escape(o.id)+'">'+escape(o.label)+'</option>').join('')
  const recurrence=r.default_recurrence!=='one-off'?'<p>Default recurrence: '+escape(r.default_recurrence)+'. Review the term and first date for this proposal.</p>'+field('Recurring installments','term','','required type="number" min="1" max="120"')+field('Recurring start date','startsOn','','required type="date"'):''
  return form('catalog.insert',proposalPath(p.id),fields+'<label>Package for '+escape(r.name)+'<select name="optionId">'+options+'</select></label>'+field('Catalog quantity','quantity','1','required inputmode="decimal"')+recurrence+'<button>Add '+escape(r.name)+' to proposal</button>')
 }).join(''))
}
