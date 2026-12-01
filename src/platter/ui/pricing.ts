import { ui, clientEnum } from '../locales'
import { taxFields } from './taxes'
import { recurrenceEditor } from './recurring'
import { displayOptions } from '../discounts'
import { priceLineKey, type PriceSuggestions } from '../price-suggestions'
import { escape, hidden, money, proposalPath } from './shared'

const textInput = (label: string, key: string, value: unknown = '', extra = ''): string =>
  `<label>${escape(label)}<input data-pricing-field="${key}" value="${escape(value)}" ${extra}></label>`

type EditorSuggestions = PriceSuggestions & {clientId: string; version: number}

const priceRange = (low: number, high: number) => low === high ? money(low,'USD') : `${money(low)}–${money(high,'USD')}`

function lineSuggestion(line: any, suggestions?: EditorSuggestions): string {
  if (!line.catalogId || !suggestions) return ''
  const suggestion = suggestions.byLine.get(priceLineKey(line)), segment = escape(suggestions.segment)
  const summary = '<summary>Price suggestion from history</summary>'
  if (!suggestion) return `<details class="quiet-disclosure" data-price-suggestion>${summary}<p>${segment ? `No decided proposals match this catalog item and unit in the ${segment} segment.` : 'Assign a client segment to compare historical prices.'}</p></details>`
  const examples = suggestion.examples.map(example => {
    const href = `${proposalPath(example.id)}&pricingRevision=${example.revision}#revision-pricing`
    return `<li><a href="${escape(href)}">${escape(example.title)} · revision ${example.revision}</a> · ${example.outcome === 'won' ? 'Won' : 'Lost'} · ${priceRange(example.low,example.high)}</li>`
  }).join('')
  return `<details class="quiet-disclosure" data-price-suggestion>${summary}
    <p><strong>Suggested unit-price range</strong> ${priceRange(suggestion.low,suggestion.high)}</p>
    <p>${suggestion.sampleSize} matching ${suggestion.sampleSize === 1 ? 'proposal' : 'proposals'} · ${segment} · per ${escape(line.unit)}. The range uses unit prices before discounts and tax.</p>
    <ul>${examples}</ul>
    <p>Confirm to save the midpoint as this line’s unit price.</p>
    <button type="button" class="secondary" data-confirm-unit-price="${(suggestion.suggestedCents / 100).toFixed(2)}" data-suggested-unit="${escape(line.unit)}">Confirm ${money(suggestion.suggestedCents,'USD')} and save revision</button>
    <p data-price-suggestion-status role="status" hidden></p></details>`
}

function lineEditor(line: any = {}, suggestions?: EditorSuggestions): string {
  return `<fieldset data-pricing-line${line.lineTotalCents!==undefined?' data-saved-line':''}><legend>Line item</legend><input type="hidden" data-pricing-field="incomeAccount" value="${escape(line.incomeAccount??'')}"><input type="hidden" data-pricing-field="catalogId" value="${escape(line.catalogId??'')}">${textInput('Item name', 'name', line.name, 'required maxlength="200"')}
    <label>Description<textarea data-pricing-field="description" rows="3" maxlength="2000">${escape(line.description)}</textarea></label>
    ${textInput('Quantity', 'quantity', line.quantity ?? '1', 'required inputmode="decimal" pattern="(?=.*[1-9])[0-9]+([.][0-9]{1,3})?" title="Enter a positive quantity with up to three decimal places, at most 1000000."')}
    ${textInput('Unit', 'unit', line.unit, 'required maxlength="40" placeholder="e.g. hours, guests, items"')}
    ${textInput('Unit price in USD', 'unitPrice', line.unitPrice, 'required inputmode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" title="Enter a USD amount with up to two decimal places, at most 10000000."')}
    ${lineSuggestion(line, suggestions)}
    ${recurrenceEditor(line,'pricing')}${taxFields(line,'pricing')}
    ${textInput('Group (optional)', 'group', line.group, 'maxlength="200"')}
    ${textInput('Line discount (%)', 'discountPercent', (line.discountBps??0)/100, 'inputmode="decimal"')}
    ${textInput('Line discount in USD', 'discountAmount', ((line.discountFixedCents??0)/100).toFixed(2), 'inputmode="decimal"')}
    ${textInput('Group discount (%) — enter once per group', 'groupDiscountPercent', (line.groupDiscountBps??0)/100, 'inputmode="decimal"')}
    ${textInput('Group discount in USD — enter once per group', 'groupDiscountAmount', ((line.groupDiscountFixedCents??0)/100).toFixed(2), 'inputmode="decimal"')}
    <button type="button" class="secondary" data-pricing-action="remove-line">Remove line item</button></fieldset>`
}

function tableEditor(table: any = {}, suggestions?: EditorSuggestions): string {
  return `<fieldset data-pricing-table><legend>Pricing table</legend>${textInput('Table name', 'name', table.name, 'required maxlength="200"')}
    <div data-pricing-lines>${(table.lines ?? []).map((line: any) => lineEditor(line, suggestions)).join('')}</div>
    <div class="actions"><button type="button" class="secondary" data-pricing-action="add-line">Add line item</button>
    <button type="button" class="secondary" data-pricing-action="remove-table">Remove table</button></div></fieldset>`
}

export function pricingEditor(options: any[], suggestions?: EditorSuggestions): string {
  const tables = options.flatMap(option => (option.tables ?? []).map((table: any) => ({ ...table, optionId: option.id })))
  return `<div data-pricing-editor${suggestions ? ` data-suggestion-client="${escape(suggestions.clientId)}" data-suggestion-version="${escape(suggestions.version)}"` : ''}>${hidden('pricingTables', JSON.stringify(tables))}
    <div hidden data-pricing-enhancement><fieldset disabled data-pricing-controls><legend>Pricing tables</legend>
    <p>Add tables for itemised pricing. A package with tables uses their combined total. Totals are calculated when you save.</p>
    ${(options.length?options:[{id:'one'},{id:'two'}]).map((option:any,index:number)=>`<fieldset data-pricing-option="${escape(option.id)}"><legend>${escape(option.label||`Option ${index+1}`)}</legend><p data-pricing-derived hidden>The package price is calculated from its pricing tables.</p><div data-pricing-tables>${(option.tables??[]).map((table: any) => tableEditor(table, suggestions)).join('')}</div><button type="button" class="secondary" data-pricing-action="add-table">Add table</button></fieldset>`).join('')}
    <p data-pricing-confirmation role="status" aria-live="polite"></p><p class="muted" data-pricing-status role="status" aria-live="polite"></p></fieldset></div>
    <template data-pricing-option-template><fieldset data-pricing-option=""><legend>Package</legend><p data-pricing-derived hidden>The package price is calculated from its pricing tables.</p><div data-pricing-tables></div><button type="button" class="secondary" data-pricing-action="add-table">Add table</button></fieldset></template>
    <template data-pricing-table-template>${tableEditor({ lines: [{}] })}</template>
    <template data-pricing-line-template>${lineEditor()}</template>
    <script src="/pricing.js" defer></script></div>`
}

function lineDetails(line: any, currency: string): string {
  return ui`<li><article><strong>${escape(line.name)}</strong>${line.description ? `<p class="preserve">${escape(line.description)}</p>` : ''}
    <dl><dt>Quantity</dt><dd>${escape(line.quantity)}</dd><dt>Unit</dt><dd>${escape(line.unit || '—')}</dd>
    ${line.unitPrice!==undefined?ui`<dt>Unit price</dt><dd>${money(Number(line.unitPrice) * 100, currency)}</dd>`:''}
    ${line.group ? ui`<dt>Group</dt><dd>${escape(line.group)}</dd>` : ''}
    ${line.discountBps||line.discountFixedCents?ui`<dt>Line discount</dt><dd>${escape((line.discountBps??0)/100)}% and ${money(line.discountFixedCents??0,currency)}</dd>`:''}${line.groupDiscountBps||line.groupDiscountFixedCents?ui`<dt>Group discount</dt><dd>${escape((line.groupDiscountBps??0)/100)}% and ${money(line.groupDiscountFixedCents??0,currency)} once for ${escape(line.group)}</dd>`:''}${line.recurrence?ui`<dt>Recurring terms</dt><dd>${escape(clientEnum(line.recurrence.interval))} · ${line.recurrence.term} installments from ${escape(line.recurrence.startsOn)}</dd>`:""}<dt>${line.recurrence?ui("Term total"):ui("Line total")}</dt><dd>${money(line.lineTotalCents, currency)}</dd></dl></article></li>`
}

export function pricingTables(options: any[], currency: string): string {
  return displayOptions(options).filter(option => option.tables?.length).map(option => ui`<section data-pricing-display>
    <h3>${escape(option.label)} pricing</h3>${option.tables.map((table: any) => ui`<section>
      <h4>${escape(table.name)}</h4><ul class="records">${table.lines.map((line: any) => lineDetails(line, currency)).join('')}</ul>
      ${table.groups?.length ? `<dl>${table.groups.map((group: any) => ui`<dt>${escape(group.name || ui('Ungrouped'))} subtotal</dt><dd>${money(group.subtotalCents, currency)}</dd>`).join('')}</dl>` : ''}
      <p><strong>Table subtotal: ${money(table.subtotalCents, currency)}</strong></p></section>`).join('')}
    <p class="option-price">Package grand total: ${money(option.cents, currency)}</p></section>`).join('')
}
