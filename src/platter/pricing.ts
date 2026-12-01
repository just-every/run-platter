import { taxFlags } from './taxes'
import { allocateNet, fixedDiscount, scopedNet, percentBps } from './discounts'
import { recurrenceInput, type Recurrence } from './recurring'
import { calendarDate } from './expiry-time'
import { dollars, need, text } from './model'

export interface PriceLine {
 incomeAccount?:string; taxable?:boolean; taxCode?:string; catalogId?:string; recurrence?:Recurrence; name: string; description: string; quantity: string; unit: string; unitPrice: string; group: string; lineTotalCents: number; grossCents?:number; discountBps?:number; discountFixedCents?:number; groupDiscountBps?:number; groupDiscountFixedCents?:number
 minQuantity?: number; maxQuantity?: number
}
export interface PriceTable {
 name: string; lines: PriceLine[]; groups: { name: string; subtotalCents: number }[]; subtotalCents: number; thresholdBps?:number
}
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)
const boundedTotal = (value: bigint) => {
 need(value <= 1000000000n, 'Package total must not exceed $10,000,000')
 return Number(value)
}

const quantityText = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : ''

function wholeQuantity(value: unknown) {
 const written = quantityText(value)
 need(/^\d{1,7}$/.test(written), 'Quantity limits must be positive whole numbers')
 const quantity = Number(written)
 need(quantity >= 1 && quantity <= 1000000, 'Quantity limits must be from 1 to 1,000,000')
 return quantity
}

function quantityRange(line: Record<string, any>, quantity: string) {
 if ((line.minQuantity ?? '') === '' && (line.maxQuantity ?? '') === '') return {}
 const minQuantity = wholeQuantity(line.minQuantity), maxQuantity = wholeQuantity(line.maxQuantity)
 const defaultQuantity = wholeQuantity(quantity)
 need(minQuantity <= defaultQuantity && defaultQuantity <= maxQuantity, 'Default quantity must be within its minimum and maximum')
 return { minQuantity, maxQuantity }
}

/** Quantity is thousandths of a unit; round each extended line half up to a cent. */
export function tableInputs(input: unknown): any[] {
 let tables: unknown = input ?? []
 if (typeof tables === 'string') { try { tables = JSON.parse(tables) } catch { need(false, 'Invalid pricing tables') } }
 need(Array.isArray(tables), 'Pricing tables must be a list')
 return tables
}

export function pricedOptions(options: { id: string; label: string; cents: number; discountBps?:number; discountFixedCents?:number; concealDiscount?:boolean; discountExpiresOn?:string }[], input: unknown) {
 const tables=tableInputs(input)
 const priced = options.map(option => ({ ...option, tables: [] as PriceTable[] }))
 for (const table of tables) {
  need(object(table), 'Invalid pricing table')
  const option = priced.find(option => option.id === table.optionId)
  need(option, 'Choose a package for each pricing table')
  need(Array.isArray(table.lines) && table.lines.length > 0, 'A pricing table needs at least one line')
  const groups = new Map<string, number>()
  const lines: PriceLine[] = table.lines.map((line: unknown) => {
   need(object(line), 'Invalid pricing line')
   const quantity = quantityText(line.quantity)
   need(/^\d{1,7}(\.\d{1,3})?$/.test(quantity), 'Quantity must be positive with at most three decimal places')
   const [whole, fraction = ''] = quantity.split('.')
   const mills = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'))
   need(mills > 0n && mills <= 1000000000n, 'Quantity must be from 0.001 to 1,000,000')
   const cents = dollars(line.unitPrice)
   const recurring=recurrenceInput(line),grossCents = boundedTotal(((mills * BigInt(cents) + 500n) / 1000n)*BigInt(recurring.recurrence?.term??1)),discountBps=percentBps(line.discountPercent,'a line discount'),discountFixedCents=fixedDiscount(line.discountAmount),groupDiscountBps=percentBps(line.groupDiscountPercent,'a group discount'),groupDiscountFixedCents=fixedDiscount(line.groupDiscountAmount),lineTotalCents=scopedNet(grossCents,discountBps,discountFixedCents)
   const description = line.description ?? '', group = line.group ?? ''
   need(typeof description === 'string' && description.length <= 2000, 'Description must be text up to 2000 characters')
   need(typeof group === 'string' && group.length <= 200, 'Group must be text up to 200 characters')
   const name = text(line.name, 'a line name'), unit = text(line.unit, 'a unit', 40)
   groups.set(group.trim(), boundedTotal(BigInt(groups.get(group.trim()) ?? 0) + BigInt(lineTotalCents)))
   const catalogId=line.catalogId===undefined||line.catalogId===''?undefined:text(line.catalogId,'a catalog reference',200)
   const incomeAccount=line.incomeAccount?text(line.incomeAccount,'an income account',100):undefined
   return { ...(incomeAccount?{incomeAccount}:{}),...taxFlags(line),...(catalogId?{catalogId}:{}),...recurring,...quantityRange(line,quantity),name, description, quantity, unit, unitPrice: (cents / 100).toFixed(2), group: group.trim(), lineTotalCents,...(discountBps||discountFixedCents||groupDiscountBps||groupDiscountFixedCents?{grossCents,discountBps,discountFixedCents,groupDiscountBps,groupDiscountFixedCents}:{}) }
  })
  let thresholdBps=Math.max(0,...lines.map(l=>l.grossCents?Math.ceil((l.grossCents-l.lineTotalCents)*10000/l.grossCents):0))
  for(const group of groups.keys()){
   const members=lines.filter(l=>l.group===group),rules=members.filter(l=>l.groupDiscountBps||l.groupDiscountFixedCents)
   if(!rules.length)continue
   need(group.length>0,'Name a group before discounting it')
   const rule=rules[0];need(rules.every(l=>l.groupDiscountBps===rule.groupDiscountBps&&l.groupDiscountFixedCents===rule.groupDiscountFixedCents),'Use the same discount for each entry in a group')
   const amounts=members.map(l=>l.lineTotalCents),net=scopedNet(amounts.reduce((n,v)=>n+v,0),rule.groupDiscountBps??0,rule.groupDiscountFixedCents??0),allocation=allocateNet(amounts,net)
   thresholdBps=Math.max(thresholdBps,amounts.reduce((n,v)=>n+v,0)?Math.ceil((amounts.reduce((n,v)=>n+v,0)-net)*10000/amounts.reduce((n,v)=>n+v,0)):0)
   members.forEach((line,i)=>{line.grossCents??=line.lineTotalCents;line.lineTotalCents=allocation[i]});groups.set(group,net)
  }
  const subtotalCents = boundedTotal(lines.reduce((sum, line) => sum + BigInt(line.lineTotalCents), 0n))
  option.tables.push({ ...(thresholdBps?{thresholdBps}:{}),name: text(table.name, 'a table name'), lines, groups: [...groups].map(([name, subtotalCents]) => ({ name, subtotalCents })), subtotalCents })
 }
 return priced.map(({ tables, ...option }) => {
  const {discountBps=0,discountFixedCents=0,...publicOption}=option,gross=tables.length?boundedTotal(tables.reduce((sum,table)=>sum+BigInt(table.subtotalCents),0n)):option.cents,cents=scopedNet(gross,discountBps,discountFixedCents),pricingGrossCents=tables.reduce((n,t)=>n+t.lines.reduce((m,l)=>m+(l.grossCents??l.lineTotalCents),0),0)
  need(cents>0,'Package total after discount must be at least $0.01')
  return {...publicOption,cents,...(tables.length?{tables}:{}),...(pricingGrossCents>gross?{pricingGrossCents}:{}),...(discountBps||discountFixedCents?{discount:{bps:discountBps,grossCents:gross,cents:gross-cents,...(discountFixedCents?{fixedCents:discountFixedCents}:{})}}:{})}
 })
}

/** Lossless editable input reconstructed from a frozen or current option set. */
export function pricingInput(options: any[]) {
 return options.flatMap(option => (option.tables ?? []).map((table: PriceTable) => ({
  optionId: option.id, name: table.name,
  lines: table.lines.map(({ incomeAccount,taxable,taxCode,catalogId,recurrence,name, description, quantity, unit, unitPrice, group, minQuantity, maxQuantity, discountBps, discountFixedCents, groupDiscountBps, groupDiscountFixedCents }) => ({ ...(incomeAccount?{incomeAccount}:{}),...taxFlags({taxable,taxCode}),...(catalogId?{catalogId}:{}),...(recurrence?{recurrence}:{}),...(minQuantity!==undefined?{minQuantity,maxQuantity}:{}),name, description, quantity, unit, unitPrice, group,...(discountBps||discountFixedCents||groupDiscountBps||groupDiscountFixedCents?{discountPercent:(discountBps??0)/100,discountAmount:((discountFixedCents??0)/100).toFixed(2),groupDiscountPercent:(groupDiscountBps??0)/100,groupDiscountAmount:((groupDiscountFixedCents??0)/100).toFixed(2)}:{}) })),
 })))
}

type QuantityChoice = { tableIndex: number; lineIndex: number; quantity: number }
export const hasAdjustableLines = (option: { tables?: PriceTable[] }) =>
 Boolean(option.tables?.some(table => table.lines.some(line => line.minQuantity !== undefined)))

export function requiredQuantityLimit(option: { tables?: PriceTable[] }, limit: 'minQuantity' | 'maxQuantity') {
 return (option.tables ?? []).flatMap((table, tableIndex) => table.lines.flatMap((line, lineIndex) => {
  const quantity = line[limit]
  return quantity === undefined ? [] : [{tableIndex, lineIndex, quantity}]
 }))
}

/** References are scoped to the selected package and its exact revision. */
export function requiredLinePricing(option: any, input: unknown) {
 need(Array.isArray(input), 'Required-line quantities must be a list')
 const choices = new Map<string, number>()
 for (const choice of input) {
  need(object(choice) && Number.isSafeInteger(choice.tableIndex) && Number.isSafeInteger(choice.lineIndex), 'Choose an adjustable pricing line')
  const line: PriceLine | undefined = option.tables?.[choice.tableIndex]?.lines[choice.lineIndex]
  const key = `${choice.tableIndex}.${choice.lineIndex}`
  need(line?.minQuantity !== undefined && line.maxQuantity !== undefined && !choices.has(key), 'Choose each adjustable pricing line at most once')
  const raw = quantityText(choice.quantity), quantity = Number(raw)
  need(/^\d{1,7}$/.test(raw) && quantity >= line.minQuantity && quantity <= line.maxQuantity, `Quantity for ${line.name} must be a whole number from ${line.minQuantity} to ${line.maxQuantity}`)
  choices.set(key, quantity)
 }
 const quantities: QuantityChoice[] = []
 let changed = false
 if (hasAdjustableLines(option)) {
  (option.tables as PriceTable[]).forEach((table, tableIndex) => table.lines.forEach((line, lineIndex) => {
   if (line.minQuantity === undefined) return
   const defaultQuantity = Number(line.quantity)
   const quantity = choices.get(`${tableIndex}.${lineIndex}`) ?? defaultQuantity
   quantities.push({tableIndex, lineIndex, quantity})
   changed ||= quantity !== defaultQuantity
  }))
 }
 if (!changed) return { option, quantities }
 const tables = pricingInput([option])
 for (const {tableIndex, lineIndex, quantity} of quantities) tables[tableIndex].lines[lineIndex].quantity = String(quantity)
 const {tables: _tables, discount, pricingGrossCents: _gross, ...base} = option
 const [priced] = pricedOptions([{...base, discountBps: discount?.bps, discountFixedCents: discount?.fixedCents}], tables)
 return { option: priced, quantities }
}

export const requiredGross = (option: any) => BigInt(option.pricingGrossCents ?? option.discount?.grossCents ?? option.cents)

export function maximumRequiredGross(option: any): bigint {
 let gross = requiredGross(option)
 for (const table of (option.tables ?? []) as PriceTable[]) for (const line of table.lines) {
  if (line.maxQuantity !== undefined) gross += BigInt(line.maxQuantity - Number(line.quantity)) * BigInt(dollars(line.unitPrice)) * BigInt(line.recurrence?.term ?? 1)
 }
 return gross
}

/** Native package input; historical two-option commands remain valid. */
export function packageInputs(input: unknown, tables: any[]) {
 let packages: any = input
 if (typeof packages === 'string') { try { packages = JSON.parse(packages) } catch { need(false, 'Invalid packages') } }
 need(Array.isArray(packages) && packages.length > 0, 'Offer at least one package')
 const ids = new Set<string>()
 return packages.map((item: any) => {
  need(object(item), 'Invalid package')
  const id = text(item.id, 'a package id', 80)
  need(/^[a-zA-Z0-9_-]+$/.test(id) && !ids.has(id), 'Package ids must be unique letters, numbers, hyphens or underscores')
  ids.add(id)
  const optional = item.optionalItems ?? []
  need(Array.isArray(optional), 'Optional items must be a list')
  const itemIds = new Set<string>()
  const optionalItems = optional.map((extra: any) => {
   need(object(extra), 'Invalid optional item')
   const id = text(extra.id, 'an optional-item id', 80)
   need(/^[a-zA-Z0-9_-]+$/.test(id) && !itemIds.has(id), 'Optional-item ids must be unique letters, numbers, hyphens or underscores')
   itemIds.add(id)
   const integer = (value: unknown) => { need(/^\d+$/.test(String(value)), 'Quantity limits must be positive whole numbers'); const n = Number(value); need(Number.isSafeInteger(n) && n >= 1 && n <= 1000000, 'Quantity limits must be from 1 to 1,000,000'); return n }
   const min = integer(extra.min), max = integer(extra.max), quantity = integer(extra.quantity)
   need(min <= quantity && quantity <= max, 'Default quantity must be within its minimum and maximum')
   need(typeof extra.editable === 'boolean', 'Choose whether quantity is client-editable')
   return { ...taxFlags(extra),...recurrenceInput(extra),id, label: text(extra.label, 'an optional-item name'), unitCents: dollars(extra.unitPrice), min, max, quantity, editable: extra.editable }
  })
  const discountBps=percentBps(item.discountPercent,'a package discount',9999)
  const discountFixedCents=fixedDiscount(item.discountAmount)
  need(item.showDiscount===undefined||[true,false,'yes','no'].includes(item.showDiscount),'Choose whether to show discounts')
  const concealDiscount=item.showDiscount===false||item.showDiscount==='no',discountExpiresOn=item.discountExpiresOn?calendarDate(item.discountExpiresOn):undefined
  return { ...taxFlags(item),...(concealDiscount?{concealDiscount:true}:{}),...(discountExpiresOn?{discountExpiresOn}:{}),...(discountBps?{discountBps}:{}),...(discountFixedCents?{discountFixedCents}:{}),id, label: text(item.label, 'a package name'), cents: tables.some(t => t?.optionId === id) ? 1 : dollars(item.price, 'package:' + id), ...(optionalItems.length ? { optionalItems } : {}) }
 })
}

export const editablePackages = (options: any[]) => options.map(option => ({ ...taxFlags(option),id: option.id, label: option.label,showDiscount:option.concealDiscount?'no':'yes',discountExpiresOn:option.discountExpiresOn??'', price: ((option.discount?.grossCents??option.cents) / 100).toFixed(2),discountPercent:((option.discount?.bps??0)/100).toString(),discountAmount:((option.discount?.fixedCents??0)/100).toFixed(2), optionalItems: (option.optionalItems ?? []).map((item: any) => ({ ...item, unitPrice: (item.unitCents / 100).toFixed(2) })) }))
