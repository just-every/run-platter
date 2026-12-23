import { ui } from '../locales'
import { noMailFacts } from '../no-mail'
import { panel } from './shared'

/** Null while email is on. */
export const ownerWithoutMail = (state: any, p: any) => state.mailOff ? noMailFacts(p, Boolean(state.smsTransportAvailable), Boolean(p.publicSigningCompany)) : null
/** An invitation still goes from a person’s own connected mailbox. The code that proves who signs never does. */
export const ownMailbox = (state: any) => (state.connections ?? []).some((c: any) => ['gmail', 'microsoft'].includes(c.provider) && c.status === 'connected')

/** What the owner is told before the offer goes out. */
export function sendingWithoutMail(state: any, p: any) {
 const facts = ownerWithoutMail(state, p)
 if (!facts) return ''
 return '<p><strong>Email is off for this company.</strong> '
  + (['sent', 'expired'].includes(p.status) && !p.negotiating ? 'Sending makes a new client link, and the earlier link stops working. ' : 'Sending freezes this offer and makes the client link. ')
  + (ownMailbox(state) ? 'The invitation goes from your own connected mailbox.' : 'No email goes, so pass the link on yourself.')
  + '</p><p>The client can read the offer at the link, but cannot accept it there, because the code that confirms who signs goes by email. Instead:</p><ul>'
  + (facts.inPerson ? '<li>In person: hand your device to the client under <strong>In-person signing</strong> on this page, once the offer is sent.' + (facts.countersigner ? ' The countersigner still needs an emailed code, so the agreement completes once email is on.' : '') + '</li>' : '')
  + (facts.paper ? '<li>On a copy, also from home: once the offer is sent, download <strong>Export A4 PDF</strong> or <strong>Export US Letter PDF</strong> on this page and send it to the client. They sign it on screen or on paper and send it back. The owner uploads it under <strong>Record acceptance signed outside Platter</strong>.</li>' : '')
  + (facts.textCodes ? '<li>By text code: record the client’s consent to verification texts and require a text code, both under <strong>SMS Settings</strong> on this page once the offer is sent. Then the client can accept at the link.</li>' : '')
  + '</ul>'
}

/** Whether signing on this device works now, and whether it can still ask each signer for an emailed code. */
export function inPersonWithoutMail(facts: ReturnType<typeof ownerWithoutMail>) {
 if (!facts) return { note: '', open: true, codes: true }
 if (!facts.inPerson) return { note: '<p>This client came from a public form, so they need an emailed code to sign here, and email is off. Record a signed copy, or turn on email.</p>', open: false, codes: false }
 return { note: '<p>This works while email is off. The client chooses, signs and can keep the signed copy.' + (facts.countersigner ? ' The countersigner needs an emailed code, so their step waits until email is on.' : '') + '</p>', open: true, codes: false }
}

/** The client cannot get a code: say how this firm takes acceptance, before any choice, and offer no button that cannot work. */
export function clientWithoutMail(view: any) {
 if (!view.noCode) return ''
 if (view.status === 'accepted') return panel(ui('Your copy of this agreement'),
  `<p>${ui('The firm’s email is off, so it cannot send you the code that opens the signed agreement here. Ask the person who gave you this link for a copy, or about payment.')}</p>`)
 if (view.expiry?.expired) return ''
 const unpriced = !(view.options ?? []).length
 return panel(unpriced ? ui('How to sign this document') : ui('How to accept this offer'), `<p>${unpriced
  ? ui('You can read this document here, but you cannot sign it on this page. The firm’s email is off, so it cannot send you the code that confirms who you are.')
  : ui('You can read this offer here, but you cannot accept it on this page. The firm’s email is off, so it cannot send you the code that confirms who you are.')}</p><p>${
  ui('Contact the person who gave you this link. You can sign in person on their device, or ask them for the PDF, sign it on screen or on paper, and send it back. Tell them about questions or changes too.')}</p>`)
}

/** Pages that open only after a code. */
export const closedWithoutMail = () => `<p>${ui('The firm’s email is off, so it cannot send the code this page needs. Contact the person who gave you this link.')}</p>`
