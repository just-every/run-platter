import { ui, renderingLocale } from '../locales'
import type { PriceLine, PriceTable } from '../pricing'
import { paymentTerms } from '../payment-terms'
import { companyPricesSentence, isCompanyTax } from '../company-tax'
import { optionTax, packageTotal } from '../taxes'
import { documentOf } from '../documents/blocks'
import { variableCondition, variableVisible } from '../variables'
import { sectionConditions } from '../conditional'
import { date, escape, form, hidden, money, panel, proposalPath } from './shared'

function draftVisibility(condition: string, values: Record<string, string> = {}) {
 const match = variableCondition(condition)
 if (!match) return ''
 const [, name, required] = match
 const status = variableVisible(condition, values) ? 'Shown' : 'Hidden'
 const choice = !Object.hasOwn(values, name) ? 'unfilled' : values[name] === '' ? 'cleared' : `“${values[name]}”`
 return `${status} · ${name} requires ${required === '' ? 'an empty value' : `“${required}”`}${name.startsWith('Custom.') ? ` (saved value ${choice})` : ''}`
}

function documentSummary(row:any,doc:ReturnType<typeof documentOf>,draftHistory:boolean){return [doc.brand?`Brand: ${doc.brand.name} · ${doc.brand.font} · accent ${doc.brand.accent} · text ${doc.brand.ink} · paper ${doc.brand.paper} · default cover ${doc.brand.cover}`:'Default document style',...doc.blocks.map((b,i)=>[`${i+1}. ${b.title||b.type.replaceAll('_',' ')}`,b.text,b.second,b.alt,b.type==='field'?`${b.required?'Required':'Optional'} ${b.fieldKind} field · Client recipient`:b.type==='signature'?'Typed signature · Client recipient':'',b.type==='pricing'?`${(row.options??[]).find((o:any)=>o.id===b.optionId)?.label??'Package'} pricing table ${(b.tableIndex??0)+1}`:'',b.condition?(draftHistory&&draftVisibility(b.condition,doc.merge?.values))||'Visible only for '+(b.condition.startsWith('item:')?(row.options??[]).flatMap((o:any)=>o.optionalItems??[]).find((i:any)=>'item:'+i.id===b.condition)?.label??'the selected optional item':(row.options??[]).find((o:any)=>o.id===b.condition)?.label??'the selected package'):''].filter(Boolean).join('\n'))].join('\n\n')}

type Change = [label: string, before: unknown, after: unknown, location?: string]

function tableChanges(label: string, before: PriceTable[], after: PriceTable[], currency: string, draftHistory: boolean): Change[] {
 const line = (l: PriceLine) => `${l.group}: ${l.name} — ${l.description} — ${l.quantity} ${l.unit} × ${l.unitPrice} = ${money(l.lineTotalCents,currency)}`
 // Saved lines have no stable IDs. Compare positions within matching draft tables,
 // keeping whole-table context for structural edits and client offers.
 if (draftHistory && before.length === after.length && before.every((t,i) =>
   t.name === after[i].name && t.lines.length === after[i].lines.length)) {
  return before.flatMap((table,i) => table.lines.map((item,j): Change =>
   [label, line(item), line(after[i].lines[j]), `${table.name} · #${j+1}`]))
 }
 const detail = (tables: PriceTable[]) => tables.map(t => t.name+'\n'+t.lines.map(line).join('\n')).join('\n') || 'No pricing tables'
 return [[label, detail(before), detail(after)]]
}

export function changes(before: any, after: any, draftHistory = false): string {
 const rows: Change[] = [ ['Payment schedule',JSON.stringify(paymentTerms(before)),JSON.stringify(paymentTerms(after))], ['Title', before.title, after.title], ['Scope', before.scope, after.scope], ['Terms',before.terms??'',after.terms??''], ['Client', before.client_id, after.client_id], ['Deposit percentage', before.deposit_bps / 100, after.deposit_bps / 100] ]
 for(const section of ['scope','terms'] as const)rows.push([section+' visibility',sectionConditions(before.section_conditions)[section]??'Every option',sectionConditions(after.section_conditions)[section]??'Every option'])
 const previousDoc = documentOf(before), currentDoc = documentOf(after)
 if (JSON.stringify(previousDoc) !== JSON.stringify(currentDoc)) {
  const old = documentSummary(before, previousDoc, draftHistory)
  const next = documentSummary(after, currentDoc, draftHistory)
  const variablesChanged = draftHistory && JSON.stringify(previousDoc.merge) !== JSON.stringify(currentDoc.merge)
  const detail = variablesChanged ? ' (reusable text or visibility changed)' : ' (media or recipient binding changed)'
  rows.push(['Document blocks and brand', old, next + (old === next ? detail : '')])
 }
 const ids = new Set([...before.options, ...after.options].map((option: any) => option.id))
 for (const id of ids) {
  const labelId=renderingLocale()==='en'?id:id==='one'?'1':id==='two'?'2':id
  const old = before.options.find((option: any) => option.id === id), next = after.options.find((option: any) => option.id === id)
  if (JSON.stringify(old?.tables ?? []) !== JSON.stringify(next?.tables ?? [])) {
   rows.push(...tableChanges(`Option ${labelId} pricing tables`, old?.tables ?? [], next?.tables ?? [], after.currency, draftHistory))
  }
  if(JSON.stringify(old?.optionalItems??[])!==JSON.stringify(next?.optionalItems??[])){const detail=(o:any)=>(o?.optionalItems??[]).map((x:any)=>`${x.label}: ${money(x.unitCents,after.currency)} × ${x.quantity} (${x.min}–${x.max}, ${x.editable?'client-editable':'fixed'})`).join('\n')||'No optional items';rows.push([`Option ${labelId} optional items`,detail(old),detail(next)])}
  rows.push([`Option ${labelId} label`, old?.label ?? ui('Not offered'), next?.label ?? ui('Not offered')], [`Option ${labelId} price`, old ? money(packageTotal(old), before.currency ?? 'AUD') : ui('Not offered'), next ? money(packageTotal(next), after.currency ?? 'AUD') : ui('Not offered')])
 }
 const taxes=[before,after].map(row=>{const tax=optionTax(row.options);return isCompanyTax(tax)?companyPricesSentence(tax,row.currency??'AUD'):''})
 if(taxes[0]!==taxes[1])rows.push(['VAT or GST',taxes[0]||'None',taxes[1]||'None'])
 const fileRefs=(value:any)=>typeof value==='string'?JSON.parse(value):value??[]
 const files=(value:any)=>fileRefs(value).map((f:any)=>`${f.filename} (${f.size} bytes)`).join('\n')||'No attachments'
 if(JSON.stringify(fileRefs(before.attachments))!==JSON.stringify(fileRefs(after.attachments)))rows.push(['Attachments',files(before.attachments),files(after.attachments)+(files(before.attachments)===files(after.attachments)?' (new file version)':'')])
 const changed = rows.filter(([label, before, value]) => before !== value && !after.hiddenSections?.includes(label.toLowerCase()))
 return changed.length ? `<dl>${changed.map(([label, before, after, location]) => `<dt>${escape(ui(label))}${location ? '<br>'+escape(location) : ''}</dt><dd class="preserve"><del>${escape(before)}</del><br><ins>${escape(after)}</ins></dd>`).join('')}</dl>` : ui('<p>No content or price changes.</p>')
}

export function historyPanel(state: any, proposal: any, selection: URLSearchParams): string {
 const revisions = (state.revisions ?? []).filter((row: any) => row.proposal_id === proposal.id)
 const editable = ['draft', 'approved'].includes(proposal.status) && proposal.canEdit
 // The version tracks autosaves. The clicked button must keep its historical target.
 const list = `<ol class="records">${revisions.map((row: any) => `<li><article><h3>Revision ${escape(row.revision)}</h3><p>${escape(String(row.prepared_by).startsWith('agent:') ? `Agent · ${(state.agentKeys ?? []).find((k: any) => 'agent:' + k.id === row.prepared_by)?.label ?? 'key ' + String(row.prepared_by).slice(6)}` : row.prepared_by)} · ${date(row.prepared_at)}</p>${editable && row.revision < proposal.revision ? form('proposal.restore', proposalPath(proposal.id), hidden('id', proposal.id) + hidden('version', proposal.version) + `<button name="revision" value="${escape(row.revision)}">Restore revision ${escape(row.revision)}</button>`) : ''}</article></li>`).join('')}</ol>`
 const from = Number(selection.get('from') ?? revisions.at(-1)?.revision), to = Number(selection.get('to') ?? proposal.revision)
 const options = (selected: number) => revisions.map((row: any) => `<option value="${escape(row.revision)}"${row.revision === selected ? ' selected' : ''}>Revision ${escape(row.revision)}</option>`).join('')
 const compare = `<form method="get" action="/app/proposal">${hidden('id', proposal.id)}<label>Compare from<select name="from">${options(from)}</select></label><label>Compare to<select name="to">${options(to)}</select></label><button>Compare revisions</button></form>`
 const before = revisions.find((row: any) => row.revision === from), after = revisions.find((row: any) => row.revision === to)
 return panel('Revision history', list + compare + (before && after ? `<h3>Revision ${escape(from)} compared with revision ${escape(to)}</h3>${changes(before.snapshot, after.snapshot, proposal.status === 'draft')}` : '<p>Choose two saved revisions.</p>'))
}
