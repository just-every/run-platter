import { currencyCode, area, empty, escape, field, form, hidden, money, panel } from './shared'
import { importJournal, importStatus } from './import-journal'
import { packageComponents } from './catalog'

const settings=(input:any)=>(input.omitUnfetchedImages?hidden('omitUnfetchedImages',input.omitUnfetchedImages):'')+hidden('kind',input.kind??'contacts')+hidden('format',input.format??'platter')+hidden('mapping',typeof input.mapping==='string'?input.mapping:JSON.stringify(input.mapping??{}))+hidden('csv',input.csv??'')
function records(title:string,items:any[],kind:string):string {
 return panel(title,items.length?`<p>${items.length} records. Showing ${Math.min(20,items.length)} here; the full records are available in the business-records JSON.</p><ul class="records">${items.slice(0,20).map(r=>`<li><details><summary>${escape(r.name||[r.first_name,r.last_name].filter(Boolean).join(' ')||r.email||r.id)}</summary><pre class="json" tabindex="0">${escape(JSON.stringify(r,null,2))}</pre></details></li>`).join('')}</ul>`:empty('No '+kind+' imported.'))
}
export function businessImportPage(state:any,feedback?:any) {
 if(state.actor?.role!=='owner')return ''
 const result=feedback?.result,input=result?.businessInput??{},preview=result?.kit==='Business CSV'?result:null
 let html=panel('Move in companies, contacts and catalog','<p>Import the original CSV with a published layout or a reviewed column mapping. Company links need explicit IDs or your exact company-name-to-ID association; names and emails never merge records. Review warnings before applying. Prices and tax data are retained as imported metadata; they do not calculate charges or certify exemptions.</p>'+form('business-import.preview','/app/import',
  '<label>Record kind<select name="kind"><option value="contacts"'+(input.kind!=='catalog'?' selected':'')+'>Companies and contacts</option><option value="catalog"'+(input.kind==='catalog'?' selected':'')+'>Catalog items</option></select></label>'
  +'<label>CSV layout<select name="format">'+[['platter','Platter'],['pandadoc','PandaDoc documented layout'],['betterproposals','Better Proposals products'],['qwilr','Qwilr quote lines'],['ignition','Ignition services'],['proposify','Proposify fees'],['mapping','Reviewed column mapping']].map(([v,label])=>`<option value="${v}"${(input.format??'platter')===v?' selected':''}>${label}</option>`).join('')+'</select></label>'
  +area('Business CSV','csv',input.csv??'','required spellcheck="false"')
  +area('Reviewed mapping (JSON)','mapping',typeof input.mapping==='string'?input.mapping:JSON.stringify(input.mapping??{},null,2),'spellcheck="false"')
  +'<p>Mapping accepts delimiter, columns (normalized field to CSV header), and companyIds (exact exported company label to your source company ID). <a href="/api/platter/business-records">Read all imported business records</a>.</p><button>Preview business CSV</button>','business-import'))
 if(preview){
  const report=preview.report
  html+=panel('Review business import',`<dl><dt>Source rows</dt><dd>${escape(report.sourceRows)}</dd><dt>Companies</dt><dd>${escape(report.companies)}</dd><dt>Contacts</dt><dd>${escape(report.contacts)}</dd><dt>Catalog items</dt><dd>${escape(report.catalog)}</dd><dt>Retained images</dt><dd>${escape(report.retainedImages)}</dd></dl>`
   +(preview.diagnostics?.length?'<ul>'+preview.diagnostics.map((d:any)=>`<li>${escape(d.severity)}: ${escape(d.message)}</li>`).join(''):'<p>No review diagnostics.</p>')
   +`<details><summary>Reviewed records and mappings</summary><pre class="json" tabindex="0">${escape(JSON.stringify({companies:preview.companies,contacts:preview.contacts,catalog:preview.catalog,mapping:preview.mapping},null,2))}</pre></details>`
   +(preview.canApply?form('business-import.apply','/app/import',settings(input)+hidden('fingerprint',preview.fingerprint)+'<button>Apply reviewed business import</button>'):'<p>Resolve errors and preview again before applying.</p>'+(preview.diagnostics?.some((d:any)=>d.code==='image_acquisition_failed')?form('business-import.preview','/app/import',settings(input)+'<p>Unfetched image URLs remain listed as metadata. No image acquisition will be claimed for them.</p><label class="choice"><input type="checkbox" name="omitUnfetchedImages" value="yes" required><span>I confirm importing this file without unfetched images.</span></label><button>Review import without unfetched images</button>'):'')))
 }else if(result?.businessInput&&result.job&&!result.originals){html+=panel('Business import result',`<p>${escape(importStatus(result.job.state))} · ${escape(result.job.checkpoint)} of ${escape(result.job.total)} records processed.</p>`+(['queued','applying','failed'].includes(result.job.state)?form('business-import.apply','/app/import',settings(input)+hidden('fingerprint',result.fingerprint)+'<button>Continue reviewed business import</button>'):''))}
 if(result?.businessInput&&result.originals)html+=panel('Business import journal',importJournal(result,true))
 if(result?.kit==='Catalog promotion'){
  const items=result.items.map((r:any)=>{
   const bundle=r.components?'<p>Imported price: '+escape(r.sourcePrice||'None')+'</p>'+packageComponents(r.components):''
   const retained=[
    r.retainedCost&&'Imported cost '+escape(r.retainedCost)+' '+currencyCode()+' cannot be represented as a catalog cost. Its exact value stays with the original import.',
    r.retainedImages&&'Images stay with the original import. The proposal package has no images.',
   ].filter(Boolean).map(note=>'<p>'+note+'</p>').join('')
   return '<li><h3>'+escape(r.name)+'</h3><p>'+escape(r.sku)+' · '+money(r.unitCents,currencyCode())+' per '+(r.components?'package':escape(r.unit))+' · '+escape(r.defaultRecurrence)+'</p>'+bundle+'<p>Private cost: '+(r.unitCostCents===null?'Not recorded':money(r.unitCostCents,currencyCode()))+' · '+(r.taxable?'Taxable':'Non-taxable')+' · Tax code: '+escape(r.taxCode||'None')+' · Income account: '+escape(r.incomeAccount||'None')+'</p>'+retained+'</li>'
  }).join('')
  const selection=result.items.map((r:any)=>hidden('promote:'+r.sourceId,'yes')+(r.components?hidden('bundlePrice:'+r.sourceId,(r.unitCents/100).toFixed(2)):'')).join('')
  html+=panel('Review priced catalog promotion','<p>Review each '+currencyCode()+' price, included quantity, private cost, recurrence and tax choice before adding it to the priced catalog.</p><ul class="records">'+items+'</ul>'+form('business-import.promote','/app/import',hidden('fingerprint',result.fingerprint)+hidden('fallbackUnit',input.fallbackUnit??'')+selection+'<button>Promote reviewed priced items</button>'))
 }
 const available=(state.businessRecords?.catalog??[]).filter((r:any)=>(r.package||!r.images?.length)&&!(state.catalogItems??[]).some((item:any)=>item.source_id===r.id))
 if(available.length){
  const choices=available.map((r:any)=>'<li><label class="choice"><input type="checkbox" name="promote:'+escape(r.id)+'" value="yes"><span>'+escape(r.name)+' · '+escape(r.sku||'No SKU')+' · '+escape(r.currency||currencyCode())+' '+escape(r.price||'No fixed price')+'</span></label>'+(r.package?field('Reviewed '+currencyCode()+' price for '+r.name,'bundlePrice:'+r.id,'','inputmode="decimal" placeholder="Use imported price"'):'')+'</li>').join('')
  html+=panel('Promote imported prices','<p>Choose up to 50 fixed '+currencyCode()+' records. Bundles become one-time proposal packages. Enter a reviewed price if the source price is missing, is outside the supported range, or uses fractions of a cent. Categories, custom fields and images stay in the import records. Individual items with images stay there too.</p>'+form('business-import.promote-preview','/app/import','<label>Unit for individual items without a unit<select name="fallbackUnit"><option value="">Use recorded units</option>'+['hour','day','month','project','each'].map(u=>'<option>'+u+'</option>').join('')+'</select></label><ul class="records">'+choices+'</ul><button>Review selected priced items</button>'))
 }
 const jobs=state.businessImportJobs??[]
 html+=panel('Business import history',jobs.length?'<ul class="records">'+jobs.map((j:any)=>`<li><article><p>${escape(importStatus(j.state))} · ${escape(j.checkpoint)} of ${escape(j.total)} records</p>${form('business-import.journal','/app/import',hidden('id',j.id)+'<button>Open business import journal</button>')}${['completed','undoing'].includes(j.state)?form('business-import.undo','/app/import',hidden('id',j.id)+`<button>${j.state==='undoing'?'Continue business import undo':'Undo business import'}</button>`):''}</article></li>`).join('')+'</ul>':empty('No business imports yet.'))
 const data=state.businessRecords??{}
 return html+records('Imported companies',data.companies??[],'companies')+records('Imported contacts',data.contacts??[],'contacts')+records('Imported catalog',data.catalog??[],'catalog items')
}
