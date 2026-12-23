import type { Bindings } from '../../auth.server'
import { currentTime } from '../expiry-time'
import { purgeTracking } from '../tracking'

/** A step on the way to buying that Platter can refuse. */
export type Step = 'open' | 'verify' | 'sign' | 'pay'

// What the page tells the buyer, by a short code. The page may name a field; the record never does.
// The first match wins. A refusal with no match is kept as other, so a new wording never disappears.
const reasons: [code: string, told: RegExp | null, words: string][] = [
 ['link_replaced', /^This signer invitation was replaced/, 'This link belongs to an earlier version of the offer or to an earlier signer. The newest link replaced it.'],
 ['new_version_coming', /^A new version of this offer is coming/, 'The firm stopped signing on this version until the new one is sent. The page says that a new version is coming.'],
 ['offer_expired', /^This proposal has expired/, 'The offer has expired. The firm has to reopen it.'],
 ['field_missing', /^(Complete required field|Enter text for|Choose a valid checkbox)/, 'A required field on the offer was not filled in.'],
 ['field_invalid', /^(Enter a valid calendar date|Enter initials|Use up to 1000 characters|A field does not belong)/, 'A field on the offer was filled in with something it does not accept.'],
 ['signature_name', /^(Adopt the same full name|Use the adopted image|Enter the full name|Enter your (full )?name)/, 'The name in a signature field was missing, or was not the name of the person signing.'],
 ['consent_missing', /^Confirm (that you accept|your decision|preparing this)|^Review and authorize the exact/, 'The box that confirms the offer or the payment was not ticked.'],
 ['paper_requested', /^Electronic consent is withdrawn/, 'The buyer asked for paper or withdrew their consent to sign electronically.'],
 ['choice_invalid', /^(Choose one offered option|Choose each offered|Invalid optional-item|Optional|Quantity for|Selected total|All recipients must sign the same)/, 'The package or a quantity that was chosen is not one the offer allows.'],
 ['discount_expired', /^This discount expired/, 'A discount in the offer has run out. The firm has to send a new version.'],
 ['wait_for_signer', /^Wait for the preceding signing group/, 'Another person has to sign first.'],
 ['wrong_signer', /^(This recipient|Only this client approver|Only the current owner countersigns)/, 'This person’s part in the offer does not include this step.'],
 ['offer_changed', /^(The proposal or verification changed|This proposal has been replaced|These signatures were voided|This proposal is (no longer open|closed))/, 'The offer changed while the page was open. The buyer was told to reload it.'],
 ['email_not_verified', /^Verify your (own )?(email|mailbox)/, 'The email address was not confirmed with a code, or that confirmation had run out.'],
 ['code_wait', /^Wait one minute/, 'A new code was asked for within a minute of the last one.'],
 ['code_limit', /^Code request limit/, 'No more codes can be asked for on this link. The firm has to send a fresh one.'],
 ['code_wrong', /^(Incorrect verification code|Enter the six-digit code|Enter the six)/, 'The code was wrong.'],
 ['code_expired', /^Code expired/, 'The code had run out, was used already or was tried too often.'],
 ['code_not_sent', /^(The firm’s email is off|The verification code could not be emailed)/, 'The code could not be emailed.'],
 ['payment_recorded', /^A payment is already recorded/, 'A payment for this deposit is already recorded.'],
 ['payment_not_offered', /^(This payment method is not offered|This agreement has no online deposit|Online deposit collection|Stripe does not offer)/, 'This way of paying is not available for this deposit.'],
 ['price_changed', /^The price changed after signing/, 'The price changed after signing, so the signed deposit can no longer be paid online.'],
 ['billing_state', /^(Use a two-letter billing state|Billing state is frozen)/, 'The billing state for the card fee was missing, or was changed after the payment was started.'],
 ['stripe_setup', /^(The firm must reconnect Stripe|The (deposit or )?Stripe account changed|Connect this provider again|Provider credential)/, 'The firm’s Stripe connection has to be put right before anybody can pay online.'],
 ['stripe_unconfirmed', /^(Stripe |Payment preparation )/, 'Stripe did not confirm the payment. Nothing shows that money moved.'],
 ['platter_error', null, 'Platter failed and asked the buyer to reload and try again. Nothing was saved.'],
 ['other', null, 'Platter refused this step for a reason this record does not name.'],
]
export const refusalWords = (code: string) => (reasons.find(([known]) => known === code) ?? reasons.at(-1)!)[2]

/** The step a request on the buyer's own page was for. Reading, asking and declining are not steps to buying. */
export function buyingStep(path: string, action: string | null): Step | null {
 if (path.endsWith('/action')) return ['code.request', 'code.verify'].includes(action ?? '') ? 'verify'
  : ['accept', 'recipient.approve'].includes(action ?? '') ? 'sign' : action === 'payment.refresh' ? 'pay' : null
 return /\/payment(-consent|-status)?\.json$/.test(path) ? 'pay' : null
}

/**
 * Keeps that a step was refused: the offer, the step, a reason code and the time. Nothing of what was typed is kept.
 * It is measuring like the page views, so it happens only while the owner has that on, and a repeat only moves the time.
 */
export async function recordRefusal(env: Bindings, offer: { id: string; revision: number }, step: Step, verified: boolean, status: number, message: string) {
 const db = env.DB, at = await currentTime(db)
 await purgeTracking(db, at)
 const reason = status >= 500 ? 'platter_error' : reasons.find(([, told]) => told?.test(message))?.[0] ?? 'other'
 await db.prepare(`INSERT INTO p_refused_steps(proposal_id,revision,step,reason,verified,refused_at) SELECT ?,?,?,?,?,?
  WHERE EXISTS(SELECT 1 FROM p_tracking_authority WHERE singleton=1)
  ON CONFLICT(proposal_id,revision,step,reason,verified) DO UPDATE SET refused_at=MAX(refused_at,excluded.refused_at)`)
  .bind(offer.id, offer.revision, step, reason, verified ? 1 : 0, at).run()
}
