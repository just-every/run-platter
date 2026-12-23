import type { Bindings } from '../../auth.server'
import { signedMoney, type SignedMoney } from '../billing/read'
import { agreementChanges } from '../agreement-position'
import { answerWaits } from '../approvals'
import { addDays, localDate, startOfDate } from '../expiry-time'
import { inputItems, inputSummary, type InputSummary } from '../inputs/model'
import { refusalNext, refusalReason, refusedSql } from '../mail-outcome'
import { need, type Actor } from '../model'
import { awaitingPayment, currentOffers, offerLines } from '../movein/elsewhere'
import { offerSigners, type OfferSigners } from '../named-signers'
import { noMailReason, sendByHand, waysWithoutMail, withoutMail, type NoMail } from '../no-mail'
import { limitsGuide, offerLimits } from '../offer-limits'
import { clientOffers, wholePrice, type ClientOffer } from '../open-offer'
import { paymentTerms } from '../payment-terms'
import { groupRows } from '../proposal-rows'
import { waitingThreadSql } from '../questions'
import { reminderOutlooks, reminderScope } from '../reminder-outlook'
import { utcMidnight } from '../reports/proposal-cohort'
import { installationZone } from '../reports/report-state'
import { offerSelection } from '../selection'
import { salesReport } from '../state'
import { stoppedSql } from '../stops'
import { packageTotal } from '../taxes'
import { canReadPrivateFollowups } from './agent'

type Request = { decidedFrom?: string; decidedTo?: string; limit?: number; offset?: number }

/** Most urgent first. A buyer who is waiting on the studio comes before anything the studio waits for. */
export const steps = ['answer_question', 'fix_delivery', 'decide_reopening', 'approve_revision', 'send_revision', 'close_payment_request', 'late_payment', 'due_payment', 'settle_items',
 'approve_offer', 'send_offer', 'revise_offer', 'chase_items', 'expiring', 'planned_follow_up', 'hand_over_link', 'decide_expired', 'returned_money', 'owed_back', 'hand_over_copy', 'confirm_finished', 'check_in', 'wait'] as const
type Step = { step: typeof steps[number]; since: number | null; why: string; by: 'agent' | 'person' | 'buyer'; how: string }
/** Silence this long after the last recorded contact is worth a person's message. */
const quietDays = 7
const copyByHand = 'A person downloads the signed agreement from the proposal and gives it to the buyer, unless the buyer saved it when signing. Platter does not send it again.'

type Facts = {
 /** held: this key's own answer waits for a person. */
 questions: { id: string; created_at: number; answered_at: number | null; held?: number }[]; answersWait: boolean
 bouncedAt: number | null; refused: { at: number; held_reason: string } | null; followup?: { due_date: string; closed_at: number | null }
 request?: { status: string }; optedOut: boolean; fromBuyer: number | null; inputs: InputSummary; money?: SignedMoney
 /** Set while the firm's email is off. */
 ways: NoMail | null; copyRefusedAt: number | null
 /** The last request to email the approved revision that went to the owner, while it waits or after a no. */
 asked?: { state: 'pending' | 'rejected'; at: number }
 /** Set where the offer names who signs it. */
 signers?: OfferSigners
 /** Set while a changed offer waits: what the client can still sign meanwhile. */
 clientHas?: ClientOffer
}

function nextStep(p: any, facts: Facts, actor: Actor, now: number, zone: string, date: (at: number) => string): Step {
 const has = (...scopes: string[]) => scopes.every(scope => actor.scopes?.includes(scope))
 const today = date(now), names = (items: { name: string }[]) => items.map(item => item.name).join(', ')
 const { inputs, followup, ways } = facts, unsigned = facts.signers?.stillToSign ? ` Still to sign: ${facts.signers.stillToSign.join(', ')}.` : '', signed = Boolean(p.acceptance), deadline = p.expiry.deadlineAt as number | null
 const open = facts.questions.filter(q => q.answered_at === null && q.id !== p.questionId)
 if (open.length) {
  const asked = `The buyer has ${open.length} unanswered question${open.length > 1 ? 's' : ''}, the oldest from ${date(open[0].created_at)}.`
  // A follow-up saved for later or closed keeps an offer out of the due list, so no key can reach its question.
  const parked = !signed && followup && (followup.closed_at !== null || followup.due_date > today)
  const read = !canReadPrivateFollowups(actor) ? 'This grant cannot read the text. '
   : parked ? 'Its follow-up is closed or saved for later, so agents cannot read the text. ' : 'Read the text with the followupStamp from platter.followups.list. '
  const suggest = !p.negotiating && has('offers.suggest') ? 'Save it with platter.offers.suggest.' : ''
  const mine = p.sales_owner_id === actor.id && !parked && has(signed ? 'questions.answer' : 'offers.answer'), waits = mine && !signed && facts.answersWait
  if (waits && open.every(q => q.held)) return { step: 'answer_question', since: open[0].created_at, why: asked, by: 'person', how: 'Your answer waits on the proposal page and the buyer has not seen it. A person sends it, changes it or dismisses it there.' }
  return { step: 'answer_question', since: open[0].created_at, why: asked, by: mine ? 'agent' : 'person', how: read + (mine
   ? signed ? 'Then use platter.questions.answer.' : 'Then use platter.offers.answer. ' + (waits ? 'A person sends it from the proposal page. ' : '') + 'If the answer needs a different price, scope or term, give the sales owner a suggested reply instead. ' + suggest
   : signed ? 'A person answers on the agreement. Give them a suggested reply.'
    : 'A person answers on the proposal, or prepares a revised price there. Give them a suggested reply. ' + suggest).trim() }
 }
 if (facts.bouncedAt !== null) return { step: 'fix_delivery', since: facts.bouncedAt, why: `An email to the buyer bounced on ${date(facts.bouncedAt)}.`,
  by: 'person', how: 'A person corrects the address on the proposal.' }
 const refused = facts.refused && (facts.fromBuyer ?? 0) < facts.refused.at ? facts.refused : null
 // With email off nothing is broken. The link goes by hand, below, after anything with a date on it.
 const byHand = ways && refused?.held_reason === 'mail_off'
 if (refused && !byHand) return { step: 'fix_delivery', since: refused.at, why: refused.held_reason === 'mail_off' ? 'Email was off when this offer was sent, so Platter emailed nothing. It does not know whether a person passed the client link on.' : `The last email to the buyer did not go out. ${refusalReason(refused.held_reason)}`,
  by: 'person', how: refused.held_reason === 'mail_off' ? 'Email is on now. If the buyer has the link, nothing is broken. If not, a person chooses Send fresh client link on the proposal, which replaces any link the buyer already has.'
   : refusalNext(refused.held_reason) ?? 'A person checks the recipient and the mail settings.' }
 const reopen = p.expiry.reopenRequests.find((r: any) => r.resolvedAt === null)
 if (!signed && reopen) return { step: 'decide_reopening', since: reopen.requestedAt, why: `The offer expired and the buyer asked on ${date(reopen.requestedAt)} to reopen it.`,
  by: 'person', how: 'A person extends it, sends a revision or withdraws it.' }

 const unsent = ['draft', 'approved'].includes(p.status), kind = p.negotiating ? 'revision' as const : 'offer' as const
 if (unsent) {
  const held = p.awaitingApproval && facts.request?.status === 'dismissed'
  if (p.approval.rejected || held) return { step: 'revise_offer', since: null, why: held ? `The owner dismissed the review request for revision ${p.revision}.` : `An approver rejected revision ${p.revision}.`,
   by: p.negotiating || !has('proposals.write') ? 'person' : 'agent', how: p.negotiating ? 'A person revises it.' : 'Ask what to change, then use revise_proposal.' }
  const replaces = p.negotiating && facts.clientHas ? ' ' + facts.clientHas.says : ''
  if (p.awaitingApproval) return { step: `approve_${kind}`, since: null, why: `Revision ${p.revision} is waiting for approval.` + replaces, by: 'person',
   how: (facts.request?.status === 'pending' ? 'Review is already requested. An approver decides.'
    : !p.negotiating && has('requests.write') ? 'Use request_send to put it in front of the owner. An approver decides.' : 'An approver decides on the proposal.')
    + (ways ? ' Email is off, so say now that this client cannot accept by the link alone: accept in platter.buyers.options has the ways that work.' : '') }
  if (ways) return { step: `send_${kind}`, since: p.approved_at, why: `Revision ${p.revision} can go out and has not been sent.` + replaces + ' ' + noMailReason, by: 'person', how: sendByHand(ways) }
  // Approving an offer settles what it says. Whether an agent may email it is the owner's own answer, kept with the held call.
  const { asked } = facts
  if (asked?.state === 'rejected') return { step: `send_${kind}`, since: p.approved_at, why: `Revision ${p.revision} is approved, but the owner said no when an agent asked to send it. Nothing was sent.` + replaces,
   by: 'person', how: 'Repeat the held call with its own key for the reason, if you have it. Ask the owner what to change. Do not ask to send this revision again unless the owner wants it sent.' }
  if (asked?.state === 'pending') return { step: `send_${kind}`, since: p.approved_at, why: `Revision ${p.revision} is approved and has not been sent. An agent asked to send it on ${date(asked.at)}, and that request still waits for the owner’s yes.` + replaces,
   by: 'person', how: 'The owner answers it under Business agents. Do not ask again.' }
  if (facts.optedOut) return { step: `send_${kind}`, since: p.approved_at, why: `Revision ${p.revision} is approved and has not been sent. The client asked not to be emailed.` + replaces,
   by: 'person', how: 'No agent sends it. platter.buyers.options says how a person can hand it over without email.' }
  const deliver = !facts.signers && p.sales_owner_id === actor.id && has('proposals.read', 'proposals.deliver', ...(p.negotiating ? ['revisions.deliver'] : []))
  return { step: `send_${kind}`, since: p.approved_at, why: `Revision ${p.revision} can go out and has not been sent.` + replaces, by: deliver ? 'agent' : 'person',
   how: deliver ? 'Use inspect_delivery, then platter.proposals.send.' + (has(reminderScope) ? ' Pass reminders with it if the client should be reminded.' : '') + ' Where tools/list says the owner’s yes is needed, the send waits for it.' : facts.signers ? 'Only the owner sends it, because it names who signs.' : 'A person sends it.' }
 }
 if (!signed && facts.clientHas?.state === 'stopped') return { step: 'fix_delivery', since: null, why: facts.clientHas.says, by: 'person', how: 'A person decides on the proposal page. Until then, do not tell the buyer that they can sign.' }
 const { money } = facts, price = (cents: number) => `${money!.currency} ${(cents / 100).toFixed(2)}`
 const review = money?.review ? ' Finance reviews the uncertain evidence first.' : ''
 // Nothing here knows about a price cut or a cancellation until someone records it.
 const less = ' If the client agreed to pay less or the job was cancelled, ' + (has('agreements.change') ? 'record that first with platter.agreements.change.' : 'a person records that first under Payments and refunds.')
 if (money?.oldPaymentRequestOpen) return { step: 'close_payment_request', since: null, why: 'The price changed, but the online request for the old deposit may still take money.',
  by: 'person', how: 'A person cancels that payment in Stripe. If the client already paid, it is recorded here by itself once it clears.' + (has('agreements.change') ? ' Repeating platter.agreements.change with the same details tries to close it again.' : '') }
 if (money?.lateCents) return { step: 'late_payment', since: startOfDate(money.lateSince!, zone), why: `${price(money.lateCents)} agreed is past its date, by the money recorded here.`,
  by: 'person', how: 'Read platter.billing.read with this id. ' + (has('payments.record')
   ? 'If the billing tool or bank already shows the money, bring it here: for a bill made in the billing tool with platter.billing.sync, otherwise with platter.payments.record. Without it a person contacts the buyer.'
   : 'A person checks the billing tool or bank, records money already received, or contacts the buyer.') + less + review }
 // An amount the buyer was already asked for can wait until its day.
 const due = money?.due ?? [], act = due.filter(row => !row.asked || row.on <= today)
 if (act.length) return { step: 'due_payment', since: p.acceptance?.acceptedAt ?? null, why: `${price(act.reduce((sum, row) => sum + row.cents, 0))} of the signed price is due now, the first of it by ${act.map(row => row.on).sort()[0]}, and is not recorded as received.`,
  by: 'person', how: 'Read platter.billing.read with this id for each amount and its date. '
   + (act.some(row => !row.asked) ? 'No bill or online payment for it is recorded here. A person bills it or tells the buyer how to pay.' : 'The buyer was asked for it. A person checks whether it arrived.')
   + (has('payments.record') ? ' If the billing tool or bank already shows the money, bring it here with platter.billing.sync or platter.payments.record.' : ' Money already received is recorded by a person.') + less + review }
 const manage = has('inputs.manage')
 if (inputs.owedByFirm.length) return { step: 'settle_items', since: null, why: `The studio has to settle: ${names(inputs.owedByFirm)}.`,
  by: manage ? 'agent' : 'person', how: manage ? 'Read with platter.inputs.read, then check, replace or withdraw each item.' : 'A person checks the items on the proposal.' }
 const late = inputs.owedByBuyer.filter(item => item.dueOn < today)
 if (late.length && !p.expiry.expired) return { step: 'chase_items', since: null, why: `The buyer still owes: ${names(late)}. Due ${late.map(item => item.dueOn).sort()[0]}.`,
  by: manage ? 'agent' : 'person', how: manage ? 'Draft with platter.inputs.remind. A person sends it.' : 'A person sends a reminder from the proposal.' }
 if (money?.returnedOpenCents) return { step: 'returned_money', since: null, why: `${price(money.returnedOpenCents)} went back to the buyer and has not been paid again.`,
  by: 'person', how: 'Read platter.billing.read with this id. A person decides whether it is owed again. Do not bill or chase it before then.' + less + review }
 if (money?.overpaidCents) return { step: 'owed_back', since: null, why: `${price(money.overpaidCents)} was received beyond what the buyer owes now.`,
  by: 'person', how: 'Read platter.billing.read with this id. A person decides whether to send it back. ' + (has('payments.record') || has('payments.return') ? 'Once the bank or billing tool shows it left, record a refund on a bill made in the billing tool with platter.billing.sync, otherwise with platter.payments.return.' : 'A person records it once it left.') + review }
 if (!signed) {
  if (p.expiry.expired) return { step: 'decide_expired', since: deadline, why: `The offer expired unsigned on ${date(deadline!)}. The buyer cannot accept it.`,
   by: 'person', how: 'A person extends it, sends a revision or withdraws it.' }
  if (deadline !== null && date(deadline) <= addDays(today, 3)) return { step: 'expiring', since: p.expiry.sentAt, why: `The offer closes at the start of ${date(deadline)} and is not signed.` + unsigned,
   by: 'person', how: 'A person decides whether to contact the buyer or extend it.' }
  if (followup && followup.closed_at === null && followup.due_date <= today) return { step: 'planned_follow_up', since: null, why: `A follow-up was planned for ${followup.due_date}.`,
   by: 'person', how: 'A person does it and records it on the proposal.' }
  // Nothing records a link passed on by hand. A planned follow-up shows that a person has it in hand.
  if (byHand && (!followup || followup.closed_at !== null)) return { step: 'hand_over_link', since: refused!.at, why: 'The offer is frozen and has its client link, but email is off, so nothing was emailed to the buyer.',
   by: 'person', how: 'A person passes the client link on, unless they already did, and plans a follow-up on the proposal. The client cannot accept by the link alone. ' + waysWithoutMail(ways!).join(' ') }
 }
 if (signed && facts.copyRefusedAt !== null && now - facts.copyRefusedAt < quietDays * 86400000) return { step: 'hand_over_copy', since: facts.copyRefusedAt, why: 'The email with the signed agreement did not go out, so the buyer may have no copy.',
  by: 'person', how: copyByHand }
 // Everything dated is paid. The rest has no day until the owner gives it one, and nothing else here would ever say so.
 if (signed && money?.waitingForWorkCents && !inputs.owedByBuyer.length) return { step: 'confirm_finished', since: p.acceptance.acceptedAt, why: `${price(money.waitingForWorkCents)} of the signed price falls due only once the owner records that its work is finished.`,
  by: 'person', how: 'Ask the owner whether the work is finished. If it is, they choose Record milestone completion on the proposal, and the amount gets its date. If not, nothing is owed yet. Do not bill it before then.' + less }
 const waits: string[] = []
 if (due.length) waits.push(`${price(due.reduce((sum, row) => sum + row.cents, 0))} was asked for and is due by ${due.map(row => row.on).sort()[0]}.`)
 if (inputs.owedByBuyer.length) waits.push(`The buyer owes: ${names(inputs.owedByBuyer)}. Due ${inputs.owedByBuyer.map(item => item.dueOn).sort()[0]}.`)
 if (facts.questions.some(q => q.answered_at !== null)) waits.push('The last answer to the buyer is not acknowledged.')
 if (unsigned) waits.push(unsigned.trim())
 const contact = Math.max(p.expiry.sentAt ?? 0, facts.fromBuyer ?? 0, ...facts.questions.map(q => q.answered_at ?? 0), ...(facts.signers?.people ?? []).map(person => Date.parse(person.signedAt ?? '') || 0))
 const buyer = { by: 'buyer' as const, how: 'Nothing to do today.' }
 if (signed) return { step: 'wait', since: null, why: waits.join(' '), ...buyer }
 if (!contact) return { step: 'check_in', since: null, why: 'The offer is sent but its send date is not recorded.', by: 'person', how: 'A person checks the history.' }
 if (followup?.closed_at != null) waits.push('The last planned follow-up is closed and none is planned.')
 else if (followup) waits.push(`A follow-up is planned for ${followup.due_date}.`)
 const days = Math.round((utcMidnight(today) - utcMidnight(date(contact))) / 86400000)
 waits.unshift(p.expiry.sentAt === contact ? `Sent ${date(contact)}, ${days} day${days === 1 ? '' : 's'} ago, with nothing back from the buyer since.` : `Last contact was ${date(contact)}, ${days} day${days === 1 ? '' : 's'} ago.`)
 if (days < quietDays || followup || inputs.owedByBuyer.length) return { step: 'wait', since: contact, why: waits.join(' '), ...buyer }
 return { step: 'check_in', since: contact, why: waits.join(' ') + (facts.optedOut ? ' The buyer stopped reminder emails.' : ''), by: 'person',
  how: facts.optedOut ? 'A person decides. Do not suggest another reminder email.' : 'Suggest a short message. A person sends it.' }
}

/** The whole price of each package, as the person who approves it reads it. Reports and the follow-up queue count the first year of a repeating fee, so that is named beside it. */
function offered(p: any) {
 if (!p.options.length) return null
 const retainer = paymentTerms(p)?.retainer, cents = p.options.map((o: any) => wholePrice(o, retainer))
 const years = p.options.map((o: any) => offerSelection(p.options, p.deposit_bps, o.id, [], p).fees?.firstYearCents ?? packageTotal(o))
 return { currency: p.currency, fromCents: Math.min(...cents), toCents: Math.max(...cents),
  ...(years.some((year: number, i: number) => year !== cents[i]) ? { countedInReportsCents: Math.max(...years) } : {}) }
}

/** One read for the day's work and for what was decided. It reports records. It changes and sends nothing. */
export async function readOverview(env: Bindings, actor: Actor, input: Request) {
 need(actor.role === 'agent' && actor.keyId && actor.scopes?.includes('proposals.read'), 'Proposal access is required', 403)
 const db = env.DB, { limit = 50, offset = 0 } = input
 const { proposals, now } = await salesReport(env, actor, 'queue')
 const ids = JSON.stringify(proposals.map(p => p.id)), listed = 'IN (SELECT value FROM json_each(?))'
 const read = (sql: string) => db.prepare(sql).bind(ids)
 const [zones, questions, bounces, followups, requests, optouts, contacts, withdrawals, outcomes, refusals, copies] = await db.batch<any>([
  db.prepare('SELECT time_zone FROM p_members WHERE operator_id=?').bind(actor.id),
  db.prepare(`SELECT q.id,q.proposal_id,q.created_at,(SELECT MAX(a.created_at) FROM p_question_answers a WHERE a.question_id=q.id) AS answered_at,
    EXISTS(SELECT 1 FROM p_internal_threads t WHERE t.proposal_id=q.proposal_id AND t.resolved_at IS NULL AND t.block_id='agent:'||?||':reply:'||q.id) AS held
   FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id WHERE p.id ${listed} AND ${waitingThreadSql} ORDER BY q.created_at,q.id`).bind(actor.keyId, ids),
  read(`SELECT proposal_id,MIN(created_at) AS at FROM p_bounce_notices WHERE closed_at IS NULL AND proposal_id ${listed} GROUP BY proposal_id`),
  read(`SELECT proposal_id,revision,due_date,closed_at FROM p_followups WHERE proposal_id ${listed}`),
  read(`SELECT proposal_id,revision,status FROM p_send_requests WHERE proposal_id ${listed} ORDER BY requested_at`),
  db.prepare(`SELECT proposal_id,revision FROM p_reminder_optouts WHERE proposal_id ${listed} UNION SELECT p.id,p.revision FROM p_proposals p JOIN p_clients c ON c.id=p.client_id WHERE p.id ${listed} AND ${stoppedSql('c.email')}`).bind(ids, ids),
  // When the buyer last did something on record. Page views are private tracking and never count.
  db.prepare(`SELECT proposal_id,MAX(at) AS at FROM (SELECT proposal_id,created_at AS at FROM p_questions
   UNION ALL SELECT q.proposal_id,a.acknowledged_at FROM p_question_answers a JOIN p_questions q ON q.id=a.question_id
   UNION ALL SELECT i.proposal_id,a.created_at FROM p_input_answers a JOIN p_input_items i ON i.id=a.item_id
   UNION ALL SELECT proposal_id,received_at FROM p_mail_replies) WHERE proposal_id ${listed} GROUP BY proposal_id`).bind(ids),
  read(`SELECT proposal_id,revision,withdrawn_at,reason FROM p_withdrawals WHERE proposal_id ${listed}`),
  read(`SELECT proposal_id,revision,kind,actor_role,occurred_at,reason FROM (SELECT * FROM p_outcomes UNION ALL SELECT * FROM p_outcome_records) WHERE proposal_id ${listed}`),
  // The newest mail that carries the buyer's current link, when the mail service definitely refused it.
  read(`SELECT m.proposal_id,m.created_at AS at,m.held_reason FROM p_mail m WHERE m.proposal_id ${listed} AND ${refusedSql()} AND NOT EXISTS(
    SELECT 1 FROM p_mail n WHERE n.proposal_id=m.proposal_id AND n.rowid>m.rowid AND EXISTS(SELECT 1 FROM p_shares s WHERE s.proposal_id=n.proposal_id AND instr(n.body,s.token)))
   AND EXISTS(SELECT 1 FROM p_shares s WHERE s.proposal_id=m.proposal_id AND instr(m.body,s.token))`),
  // A buyer's or signer's signed copy that certainly did not leave. After the owner's code no mailbox is proved, so none is emailed.
  db.prepare(`SELECT c.proposal_id,MIN(m.created_at) AS at FROM p_completion_mail c JOIN p_mail m ON m.id=c.mail_id WHERE c.proposal_id ${listed} AND c.party<>'firm' AND ${refusedSql()} GROUP BY c.proposal_id
   UNION ALL SELECT a.proposal_id,a.accepted_at FROM p_acceptances a JOIN p_signature_facts f ON f.proposal_id=a.proposal_id AND f.revision=a.revision WHERE f.method='owner code' AND a.proposal_id ${listed}`).bind(ids, ids),
 ])
 const approvedUnsent = proposals.filter(p => p.approved_at !== null && (p.negotiating || p.status === 'approved')).map(p => p.id)
 const asks = approvedUnsent.length ? (await db.prepare(`SELECT json_extract(a.saved,'$.summary.target.id') AS proposal_id,a.state,json_extract(a.saved,'$.expires_at') AS expires,u.at
  FROM agent_door_approvals a JOIN agent_door_audit u ON u.id=json_extract(a.saved,'$.decision_id')
  WHERE json_extract(a.saved,'$.tool') IN ('platter.proposals.send','platter.revisions.send') AND json_extract(a.saved,'$.summary.target.id') IN (SELECT value FROM json_each(?)) ORDER BY u.sequence`)
  .bind(JSON.stringify(approvedUnsent)).all<{ proposal_id: string; state: string; expires: string; at: string }>()).results : []
 // An approval given after the request is for a later revision, so the old answer no longer speaks for it.
 const askedFor = (p: any): Facts['asked'] => {
  const last = asks.findLast(row => row.proposal_id === p.id && Date.parse(row.at) >= p.approved_at)
  return last?.state === 'rejected' || last?.state === 'pending' && Date.parse(last.expires) > now ? { state: last.state, at: Date.parse(last.at) } : undefined
 }
 const zone = zones.results[0]?.time_zone ?? await installationZone(db), date = (at: number) => localDate(at, zone)
 // Money due, late or returned needs the same grant as the billing read. Other keys never learn of it.
 const moneyFor = actor.scopes?.includes('settlements.read') ? await signedMoney(db, actor) : new Map<string, SignedMoney>()
 const itemsFor = await inputItems(db, proposals.map(p => p.id)), questionsFor = groupRows(questions.results, 'proposal_id')
 const changesFor = await agreementChanges(db, proposals.map(p => p.id)), answersWait = await answerWaits(db, actor), signersFor = await offerSigners(db, proposals)
 const clientHas = await clientOffers(db, proposals.filter(p => !p.acceptance).map(p => p.id), actor)
 const current = (rows: any[], p: any, revision = p.revision) => rows.findLast(row => row.proposal_id === p.id && row.revision === revision)
 const about = (p: any) => ({ id: p.id, title: p.title, clientName: p.clientName })

 const work = proposals.flatMap(p => {
  if (p.status === 'withdrawn') return []
  const signed = Boolean(p.acceptance), items = itemsFor(p.id)
  // Agreement questions belong to the private read. A plain proposal grant never learns of them.
  const waiting = signed && !canReadPrivateFollowups(actor) ? [] : questionsFor(p.id)
  // A cancelled job asks nothing more of its buyer, whatever was requested for it.
  const summary = inputSummary(items), inputs = changesFor(p.id).at(-1)?.kind === 'cancelled' ? { ...summary, owedByBuyer: [] } : summary
  let money = signed ? moneyFor.get(p.id) : undefined
  const copyRefusedAt = signed ? copies.results.find((row: any) => row.proposal_id === p.id)?.at ?? null : null
  // A job signed this week is not finished yet.
  if (money?.waitingForWorkCents && !money.dueCents && !money.lateCents && !money.returnedOpenCents && !money.overpaidCents && !money.oldPaymentRequestOpen && now - p.acceptance.acceptedAt < quietDays * 86400000) money = undefined
  if (signed && !money && !waiting.length && !inputs.owedByBuyer.length && !inputs.owedByFirm.length && !(copyRefusedAt !== null && now - copyRefusedAt < quietDays * 86400000)) return []
  const bouncedAt = signed ? null : bounces.results.find((row: any) => row.proposal_id === p.id)?.at ?? null
  const next = nextStep(p, { questions: waiting as any, answersWait, bouncedAt, refused: signed ? null : refusals.results.find((row: any) => row.proposal_id === p.id) ?? null, inputs, money, copyRefusedAt, asked: askedFor(p), clientHas: clientHas.get(p.id), signers: signersFor(p), ways: signed ? null : withoutMail(env, p, Boolean(p.publicSigningCompany)), followup: current(followups.results, p), request: current(requests.results, p),
   optedOut: Boolean(current(optouts.results, p)), fromBuyer: contacts.results.find((row: any) => row.proposal_id === p.id)?.at ?? null }, actor, now, zone, date)
  return [{ ...about(p), revision: p.revision, version: p.version, status: p.negotiating ? 'negotiating' : p.status, ownerId: p.sales_owner_id,
   next: { ...next, since: next.since === null ? null : date(next.since) }, offer: signed ? null : offered(p), ...(money ? { money: { currency: money.currency, ...(money.dueCents ? { dueCents: money.dueCents } : {}), lateCents: money.lateCents, returnedOpenCents: money.returnedOpenCents, ...(money.overpaidCents ? { overpaidCents: money.overpaidCents } : {}), review: money.review } } : {}),
   ...(copyRefusedAt === null ? {} : { signedCopy: { sent: false, how: copyByHand } }),
   sentOn: p.expiry.sentAt === null ? null : date(p.expiry.sentAt), closesOn: signed || p.expiry.deadlineAt === null ? null : date(p.expiry.deadlineAt) }]
 })
 const value = (row: typeof work[number]) => row.offer?.toCents ?? 0
 work.sort((a, b) => steps.indexOf(a.next.step) - steps.indexOf(b.next.step)
  || (a.next.since ?? '9999').localeCompare(b.next.since ?? '9999') || value(b) - value(a) || a.id.localeCompare(b.id))
 const end = offset + limit, listedNow = work.slice(offset, end), limits = await offerLimits(db, actor, listedNow.map(row => row.id))
 const outlook = await reminderOutlooks(env, listedNow.filter(row => row.offer || row.status === 'sent').map(row => row.id), actor)
 const open = await Promise.all(listedNow.map(async row => {
  const reminders = await outlook(row.id)
  return { ...row, ...(limits.has(row.id) ? { limits: limits.get(row.id) } : {}), ...(reminders ? { reminders } : {}) }
 }))
 const there = await currentOffers(db), elsewhere = await offerLines(db, there.filter(entry => ['open', 'unknown'].includes(entry.offer.state) || awaitingPayment(entry)))
 // The amounts stay private. That this list leaves them out does not.
 const blind = !actor.scopes?.includes('settlements.read') && proposals.some(p => p.acceptance)
 const result = { ...(blind ? { signedMoneyHidden: 'Money due on signed agreements is not listed here. Seeing it needs the settlements.read permission.' } : {}), ...(elsewhere.length ? { openElsewhere: { count: elsewhere.length, offers: elsewhere.slice(0, 50), how: 'These are with buyers in the product you moved from, or signed there with money still to come, by its last report. Follow them up there and do not send them again from Platter. Do not follow up one marked askedNotToBeEmailed: its reminders there need switching off. totalCents is what that report said, not what the buyer owes now: read the note and never ask for money from this list alone. A lower price or cancellation agreed since is recorded in that product, and here with notes on a new platter.movein.preview of its report. Import the report again to bring over what changed there.' } } : {}), observedAt: now, today: date(now), timeZone: zone, open, ...(limits.size ? { limitsGuide } : {}), openCount: work.length, nextOffset: end < work.length ? end : null }
 if (input.decidedFrom === undefined || input.decidedTo === undefined) return result

 const from = startOfDate(input.decidedFrom, zone), before = startOfDate(addDays(input.decidedTo, 1), zone), within = (at: number) => at >= from && at < before
 const signed = [], lost = [], withdrawn = [], recordedWon = []
 for (const p of proposals) {
  if (p.acceptance) {
   const { revision, optionId, totalCents, depositCents, acceptedAt, currency } = p.acceptance
   if (within(acceptedAt)) signed.push({ ...about(p), revision, signedOn: date(acceptedAt), chosen: p.options.find((o: any) => o.id === optionId)?.label ?? null,
    currency, totalCents, depositCents })
   continue
  }
  // Only the offer now in force can be lost. One that was reissued since is open again.
  if (p.status !== 'withdrawn') continue
  const outcome = current(outcomes.results, p), withdrawal = current(withdrawals.results, p), at = outcome?.occurred_at ?? withdrawal?.withdrawn_at
  if (at === undefined || !within(at)) continue
  const row = { ...about(p), revision: p.revision, on: date(at), reason: outcome?.reason ?? withdrawal.reason, offer: offered(p) }
  if (!outcome) withdrawn.push(row)
  else if (outcome.kind === 'won') recordedWon.push(row)
  else lost.push({ ...row, by: outcome.kind === 'declined' ? 'buyer' : 'firm' })
 }
 const totals = new Map<string, { currency: string; count: number; totalCents: number; depositCents: number }>()
 for (const row of signed) if (row.totalCents !== null) {
  const total = totals.get(row.currency) ?? { currency: row.currency, count: 0, totalCents: 0, depositCents: 0 }
  total.count++; total.totalCents += row.totalCents; total.depositCents += row.depositCents
  need(Number.isSafeInteger(total.totalCents), 'Signed value exceeds the exact reporting limit', 409)
  totals.set(row.currency, total)
 }
 return { ...result, decided: { from: input.decidedFrom, to: input.decidedTo, signed: signed.map(row => { const change = changesFor(row.id).at(-1); return change ? { ...row, currentTotalCents: change.totalCents } : row }), signedTotals: [...totals.values()], lost, withdrawn, recordedWon,
  note: 'Signed totals are the prices as signed, not money received. A row with currentTotalCents was changed by agreement since, and that is its whole price now. An expired offer is still open and listed above. recordedWon has no signature.' } }
}
