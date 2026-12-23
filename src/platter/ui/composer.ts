import { companyTaxEditor, taxEditor, taxFields } from './taxes'
import { isCompanyTax } from '../company-tax'
import { optionTax, packageTotal } from '../taxes'
import { currencySign, firstRelease } from '../currency'
import { variableCondition } from '../variables'
import { depositCents, paymentTerms, upFront } from '../payment-terms'
import { scheduleEditor } from './payment-terms'
import { catalogShelf } from './catalog-shelf'
import { editablePackages } from '../pricing'
import { optionalEditor } from './packages'
import { pricingEditor } from './pricing'
import { sectionConditions } from '../conditional'
import { proposalReferenceLabel, proposalReferenceLimit } from '../customization'
import type { DiscoveryNote } from '../discovery'
import { area, balanceLabel, date, escape, field, form, hidden, money, panel, proposalPath, taxNote, type Feedback } from './shared'

// The tier composer (owner pick A): the offer's priced packages as live columns beside the scope they share,
// the proposal's details under them, and a receipt that sums what the client will choose between.
export type ComposerMode = 'prepare' | 'revise' | 'negotiate'

const depositOf = (option: any, bps: number, currency?: string,terms?:any) => option ? money(depositCents(packageTotal(option),bps,terms),currency === 'USD' ? undefined : currency) : '—'

// The tier figure is set as text over its field ("$4,200.00"); focusing the field shows the editable value.
const figure = (option: any) => option?.cents ? money(option.cents) : ''
const ordinal = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']

function clientOptions(list: any[], selected: unknown): string {
  const shared = (name: string) => list.filter(client => client.name === name).length > 1
  return '<option value="">Choose a client</option>' + list.map(client => `<option value="${escape(client.id)}" data-email="${escape(client.email)}"${client.id === selected ? ' selected' : ''}>${escape(client.name)}${shared(client.name) ? ` — ${escape(client.email)}` : ''}</option>`).join('')
}

export function discoveryComposer(state: any, feedback?: Feedback): string {
  const input = feedback?.command === 'proposal.prepare-discovery' ? feedback.input ?? {} : undefined
  const fields = `<label>Discovery client<select name="discoveryClientId" required>${clientOptions(state.clients, input?.discoveryClientId)}</select></label>`
    + field('Discovery proposal title', 'discoveryTitle', input?.discoveryTitle, 'required maxlength="200"')
    + field('Discovery deposit percentage', 'discoveryDeposit', input?.discoveryDeposit ?? '25', 'required inputmode="decimal"')
  const notes = area('Timestamped discovery notes', 'discoveryNotes', input?.discoveryNotes, 'required rows="6" maxlength="10000" aria-describedby="discovery-note-format"')
  const instructions = '<p id="discovery-note-format">Paste one request or scope note per line, starting with a timestamp such as <code>[04:12]</code>. For a priced request, enter one full item name or SKU from your <a href="/app/catalog">priced catalog</a>. Both packages include required items. Prefix extras with <code>Optional:</code> to add them to the expanded package. Use <code>Assumption:</code> or <code>Exclusion:</code> for scope notes.</p>'
    + '<p>Each priced line starts at one unit. To specify a quantity, write <code>2 x SKU</code>. For a recurring item, end the line with <code>; 12 installments from 2027-01-01</code>.</p>'
  return `<details class="panel"${input ? ' open' : ''}><summary>Draft from discovery notes</summary>${form('proposal.prepare-discovery', '/app', fields + instructions + notes + '<button>Create priced draft</button>')}</details>`
}

export function discoveryReview(state: any, proposalId: string): string {
  const sources: DiscoveryNote[] | undefined = state.revisions?.find((revision: any) => revision.proposal_id === proposalId && revision.revision === 1)?.discoveryNotes
  if (!sources) return ''
  const row = (note: DiscoveryNote) => `<li><strong>[${escape(note.timestamp)}]</strong> ${escape(note.text)}${note.unmatched ? ' · ' + escape(note.unmatched) : ''}</li>`
  const unmatched = sources.filter(note => note.unmatched)
  return panel('Discovery notes review', '<h3>Unmatched requests</h3>'
    + (unmatched.length ? '<ul>' + unmatched.map(row).join('') + '</ul>' : '<p>None.</p>')
    + '<details><summary>Source notes used for the first revision</summary><ul>'
    + sources.filter(note => !note.unmatched).map(row).join('') + '</ul></details>')
}

/** One priced column. With packages (USD) it is also a package: its own optional items and package actions. */
function tier(option: any, index: number, currency: string, bps: number | undefined, raised: boolean, formId: string, packages: boolean, terms?:any): string {
  const id = option?.id ?? '', suffix = id === 'one' ? 'One' : id === 'two' ? 'Two' : ''
  const legend = index < 0 ? 'New package' : `Option ${ordinal[index] ?? index + 1}`
  const total = option?.totalCents ?? option?.cents, deposit = option?.cents && bps !== undefined ? depositCents(total,bps,terms) : undefined
  const shown = (cents?: number) => cents === undefined ? '—' : money(cents, currency === 'USD' ? undefined : currency)
  const named = (field: string) => `${suffix ? ` name="${field}${suffix}"` : ''}${packages ? ` data-package-field="${field === 'option' ? 'label' : 'price'}"` : ''}`
  const extras = packages ? `<div class="tier-extras" data-optional-items>${(option?.optionalItems ?? []).map(optionalEditor).join('')}</div><div class="tier-actions"><button type="button" class="quiet" data-package-action="add-item">Add optional item</button><button type="button" class="quiet" data-package-action="remove-package">Remove package</button></div>` : ''
  return `<fieldset class="tier${raised ? ' raised' : ''}" data-tier="${escape(id)}"${packages ? ` data-package-id="${escape(id)}"` : ''}><legend>${legend}</legend>`
    + `<label class="tier-name">Option label<input${named('option')} value="${escape(option?.label)}" required maxlength="200" autocomplete="off"></label>`
    + `<label class="tier-price">Price${(Number(option?.discountPercent??0)>0||Number(option?.discountAmount??0)>0)?' before discount':''} in ${escape(currency)}<span class="money-field"><span class="money-sign" aria-hidden="true">${escape(currencySign(currency))}</span><input${id ? ` id="${escape(formId)}-price-${escape(id)}"` : ''}${named('price')} value="${escape(option?.price ?? '')}" required inputmode="decimal" placeholder="0.00" autocomplete="off"><span class="money-figure" aria-hidden="true">${figure((Number(option?.discountPercent??0)>0||Number(option?.discountAmount??0)>0)?{...option,cents:Math.round(Number(option.price)*100)}:option)}</span></span></label>`
    + (packages?`<label>Package discount (%)<input data-package-field="discountPercent" value="${escape(option?.discountPercent??'0')}" inputmode="decimal" aria-label="Package discount (%)"></label><label>Package discount in ${escape(currency)}<input data-package-field="discountAmount" value="${escape(option?.discountAmount??'0')}" inputmode="decimal"></label><label>Show discounts to client<select data-package-field="showDiscount"><option value="yes"${option?.showDiscount!=='no'?' selected':''}>Show discounts</option><option value="no"${option?.showDiscount==='no'?' selected':''}>Show net prices only</option></select></label><label>Discount expiry date (UTC)<input type="date" data-package-field="discountExpiresOn" value="${escape(option?.discountExpiresOn??'')}"></label>`:'')
    + (packages?taxFields(option):'')
    + `<dl class="tier-lines"><dt>Deposit at acceptance</dt><dd data-line="deposit">${shown(deposit)}</dd><dt>${balanceLabel(option)}</dt><dd data-line="balance">${shown(deposit === undefined ? undefined : total - deposit)}</dd>${option?.taxNote ? `<dt>Client pays in all</dt><dd data-line="total">${shown(total)}<br>${option.taxNote}</dd>` : ''}</dl>`
    + `<p class="chip sage tier-deposit"><span class="tick" aria-hidden="true"></span><span><output data-line="percent">${paymentTerms(terms)?.depositFixedCents!=null?'Fixed':bps === undefined ? '—' : escape(bps / 100)}</output>${paymentTerms(terms)?.depositFixedCents!=null?' deposit':'% deposit'}</span></p>${extras}</fieldset>`
}

export function composerForm(state: any, proposal: any, mode: ComposerMode, id: string, inlineButton?: string, unpriced = proposal?.options?.length === 0): string {
  const options = proposal?.options ?? []
  const currency = proposal?.currency ?? state.workspaceCurrency ?? 'USD'
  const bps = proposal ? Number(proposal.deposit_bps) : undefined
  // The option names the client; its email shows under the field so nothing is cut at the chevron.
  const list = state.clients ?? []
  const clients = clientOptions(list, proposal?.client_id)
  const command = mode === 'negotiate' ? 'proposal.negotiate' : mode === 'revise' ? 'proposal.revise' : 'proposal.prepare'
  const identity = proposal ? hidden('id', proposal.id) + hidden('version', proposal.version) : ''
  if (unpriced) {
    const body = identity + hidden('documentType', 'unpriced') +
      `<div class="details-row"><label>Client<select name="clientId" required>${clients}</select></label>` +
      field('Document title', 'title', proposal?.title, 'required maxlength="200"') + '</div>' +
      area('Document text', 'scope', proposal?.scope, 'rows="7" maxlength="10000"') +
      area('Terms', 'terms', proposal?.terms, 'rows="3" maxlength="10000"') +
      (inlineButton ? `<div class="composer-actions"><button>${inlineButton}</button></div>` : '')
    return form(command, proposal ? proposalPath(proposal.id) : '/app?compose=document', body)
      .replace('<form ', `<form id="${escape(id)}" class="composer" `)
  }
  const chosen = list.find((c: any) => c.id === proposal?.client_id)
  const conditions = sectionConditions(proposal?.section_conditions)
  const packages = !firstRelease(currency, state.workspaceCurrency ?? 'USD')
  const shown = (packages ? (options.length ? editablePackages(options).map((o, i) => ({ ...o, cents: options[i].cents, tables: options[i].tables, totalCents: packageTotal(options[i]), taxNote: taxNote(options[i], currency) })) : [{ id: 'one' }, { id: 'two' }]) : [0, 1].map(i => options[i] ? { ...options[i], price: (options[i].cents / 100).toFixed(2) } : { id: ['one', 'two'][i] }))
  // An optional item offered by several packages under one id is one condition: shown while the client adds it.
  const extras = [...new Map(shown.flatMap((o: any) => (o.optionalItems ?? []).map((x: any) => [x.id, x.label]))).entries()]
  const visibility = (section: 'scope' | 'terms') => `<label class="visibility">${section === 'scope' ? 'Scope' : 'Terms'} visibility<select name="${section}Option"><option value="">Every option</option>${shown.map((o: any) => `<option value="${escape(o.id)}"${conditions[section] === o.id ? ' selected' : ''}>Only ${escape(o.label || 'option ' + o.id)}</option>`).join('')}<option value="variable"${conditions[section]&&variableCondition(conditions[section]!)?' selected':''}>Variable value</option>${extras.map(([item, label]) => `<option value="item:${escape(item)}"${conditions[section] === 'item:' + item ? ' selected' : ''}>Only with ${escape(label)}</option>`).join('')}</select></label><label>Visibility variable name<input name="${section}Variable" value="${escape(variableCondition(conditions[section]??'')?.[1]??'')}" maxlength="100"></label><label>Required variable value<input name="${section}VariableValue" value="${escape(variableCondition(conditions[section]??'')?.[2]??'')}" maxlength="200"></label>`
  const columns = shown.map((o: any, i: number) => tier(o, i, currency, bps, i === Math.min(1, shown.length - 1), id, packages,proposal)).join('')
    + `<div class="tier scope-tier">${area('Scope of work', 'scope', proposal?.scope, 'required rows="5"')}${area('Terms', 'terms', proposal?.terms ?? '', 'rows="2"')}<div class="visibility-row">${visibility('scope')}${visibility('terms')}</div></div>`
  // Main's packages editor (packages.js) works on these columns: it adds and removes packages and their optional items.
  const tiers = packages ? `<div data-packages-editor><input type="hidden" data-packages-payload><div class="tiers" data-packages>${columns}</div>`
    + `<div class="packages-foot"><button type="button" class="quiet" data-package-action="add-package">Add package</button><p class="muted">Offer one or more packages. Optional items start unselected; the client can add them and review the server total before accepting.</p><p class="muted" role="status" data-packages-status></p></div>`
    + `<template data-package-template>${tier(undefined, -1, currency, bps, false, id, true)}</template><template data-optional-template>${optionalEditor()}</template><script src="/packages.js" defer></script></div>`
    : `<div class="tiers">${columns}</div>`
  const clientField = proposal?.changeOrder
    ? hidden('clientId', proposal.client_id) + `<div>Client<p>${escape(proposal.clientName)}</p></div>`
    : `<label>Client<select name="clientId" required>${clients}</select><span class="field-note" data-client-email>${escape(chosen?.email ?? '')}</span></label>`
  const fixedDeposit = proposal && paymentTerms(proposal)?.depositFixedCents != null
  const details = `<div class="details-row">${clientField}`
    + field('Proposal title', 'title', proposal?.title, 'required maxlength="200"')
    // A fixed deposit replaces the percentage, so 100 stands for none given; platter.js follows a change on the page.
    + field('Deposit percentage', 'depositPercent', proposal && !(fixedDeposit && proposal.deposit_bps === 10000) ? Number(proposal.deposit_bps) / 100 : '',
      (fixedDeposit ? '' : 'required ') + 'inputmode="decimal" placeholder="25" title="Enter 0 when nothing is paid up front"')
    + field('Days to pay each amount', 'paymentDays', proposal ? proposal.payment_days ?? '' : state.workspaceDefaults?.paymentDays ?? '', 'type="number" min="0" max="365" placeholder="0" title="Empty means each amount is due on its day"')
    + (proposalReferenceLabel && mode !== 'negotiate' && !proposal?.negotiating
      ? field(proposalReferenceLabel, 'proposalReference', proposal?.proposal_reference, `maxlength="${proposalReferenceLimit}"`) : '') + '</div>'
  const body = (proposal ? identity : hidden('currency', currency)) + tiers + `<h2 class="shelf-title">Details</h2>` + details + (state.companyTax?(packages?companyTaxEditor(options,state.companyTax,state.actor?.role==='owner'):''):state.actor?.role==='owner'?taxEditor(options,currency,state.taxSettings?.rates):'') + (['owner','admin','manager'].includes(state.actor?.role)?scheduleEditor(proposal):'<fieldset disabled><legend>Payment schedule (owner, admin or team manager)</legend>'+scheduleEditor(proposal)+'</fieldset>') + (packages ? `<div class="itemised">${pricingEditor(options)}</div>` : '') + (inlineButton ? `<div class="composer-actions"><button>${inlineButton}</button></div>` : '')
  return form(command, proposal ? proposalPath(proposal.id) : '/app', body, proposal ? `proposal-${proposal.id}-${proposal.version}` : 'proposal-new')
    .replace('<form ', `<form id="${escape(id)}" class="composer" data-currency="${escape(currency)}"${state.companyTax && packages ? ' data-taxed="yes"' : ''} `)
}

/** What the client chooses between, priced the way acceptance prices it. */
export function receiptSum(options: any[], bps: number, currency: string, chosen?: string,terms?:any,workspace?:string): string {
  const tax = optionTax(options)
  const named = options.map((o: any) => `<span class="${o.id === chosen ? 'picked' : ''}"><strong class="serif">${escape(o.label)}</strong> <span data-sum-price="${escape(o.id)}">${money(packageTotal(o),currency === 'USD' ? undefined : currency)}</span></span>`).join(' <span class="muted">or</span> ')
  const deposits = options.map((o: any) => `<span data-sum-deposit="${escape(o.id)}">${depositOf(o, bps, currency,terms)}</span>`).join(' or ')
  const asked = upFront({deposit_bps:bps,payment_terms:terms?.payment_terms})
  return `<p class="receipt-sum">${named} <span class="sep">·</span> <span data-sum-percent>${asked==='nothing'?'No':paymentTerms(terms)?.depositFixedCents!=null?'Fixed':escape(bps / 100)}</span>${asked==='nothing'||paymentTerms(terms)?.depositFixedCents!=null?' deposit':'% deposit'} ${asked==='nothing'?'':deposits}<span class="currency-note"> <span class="sep">·</span> <span class="muted">${firstRelease(currency, workspace) ? 'GST-free in AUD' : isCompanyTax(tax) ? escape(`${currency} · ${tax.charge === 'none' ? 'no' : 'including'} ${tax.name}`) : currency !== 'USD' ? escape(currency)+(tax?' · selection includes '+escape((tax as any).components[0].jurisdiction):'') : options.some(o=>o.tax)?'USD · selection includes sales tax':'USD · sales tax not calculated'}</span></span></p>`
}

export function receipt(sum: string, actions: string, note = ''): string {
  return `<section class="receipt" aria-label="Offer summary">${sum}${note ? `<p class="receipt-note">${note}</p>` : ''}<div class="receipt-actions">${actions}</div></section>`
}

/** Who prepared the current revision, beside the small mark when it was the agent. */
export function preparedLine(state: any, p: any): string {
  const revision = (state.revisions ?? []).find((r: any) => r.proposal_id === p.id && r.revision === p.revision)
  const by = String(p.prepared_by ?? '')
  const key = by.startsWith('agent:') ? (state.agentKeys ?? []).find((k: any) => `agent:${k.id}` === by) : undefined
  const agent = by.startsWith('agent:') || p.preparedByName === 'Agent'
  const person = (state.reportPeople ?? []).find((x: any) => x.email === (p.preparedByName || by))?.name
  const who = agent ? `<strong>${escape(key?.label ?? 'Agent')}</strong> (agent)` : `<strong>${escape(person || p.preparedByName || by)}</strong>`
  const next = p.status === 'draft' ? (p.approval?.complete ? ' · no further approval required' : ' · awaiting approval') : ''
  return `<p class="agent-line">${agent ? '<img src="/brand/mark-32.svg" width="26" height="26" alt="">' : '<span class="person-dot" aria-hidden="true"></span>'}<span>${who} prepared revision ${escape(p.revision)}${revision ? ` · ${date(revision.prepared_at)}` : ''}${next}</span></p>`
}

export function composerShelf(state: any): string {
  return state.actor?.role === 'owner' ? catalogShelf(state.businessRecords?.catalog ?? []) : ''
}

const priceRule = 'Prices are US dollars with up to two decimals, such as 4,200.00.'
/** A typed price read the way a US firm writes it, rounded to cents: the fix the band offers, when there is one. */
function readable(value: string): number | undefined {
  const plain = value.trim().replace(/^\$\s*/, '')
  const digits = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(plain) ? plain.replaceAll(',', '') : plain
  if (!/^\d+(\.\d+)?$/.test(digits)) return undefined
  const cents = Math.round(Number(digits) * 100)
  return cents > 0 && cents <= 1_000_000_000 ? cents : undefined
}

/** The exception band in place (owner pick A): it names the field and the value, says what happened, and offers the fix. */
export function exceptionBand(state: any, p: any, feedback: Feedback | undefined, formId: string): string | undefined {
  if (!feedback?.error) return undefined
  const input = feedback.input ?? {}
  // The refused package: from the packages the composer posted, or the two named fields of a plain post.
  const refused = /^package:(.+)$/.exec(feedback.field ?? '')?.[1]
  if (refused) {
    let posted: any[] = []
    try { posted = typeof input.packages === 'string' ? JSON.parse(input.packages) : Array.isArray(input.packages) ? input.packages : [] } catch { posted = [] }
    const at = posted.findIndex((x: any) => x?.id === refused), suffix = refused === 'one' ? 'One' : refused === 'two' ? 'Two' : ''
    const typed = String(at >= 0 ? posted[at].price ?? '' : input['price' + suffix] ?? ''), named = String(at >= 0 ? posted[at].label ?? '' : input['option' + suffix] ?? '').trim()
    const index = at >= 0 ? at : ['one', 'two'].indexOf(refused), label = named || `Option ${ordinal[index] ?? index + 1}`
    const cents = readable(typed), target = `${formId}-price-${refused}`
    const fix = cents === undefined
      ? `<button type="button" class="secondary" data-fix-field="${escape(target)}" hidden>Edit the ${escape(label)} price</button>`
      : `<button type="button" data-fix-field="${escape(target)}" data-fix-value="${(cents / 100).toFixed(2)}" hidden>Use ${money(cents)}</button>`
    return `<div class="band error" role="alert" data-refused="package:${escape(refused)}"><p><strong>${escape(label)} · price ${escape(typed || '(empty)')} is not a price Platter can read.</strong> Nothing was saved${p ? `; revision ${escape(p.revision)} stays as it was` : ''}. ${priceRule}</p><div class="band-actions">${fix}</div></div>`
  }
  // A save from this composer that lost to a newer version; other refusals keep their own notice.
  if (feedback.status === 409 && p && ['proposal.revise', 'proposal.negotiate'].includes(feedback.command ?? '')) {
    return `<div class="band error" role="alert" data-refused="conflict"><p><strong>This proposal changed while you were editing.</strong> It is now revision ${escape(p.revision)}, ${escape(p.status)}; your changes were not saved.</p><div class="band-actions"><a class="button-link" href="${escape(proposalPath(p.id))}">Reload revision ${escape(p.revision)}</a></div></div>`
  }
  return undefined
}
