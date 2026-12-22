import { inClientLocale, ui, type ClientLocale } from '../locales'
import { hostedPath } from '../hosted-session'
import { selectedSummary } from './packages'
import { schedulePanel } from './payment-terms'
import { date, escape, inCurrency, inZone, money, panel } from './shared'

export type SignedHere = {
 locale: ClientLocale; currency: string; timeZone: string; accepted: any; optionLabel?: string
 /** An online deposit still has to succeed, so the signed files do not exist yet. */
 waitingForPayment: boolean
 /** Signed in Platter. A paper acceptance keeps the client's own file instead. */
 files: boolean
 /** At least one signer's emailed copy certainly did not leave. */
 copyNotSent: boolean
}

/** On the shared device after the last signature: what was accepted, and the files to keep. */
export const signedHere = (signed: SignedHere) => inClientLocale(signed.locale, () => inCurrency(signed.currency, () => inZone(signed.timeZone, () => {
 const { accepted, currency } = signed, unpriced = accepted.totalCents == null, waiting = signed.waitingForPayment
 const file = (name: string, label: string) => `<p><a href="${hostedPath}/${name}">${escape(label)}</a></p>`
 return panel(waiting ? ui('Agreement signed — waiting for payment') : unpriced ? ui('Document signed') : ui('Proposal accepted'),
   (waiting ? `<p>${ui('Your signature is retained. Acceptance completes when the deposit succeeds.')}</p>` : '')
   + ui`<dl><dt>Accepted by</dt><dd>${escape(accepted.name)}</dd>${unpriced ? '' : ui`<dt>Chosen option</dt><dd>${escape(signed.optionLabel)}</dd><dt>Total</dt><dd>${money(accepted.totalCents, currency)}</dd>${accepted.depositCents ? `<dt>${ui(accepted.depositCents === accepted.totalCents ? 'Full price due on signing' : 'Deposit due')}</dt><dd>${money(accepted.depositCents, currency)}</dd>` : ''}`}<dt>Accepted at</dt><dd>${date(accepted.acceptedAt)}</dd></dl>`)
  + (accepted.selection ? selectedSummary(accepted.selection, currency) : '') + schedulePanel(accepted.paymentSchedule, currency, accepted.totalCents)
  + (waiting || !signed.files ? '' : panel(ui('Keep a copy'), (signed.copyNotSent ? `<p>${ui('No copy was emailed to you. Before you hand the device back, open the PDF to print it or send it to yourself, or ask the firm for it.')}</p>` : '')
   + file('agreement.pdf', ui('Signed agreement PDF')) + file('certificate.pdf', ui('Certificate of completion'))))
})))
