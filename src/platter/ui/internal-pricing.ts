import { costMoney, costPercent, type deliveryReviewContext, type reviewDelivery } from '../internal-pricing'
import { escape, field, form, hidden, money, panel, proposalPath } from './shared'
export function internalPricingPanel(p:any,selectedId?:string|null){
 const pricing=p.internalPricing;if(!pricing)return ''
 const total=pricing.packages.find((o:any)=>o.id===(selectedId??pricing.defaultOptionId))??pricing.total
 const value=(v:number|string|null)=>v===null?'Not recorded':costMoney(v,p.currency)
 return panel('Internal cost and margin','<p>Firm use only. Client pages, client API responses and offer PDFs exclude these figures. Costs are entered per unit; extended costs round half up to cents. Package alternatives are shown separately. Optional items show default quantities until acceptance; unselected items are excluded from package totals. Each alternative has its own total.</p>'+pricing.lines.map((line:any)=>`<article><h3>${escape(line.option)} · ${escape(line.table)} · ${escape(line.name)}</h3><p>${escape(line.quantity)} ${escape(line.unit)} · Revenue ${money(line.revenueCents,p.currency)} · Cost ${value(line.costCents)} · Margin ${value(line.marginCents)}${line.marginBps===null?'':` (${costPercent(line.marginBps)})`}</p>${p.canEdit&&['draft','approved'].includes(p.status)?form('pricing.cost',proposalPath(p.id),hidden('id',p.id)+hidden('version',p.version)+hidden('lineKey',line.key)+field('Internal unit cost','unitCost',line.unitCostCents===null?'':(line.unitCostCents/100).toFixed(2),'required inputmode="decimal"')+'<button>Save internal cost</button>'):''}</article>`).join('')+'<h3>Package margins</h3><ul>'+pricing.packages.map((o:any)=>`<li>${escape(o.label)}: cost ${value(o.costCents)} · margin ${value(o.marginCents)}</li>`).join('')+`</ul>`+(total?'<h3>Displayed package total</h3><p>'+escape(total.label)+': revenue '+money(total.revenueCents,p.currency)+' · cost '+value(total.costCents)+' · margin <output aria-label="Displayed package margin">'+value(total.marginCents)+'</output></p><form method="get" action="/app/proposal">'+hidden('id',p.id)+'<label>Total for package<select name="costOption" aria-label="Total for package">'+pricing.packages.map((o:any)=>'<option value="'+escape(o.id)+'"'+(o.id===total.id?' selected':'')+'>'+escape(o.label)+'</option>').join('')+'</select></label><button>View total margin</button></form>':'')+`<a href="/api/platter/internal-pricing.pdf?id=${encodeURIComponent(p.id)}&amp;revision=${p.revision}">Download internal pricing PDF</a>`)
}

type DeliveryReview = Awaited<ReturnType<typeof reviewDelivery>>
type DeliveryContext = Awaited<ReturnType<typeof deliveryReviewContext>> & {result?:DeliveryReview;error?:string}
const hours = (units:number) => String(units/100)
const percentValue = (bps:number) => String(bps/100)

function deliveryResults(p:{id:string;currency:string},review:DeliveryReview){
 const estimate=review.estimate
 if(!estimate)return '<p>No recorded jobs match this job type and currency. Record a comparable completed job to estimate margin and staffing.</p>'
 const dollars=(cents:number|string)=>costMoney(cents,p.currency)
 const start=estimate.currentStart?'<p>Draft delivery start is '+escape(estimate.currentStart)+'.</p>':''
 const floor=review.marginFloorBps===null?'Set a company margin floor to get a price suggestion.'
  :estimate.entireRangeBelowFloor?'The projected margin range is below your '+costPercent(review.marginFloorBps)+' floor.'
  :estimate.minPriceCents!==null?'The low end of the range is below your '+costPercent(review.marginFloorBps)+' floor.'
  :'The projected margin meets your '+costPercent(review.marginFloorBps)+' floor.'
 const inputs={optionId:review.optionId,jobType:review.jobType,startDate:review.startDate,
  weeklyHours:review.plannedHours.map(hours).join(','),contingency:percentValue(review.contingencyBps)}
 const returnTo=proposalPath(p.id)+'&'+new URLSearchParams(inputs)
 const apply=(change:string,label:string)=>form('pricing.delivery.apply',returnTo,
  hidden('id',p.id)+hidden('version',review.version)+hidden('reviewId',estimate.reviewId)+
  Object.entries(inputs).map(([name,value])=>hidden(name,value)).join('')+hidden('change',change)+'<button>'+escape(label)+'</button>')
 const price=estimate.price
  ?'<p>Suggested package price '+dollars(estimate.price.netCents)+' before tax.</p>'+apply('price','Apply suggested price')
  :estimate.minPriceCents!==null?'<p>Reaching the floor requires a package price of at least '+dollars(estimate.minPriceCents)+
   '. Adjust this package manually in the editor.</p>':''
 const date=estimate.suggestedDate
  ?'<p>Suggested delivery start '+escape(estimate.suggestedDate)+'.</p>'+apply('date','Apply suggested date')
  :estimate.currentStart!==review.startDate?'<p>No date change is available from this review. Check the recorded staffing weeks and the proposal document.</p>':''
 const margin=estimate.marginLow===null||estimate.marginHigh===null?'Margin unavailable at zero revenue.'
  :costPercent(estimate.marginLow)+' to '+costPercent(estimate.marginHigh)
 return `<h3>Projected margin for ${escape(review.label)}</h3>
 <p>${dollars(review.revenueCents)} before tax · projected cost ${dollars(estimate.lowCost)} to ${dollars(estimate.highCost)}</p>
 <p><strong>${margin}</strong> ${escape(floor)}</p>
 <h3>Assumptions and comparable jobs</h3>
 <dl><dt>Planned hours</dt><dd>${hours(estimate.totalHours)}</dd>
 <dt>Projected hours</dt><dd>${hours(Math.min(...estimate.expectedHours))} to ${hours(Math.max(...estimate.expectedHours))}</dd>
 <dt>Blended historical cost</dt><dd>${dollars(estimate.blendedCostCents)} per actual hour</dd>
 <dt>Cost contingency</dt><dd>${costPercent(review.contingencyBps)} added to the high estimate</dd></dl>
 <p>Each job’s actual cost and hours are scaled by the ratio of this draft’s planned hours to that job’s planned hours. The range uses the lowest and highest resulting costs.</p>
 <ul class="records">${estimate.jobs.map(job=>`<li><strong>${escape(job.reference)}</strong> · ${hours(job.planned_hour_units)} h planned · ${hours(job.actual_hour_units)} h actual · ${dollars(job.actual_cost_cents)} actual cost</li>`).join('')}</ul>
 <h3>Staffing by week</h3>${start}
 <p>Required hours use the highest actual-to-planned hours ratio from the comparable jobs. Utilization is required hours divided by available hours.</p>
 <ul class="records">${estimate.weeks.map((week,index)=>{
  const label=week.status==='conflict'?'staffing conflict':week.status==='unknown'?'availability unrecorded':'capacity fits'
  const available=week.available===null?'availability unrecorded':hours(week.available)+' h available'
  return `<li><strong>Week ${index+1} · ${escape(week.week)} · ${label}</strong><br>${hours(week.required)} h required · ${available}${week.utilizationBps===null?'':' · '+costPercent(week.utilizationBps)+' utilization'}</li>`
 }).join('')}</ul>
 ${price}${date}`
}

export function deliveryFeasibilityPanel(p:{id:string;currency:string;options:{id:string;label:string}[]},context:DeliveryContext|undefined,query:URLSearchParams){
 if(!context)return ''
 const selected=p.options.find(option=>option.id===query.get('optionId'))?.id??p.options[0]?.id
 const path=proposalPath(p.id),identity=hidden('id',p.id)
 const saved=query.get('deliverySaved')
 const notice=saved==='revision'?'<p role="status">New draft revision saved. Review it before sending.</p>'
  :saved==='evidence'?'<p role="status">Delivery evidence saved.</p>':''
 const startDates=p.options.filter(option=>context.draftStarts[option.id])
 const schedule=startDates.length?'<ul>'+startDates.map(option=>'<li>'+escape(option.label)+' draft delivery start · '+
  escape(context.draftStarts[option.id])+'</li>').join('')+'</ul>':''
 const projectType=(name:string,value:string)=>field('Job type',name,value,'list="delivery-job-types" maxlength="100" required')
 const data='<datalist id="delivery-job-types">'+context.jobTypes.map(kind=>'<option value="'+escape(kind)+'"></option>').join('')+'</datalist>'
 const reviewForm=`<form method="get" action="/app/proposal#delivery-feasibility">
  ${identity}<input type="hidden" name="reviewDelivery" value="1">
  <label>Package<select name="optionId">${p.options.map(option=>`<option value="${escape(option.id)}"${option.id===selected?' selected':''}>${escape(option.label)}</option>`).join('')}</select></label>
  ${projectType('jobType',query.get('jobType')??'')}
  ${field('Proposed start (Monday)','startDate',query.get('startDate')??(selected&&Object.hasOwn(context.draftStarts,selected)?context.draftStarts[selected]:''),'type="date" required')}
  ${field('Planned hours per week','weeklyHours',query.get('weeklyHours')??'','required placeholder="10, 10, 20"')}
  <p>Enter up to 12 weekly totals, separated by commas.</p>
  ${field('Cost contingency (%)','contingency',query.get('contingency')??'0','type="number" min="0" max="100" step="0.01" required')}
  <button>Review delivery feasibility</button></form>`
 const records=`<details><summary>Record delivery evidence</summary>
  <h3>Company margin floor</h3>
  ${form('pricing.delivery.floor',path,identity+field('Margin floor (%)','marginFloor',context.marginFloorBps===null?'':percentValue(context.marginFloorBps),'type="number" min="0" max="99.99" step="0.01" required')+'<button>Save margin floor</button>')}
  <h3>Completed job</h3>
  <p>Use the same job type for comparable work. To correct a record, use its original reference and currency.</p>
  ${form('pricing.delivery.job',path,identity+hidden('currency',p.currency)+field('Job reference','reference','','required maxlength="160"')+
   projectType('jobType','')+field('Planned hours','plannedHours','','type="number" min="0.01" max="12000" step="0.01" required')+
   field('Actual hours','actualHours','','type="number" min="0.01" max="12000" step="0.01" required')+
   field('Actual delivery cost ('+p.currency+')','actualCost','','required inputmode="decimal"')+'<button>Save completed job</button>')}
  <h3>Weekly staffing availability</h3>
  <p>Enter the team’s total hours still free after other commitments. A record for the same Monday replaces the previous total.</p>
  ${form('pricing.delivery.capacity',path,identity+field('Week of (Monday)','weekOf','','type="date" required')+
   field('Available staffing hours','availableHours','','type="number" min="0" max="12000" step="0.01" required')+'<button>Save staffing availability</button>')}
  </details>`
 return '<section class="panel wide" id="delivery-feasibility"><h2>Delivery feasibility</h2>'+
  '<p>Compare a package with completed jobs and recorded team availability. Applying a suggestion saves a new draft revision. Staffing availability is an estimate.</p>'+
  notice+schedule+reviewForm+(context.error?'<p role="alert">'+escape(context.error)+'</p>':'')+
  (context.result?deliveryResults(p,context.result):'')+data+records+'</section>'
}
