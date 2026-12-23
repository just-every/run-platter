import type { RecordedChange } from '../agreement-position'
import { includedTaxNote } from '../company-tax'
import { ui } from '../locales'
import { escape, field, form, hidden, money, panel, proposalPath } from './shared'

/** The VAT or GST that stands inside the new total. */
const taxIn = (change: RecordedChange | undefined, currency: string, tr?: typeof ui) => change?.tax?.taxCents ? ` (${escape(includedTaxNote(change.tax, cents => money(cents, currency), tr))})` : ''
const clientWords = { reduced: 'Lower price agreed', cancelled: 'Job cancelled', corrected: 'Earlier change corrected' }

/** The client's own page: what changed after signing, and what they owe or are owed now. */
export function clientChangePanel(view: any) {
 const position = view.agreementChange
 if (!position) return ''
 const { currency, signedTotalCents, currentTotalCents, paidCents, creditedCents, remainingCents, owedBackCents, changes } = position
 const row = (label: string, cents: number) => `<dt>${ui(label)}</dt><dd>${money(cents, currency)}</dd>`
 return `<div id="agreement-change">${panel(ui('Change to this agreement'), `<p>${ui('The signed document stays as it is. This change was agreed afterwards and decides what is owed now.')}</p><ul>` +
  changes.map((change: RecordedChange) => `<li>${escape(change.agreedOn)} · ${ui(clientWords[change.kind])} · ${money(change.previousCents, currency)} → ${money(change.totalCents, currency)} · ${ui('Agreed by')} ${escape(change.agreedBy)}</li>`).join('') +
  `</ul><dl>${row('Total as signed', signedTotalCents)}<dt>${ui('Total now')}</dt><dd>${money(currentTotalCents, currency)}${taxIn(changes.at(-1), currency, ui)}</dd>${row('Received by the firm', paidCents)}${creditedCents ? row('Credited by the firm', creditedCents) : ''}${row('Still to pay', remainingCents)}${owedBackCents ? row('Owed back to you', owedBackCents) : ''}</dl>` +
  (owedBackCents ? `<p>${ui('The firm decides with you how this is returned.')}</p>` : ''))}</div>`
}

/** The firm's record of the same changes, with the reason, and the form a person uses. */
export function agreementChangePanel(p: any) {
 const { revision, currency, totalCents } = p.acceptance, changes: (RecordedChange & { reason: string })[] = p.agreementChanges ?? []
 const now = changes.at(-1)?.totalCents ?? totalCents, words = { reduced: 'Lower price', cancelled: 'Job cancelled', corrected: 'Correction' }
 const history = changes.length ? `<ul>${changes.map(change => `<li>${escape(change.agreedOn)} · ${words[change.kind]} · ${money(change.previousCents, currency)} → ${money(change.totalCents, currency)} · Agreed by ${escape(change.agreedBy)} · ${escape(change.reason)}</li>`).join('')}</ul>` : ''
 return panel('Lower price or cancelled job', `<p>Signed ${money(totalCents, currency)} · Total now ${money(now, currency)}${taxIn(changes.at(-1), currency)}, counting what is already paid</p>${history}` +
  '<details><summary>Record what you and the client agreed</summary><p>The signed document stays as it is. The client sees the date, who agreed and the amounts on their page, but not the reason. This refunds and messages nobody. An open online request for the old deposit is closed. Change any bill in your accounting tool yourself.</p>' +
  form('payment.change', proposalPath(p.id), hidden('id', p.id) + hidden('revision', revision) + hidden('currency', currency) + hidden('currentTotalCents', now) + hidden('requestId', crypto.randomUUID()) +
   `<label>What was agreed<select name="kind"><option value="reduced">A lower price, or part of the job dropped</option><option value="cancelled">The job is cancelled</option>${changes.length ? '<option value="corrected">Correct a mistake in an earlier change</option>' : ''}</select></label>` +
   field(`Whole new total (${currency}), tax included and counting what is already paid`, 'newTotal', '', 'required inputmode="decimal"') +
   '<p>For a cancelled job, enter what you keep for it, or 0.</p>' + field('Agreed on', 'agreedOn', '', 'type="date" required') + field('Agreed by (the client sees this)', 'agreedBy', '', 'required maxlength="200"') +
   field('Reason (the client does not see this)', 'reason', '', 'required maxlength="1000"') +
   '<label class="choice"><input type="checkbox" name="consent" value="yes" required><span>The client and we agreed to this.</span></label><button>Record this change</button>') + '</details>')
}
