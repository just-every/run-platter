import { selectionTax, taxFlags } from './taxes'
import { recurringSelection } from './recurring'
import { paymentTerms, paymentSchedule } from './payment-terms'
import { scopedNet } from './discounts'
import { need } from './model'
import { requiredLinePricing } from './pricing'

export function selectionItems(input: Record<string, any>): unknown {
 if (input.items !== undefined) {
  if (typeof input.items !== 'string') return input.items
  try { return JSON.parse(input.items) } catch { need(false, 'Invalid optional-item selection') }
 }
 return Object.keys(input).filter(key => key.startsWith('add.')).map(key => ({ id: key.slice(4), quantity: input['qty.' + key.slice(4)] }))
}

/** Review forms carry the package whose item controls were rendered. */
export function reviewItems(input: Record<string, any>): unknown {
 if (input.items === undefined && typeof input.itemsOptionId === 'string' && input.itemsOptionId !== input.optionId) return []
 return selectionItems(input)
}

export function selectionQuantities(input: Record<string, any>, review = false): unknown {
 if (input.quantities !== undefined) {
  if (typeof input.quantities !== 'string') return input.quantities
  try { return JSON.parse(input.quantities) } catch { need(false, 'Invalid required-line quantities') }
 }
 if (review && typeof input.itemsOptionId === 'string' && input.itemsOptionId !== input.optionId) return []
 return Object.keys(input).filter(key => key.startsWith('quantity.')).map(key => {
  const match = /^quantity\.(\d+)\.(\d+)$/.exec(key)
  need(match, 'Choose an adjustable pricing line')
  return { tableIndex: Number(match[1]), lineIndex: Number(match[2]), quantity: input[key] }
 })
}

export function selectionParams(selection: any) {
 return {
  ...(selection?.items?.length ? {items: JSON.stringify(selection.items.map(({id, quantity}: any) => ({id, quantity})))} : {}),
  ...(selection?.quantities?.length ? {quantities: JSON.stringify(selection.quantities)} : {}),
 }
}

export const selectedPricingOptions = (options: any[], baseOption?: any) =>
 baseOption ? options.map(option => option.id === baseOption.id ? baseOption : option) : options

/** One server calculation for preview, review, PDF and the frozen agreement. */
export function offerSelection(options: any[], depositBps: number, optionId: unknown, input: unknown = [], terms?:any, required: unknown = []) {
 const original = options.find(option => option.id === optionId)
 need(original, 'Choose one offered option')
 const { option: offered, quantities } = requiredLinePricing(original, required)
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
 const subtotalCents=scopedNet(gross,bps,offered.discount?.fixedCents??0);const tax=selectionTax(offered,items,subtotalCents),cents=subtotalCents+(tax?.taxCents??0);need(Number.isSafeInteger(cents)&&cents<=1000000000,'Selected total must not exceed $10,000,000')
 const discount=offered.discount?{...offered.discount,bps,grossCents:gross,cents:gross-subtotalCents}:undefined
 const t=paymentTerms(terms),deposit=t?.depositFixedCents??Math.round(cents*depositBps/10000),schedule=paymentSchedule(cents,deposit,t)
 const recurring=recurringSelection(offered,items,cents,deposit,t)
 need(!recurring||!t?.retainer,'Use recurring pricing lines instead of an additional schedule retainer')
 return {...(tax?{tax}:{}),...(schedule?{paymentSchedule:schedule}:{}),...(recurring??{}),...(quantities.length?{quantities,baseOption:offered}:{}),option:{...offered,cents,...(discount?{discount}:{})},items,baseCents:offered.cents,deposit,...(discount?{grossCents:gross,discountCents:gross-subtotalCents,discountBps:bps}:{})}
}
