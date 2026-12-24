import { selectionTax, taxFlags } from './taxes'
import { drawTax, isCompanyTax, taxSplit } from './company-tax'
import { recurringSelection } from './recurring'
import { paymentTerms, paymentSchedule } from './payment-terms'
import { scopedNet } from './discounts'
import { isUnpriced, need } from './model'

export function selectionItems(input: Record<string, any>): unknown {
 if (input.items !== undefined) {
  if (typeof input.items !== 'string') return input.items
  try { return JSON.parse(input.items) } catch { need(false, 'Invalid optional-item selection') }
 }
 return Object.keys(input).filter(key => key.startsWith('add.')).map(key => ({ id: key.slice(4), quantity: input['qty.' + key.slice(4)] }))
}

/** Review forms carry the package whose item controls were rendered. After a change of package, a ticked extra stays
 * when the new package offers the same one: the same name, price, billing and tax, in a quantity it allows. */
export function reviewItems(input: Record<string, any>, options: any[]): unknown {
 const chosen = selectionItems(input)
 if (input.items !== undefined || typeof input.itemsOptionId !== 'string' || input.itemsOptionId === input.optionId) return chosen
 const offered = (id: unknown): any[] => options.find(option => option.id === id)?.optionalItems ?? []
 const same = (item: any) => JSON.stringify([item.label, item.unitCents, item.recurrence ?? null, taxFlags(item)])
 const seen = new Set<string>()
 return (chosen as { id: string; quantity: unknown }[]).flatMap(({ id, quantity }) => {
  const before = offered(input.itemsOptionId).find(item => item.id === id), n = Number(quantity)
  const item = before && offered(input.optionId).find(item => same(item) === same(before) && !seen.has(item.id))
  if (!item || !(item.editable ? n >= item.min && n <= item.max : n === item.quantity)) return []
  seen.add(item.id)
  return [{ id: item.id, quantity }]
 })
}

/** One server calculation for preview, review, PDF and the frozen agreement. */
export function offerSelection(options: any[], depositBps: number, optionId: unknown, input: unknown = [], terms?:any) {
 const offered = options.find(option => option.id === optionId)
 need(offered, 'Choose one offered option')
 need(Array.isArray(input), 'Optional-item selection must be a list')
 const seen = new Set<string>()
 const items = input.map((choice: any) => {
  need(choice && typeof choice === 'object' && !Array.isArray(choice), 'Invalid optional-item selection')
  const item = (offered.optionalItems ?? []).find((item: any) => item.id === choice.id)
  need(item && !seen.has(choice.id), 'Choose each offered optional item at most once')
  seen.add(choice.id)
  const raw = String(choice.quantity ?? '')
  need(/^\d+$/.test(raw), 'Optional-item quantity must be a whole number')
  const quantity = Number(raw)
  need(Number.isSafeInteger(quantity) && quantity >= item.min && quantity <= item.max, `Quantity for ${item.label} must be from ${item.min} to ${item.max}`)
  need(item.editable || quantity === item.quantity, `Quantity for ${item.label} is fixed`)
  const totalCents = quantity * item.unitCents * (item.recurrence?.term??1)
  need(Number.isSafeInteger(totalCents), 'Invalid optional-item total')
  return { ...taxFlags(item),...(item.recurrence?{recurrence:item.recurrence}:{}),id: item.id, label: item.label, quantity, unitCents: item.unitCents, totalCents }
 })
 // Freeze items in the sender's order, independent of request order.
 items.sort((a: any, b: any) => offered.optionalItems.findIndex((x: any) => x.id === a.id) - offered.optionalItems.findIndex((x: any) => x.id === b.id))
 const gross=(offered.discount?.grossCents??offered.cents)+items.reduce((sum:number,item:any)=>sum+item.totalCents,0),bps=offered.discount?.bps??0
 need(Number.isSafeInteger(gross),'Invalid selected total')
 const subtotalCents=scopedNet(gross,bps,offered.discount?.fixedCents??0);const tax=selectionTax(offered,items,subtotalCents),company=isCompanyTax(tax)?tax as any:undefined,cents=company?company.totalCents:subtotalCents+(tax?.taxCents??0);need(Number.isSafeInteger(cents)&&cents<=1000000000,'Selected total must not exceed $10,000,000')
 const discount=offered.discount?{...offered.discount,bps,grossCents:gross,cents:gross-subtotalCents}:undefined
 const t=paymentTerms(terms),deposit=t?.depositFixedCents??Math.round(cents*depositBps/10000),days=terms?.payment_days??0,schedule=paymentSchedule(cents,deposit,t,company,days)
 const recurring=recurringSelection(offered,items,cents,deposit,t,company,days)
 need(!recurring||!t?.retainer,'Use recurring pricing lines instead of an additional schedule retainer')
 // Each payment states its own net and tax, so an invoice for it never has to work them out again.
 if(company){const rows=(recurring??{paymentSchedule:schedule}).paymentSchedule?.rows,pool=company.components.map((part:any)=>({...part}));company.deposit=rows?.[0].tax??taxSplit(company.name,drawTax(pool,deposit));if(!rows)company.balance=taxSplit(company.name,pool)}
 return {...(tax?{tax}:{}),...(schedule?{paymentSchedule:schedule}:{}),...(recurring??{}),option:{...offered,...(company?{tax:undefined}:{}),cents,...(discount?{discount}:{})},items,baseCents:offered.cents,deposit,...(discount?{grossCents:gross,discountCents:gross-subtotalCents,discountBps:bps}:{})}
}

/** The signing-only path has no package or item selection to calculate. */
export function documentSelection(row:any,optionId:unknown,items:unknown=[]){
 if(isUnpriced(row)){
  need((optionId==null||optionId==='')&&Array.isArray(items)&&!items.length,'This document has no offered pricing')
  return undefined
 }
 return offerSelection(typeof row.options==='string'?JSON.parse(row.options):row.options,row.deposit_bps,optionId,items,row)
}
