import { ui } from '../locales'
import { noMailFacts } from '../no-mail'
import { escape, field, form, hidden, panel, proposalPath } from './shared'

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
  + '</p><p>The client can read the offer at the link, but cannot accept it by the link alone, because the code that confirms who signs normally goes by email. Instead:</p><ul>'
  + (facts.ownerCode ? '<li>At the link, with a code from you: once the offer is sent, the owner makes a code under <strong>Acceptance code</strong> on this page and tells it to the client, for example by phone.</li>' : '')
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
  ? ui('You can sign this document here with a six-digit code. The firm’s email is off, so ask the person who gave you this link for the code, for example by phone. Enter it below the document.')
  : ui('You can accept this offer here with a six-digit code. The firm’s email is off, so ask the person who gave you this link for the code, for example by phone. Enter it below the offer.')}</p><p>${
  ui('You can also sign in person on their device, or ask them for the PDF, sign it on screen or on paper, and send it back. Tell them about questions or changes too.')}</p>`)
}

/** Where the client enters the code that the owner passed on. It shows whether or not one was made, so the page tells a stranger nothing. */
export function ownerCodePanel(view: any, publicForm: (name: string, body: string) => string) {
 if (!view.noCode || view.status !== 'sent') return ''
 return panel(ui('Enter your code from the firm'), `<p>${ui('The code works once, for this offer only, within one day.')}</p>`
  + publicForm('code.verify', field(ui('Code from the firm'), 'code', '', 'required autocomplete="off" inputmode="numeric" maxlength="6"') + `<button>${ui('Use this code')}</button>`))
}

/** The owner makes the code and passes it on. No agent and no other role can. */
export function acceptanceCodePanel(state: any, p: any) {
 if (state.actor?.role !== 'owner' || !p.canSend || p.status !== 'sent' || p.negotiating || p.sms?.textCode || !ownerWithoutMail(state, p)?.ownerCode) return ''
 return panel('Acceptance code', `<p>Email is off, so the client can accept at the link with a code that you give them yourself, for example by phone. Make sure first that you are speaking to the right person.</p><p>The code is for revision ${escape(p.revision)} of this offer. It works once, within one day. A new code, a fresh client link, a changed offer or a withdrawal ends it. The certificate says that you gave the code and that no email address was proved.</p>`
  + form('signer.owner-code', proposalPath(p.id), hidden('id', p.id) + hidden('version', p.version) + '<button>Make an acceptance code</button>'))
}

/** Pages that open only after a code. */
export const closedWithoutMail = () => `<p>${ui('The firm’s email is off, so it cannot send the code this page needs. Contact the person who gave you this link.')}</p>`
