import type { Bindings } from '../auth.server'
import { answerScopes, deliveryScopes, inputScopes, offerAnswerScopes, revisionScopes } from './agent-registry'
import { answerWaits, approvalPlan } from './approvals'
import { messageScope, messageStanding } from './client-message'
import { inspectDelivery } from './delivery-intent'
import { currentTime, localDate } from './expiry-time'
import { askStanding, buyerPage } from './inputs/ask'
import { remindedToday, reminderStanding } from './inputs/notices'
import { need, type Actor } from './model'
import { offerSigners } from './named-signers'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { fromPublicForm, noMailReason,waysWithoutMail, withoutMail } from './no-mail'
import { clientOffer } from './open-offer'
import { permitted } from './permissions'
import { waitingThreadSql } from './questions'
import { recipientPlan } from './recipients'
import { installationZone } from './reports/report-state'
import { signerMethod } from './signer-methods'
import { knownStops, saidStop, spelled } from './stops'

type Option = {
 act: 'send_first_offer' | 'send_revised_offer' | 'send_link_again' | 'answer_question' | 'write_message' | 'ask_for_items' | 'remind_about_items'
 /** True only when it can happen now. `by` says who does it. */
 can: boolean; by?: 'agent' | 'person'; tools?: string[]; reason?: string; note?: string
}

/** The act's own check decides. Its refusal, said before anything is promised, is the reason here. */
async function standing<T>(check: () => Promise<T>): Promise<{ value: T; refused?: undefined } | { refused: string; status: number }> {
 try { return { value: await check() } } catch (error) {
  const status = Number((error as { status?: number }).status)
  if (!(status >= 400 && status < 500)) throw error
  return { refused: (error as Error).message, status }
 }
}

/** Everything Platter can send this buyer or ask of them, and what stands in the way now. It reads only and sends nothing. */
export async function readBuyerOptions(env: Bindings, actor: Actor, input: Record<string, any>) {
 need(actor.role === 'agent' && actor.scopes?.includes('proposals.read'), 'Proposal access is required', 403)
 const db = env.DB, offer = await permitted(db, actor, input.id), row = negotiatedView(offer, await pendingNegotiation(db, offer.id))
 const clientHas = await clientOffer(db, offer.id, actor)
 const has = (scopes: readonly string[]) => scopes.every(scope => actor.scopes?.includes(scope)), mine = offer.sales_owner_id === actor.id
 const client = (await db.prepare('SELECT name,email FROM p_clients WHERE id=?').bind(offer.client_id).first<{ name: string; email: string }>())!
 // An offer that names who signs it goes to each of them, and one who may not be emailed holds the whole send.
 const plan = recipientPlan(offer), addresses = plan.length ? plan.flatMap(person => person.email ?? []) : [client.email]
 const signers = (await offerSigners(db, [offer]))(offer), stops = await knownStops(db, [client.email, ...addresses])
 const stopOf = (address: string) => { const stop = stops.get(spelled(address)); return stop?.active ? stop : null }
 const held = addresses.find(stopOf), stoppedReason = held && saidStop(stopOf(held), plan.length ? held : undefined) + ' Only the owner can lift that, on Clients.'
 const emailStopped = Boolean(stopOf(client.email)), ways = withoutMail(env, row, await fromPublicForm(db, offer.id))
 // Without email a person still makes the client link, and passes it on themselves.
 const byHand = 'Email is off, so no email goes. A person makes the client link on the proposal page and passes it on themselves. The client can read the offer there, and accept only as accept says.'
 // A client who signs alone can still be handed the link by a person when they asked for no email.
 const linkOnly = !ways && !plan.length && emailStopped && saidStop(stopOf(client.email)) + ' So no email with this offer goes, from an agent or a person. A person presses Make the client link without email on the proposal page and passes the link on themselves. The client can accept at the link with a code they ask for, on that person’s device under In-person signing, or on a signed copy the owner uploads. Do not send by another route.'
 const no = (act: Option['act'], reason: string, note?: string): Option => ({ act, can: false, reason, note })

 const send = async (): Promise<Option> => {
  const act = row.negotiating || !['draft', 'approved'].includes(row.status) ? 'send_revised_offer' : 'send_first_offer'
  if (offer.status === 'accepted') return no(act, 'This agreement is signed. Its price or scope changes only by a recorded change or a change order a person prepares.')
  if (offer.status === 'withdrawn') return no(act, 'This offer was declined or withdrawn. A person decides whether to offer again.')
  if (offer.status === 'sent' && !row.negotiating) return no(act, 'There is no revised offer. The buyer has revision ' + offer.revision + ' and nothing else is waiting to go out.',
   'A person prepares one, or approves new words or a price from platter.offers.suggest. Until that is approved, do not say one is coming.')
  if (!ways && !linkOnly && mine && has(row.negotiating ? revisionScopes : deliveryScopes)) {
   const ready = await standing(() => inspectDelivery(env, actor, { id: row.id, revision: row.revision, version: row.version }))
   if (ready.refused === undefined) return { act, can: true, by: 'agent', tools: ['inspect_delivery', 'platter.proposals.send'], note: 'Company policy, or the owner’s yes where tools/list says one is needed, may still hold it. Say it is sent only once the send says so.' }
   if (ready.status !== 403) return no(act, ready.refused)
  }
  const approval = await approvalPlan(db, row, actor)
  if (approval.rejected) return no(act, `An approver rejected revision ${row.revision}. It needs changes first.`)
  if (!approval.complete || row.negotiating && !row.approved_by) return no(act, `Revision ${row.revision} is not approved yet.`)
  if (linkOnly) return { act, can: true, by: 'person', note: linkOnly }
  return stoppedReason && !ways ? no(act, stoppedReason) : { act, can: true, by: 'person', note: ways ? byHand : (signers ? 'Only the owner sends it, from the proposal page, to everyone who signs.' : 'A person sends it from the proposal page.') + ' It has not been sent.' }
 }

 const link = (): Option => offer.status !== 'sent' ? no('send_link_again', offer.status === 'accepted' ? 'This agreement is signed.' : 'The buyer holds no open offer.')
  : row.negotiating && !clientHas?.canSign ? no('send_link_again', clientHas?.says ?? 'The buyer holds no open offer.')
  : signers?.people.some(person => person.signedAt) ? no('send_link_again', 'Someone has already signed this revision, so no fresh links go out for it. A person writes to whoever has not signed.')
  : stoppedReason && !ways && !linkOnly ? no('send_link_again', stoppedReason) : { act: 'send_link_again', can: true, by: 'person', note: (ways ? byHand : linkOnly || 'A person sends a fresh link from the proposal page.') + ' The earlier link stops working.' }

 const at = await currentTime(db), zone = await installationZone(db), today = localDate(at, zone), signed = offer.status === 'accepted'
 const answer = async (): Promise<Option> => {
  const [question, parked] = await db.batch<any>([
   db.prepare(`SELECT 1 FROM p_questions q JOIN p_proposals p ON p.id=q.proposal_id WHERE p.id=? AND ${waitingThreadSql} AND NOT EXISTS(SELECT 1 FROM p_question_answers r WHERE r.question_id=q.id) LIMIT 1`).bind(offer.id),
   db.prepare('SELECT 1 FROM p_followups WHERE proposal_id=? AND revision=? AND (closed_at IS NOT NULL OR due_date>?)').bind(offer.id, row.revision, today),
  ])
  if (!question.results.length) return no('answer_question', 'The buyer has no unanswered question here.', signed ? 'write_message says whether a plain message can go.' : 'Agents cannot start a message to a buyer who has not signed. A person contacts them.')
  const note = signed ? 'The buyer reads it on their agreement page. No email goes out.' : 'The buyer reads it on their proposal page and is emailed about it.' + (ways ? ' Email is off, so no email goes and the buyer cannot verify to read it there: a person tells them directly.' : emailStopped ? ' They asked not to be emailed, and an answer to their own question is still emailed. If they want no email at all, a person tells them instead.' : '')
  const agent = mine && has(signed ? answerScopes : offerAnswerScopes) && (signed || !parked.results.length)
  const waits = agent && !signed && await answerWaits(db, actor) ? 'A person sends your answer from the proposal page first. ' : ''
  return { act: 'answer_question', can: true, by: agent ? 'agent' : 'person', tools: agent ? [signed ? 'platter.questions.answer' : 'platter.offers.answer'] : undefined, note: waits + note }
 }

 const write = async (): Promise<Option> => {
  const ready = await standing(() => messageStanding(env, actor, offer))
  if (ready.refused !== undefined) return no('write_message', ready.refused)
  const agent = mine && has([messageScope])
  return { act: 'write_message', can: true, by: agent ? 'agent' : 'person', tools: agent ? ['platter.clients.message'] : undefined, note: (signers ? `A plain email to ${ready.value.name}, who signed first, and to nobody else who signed. ` : 'A plain email to the person who signed. ') + (agent ? 'The owner’s yes may still hold it.' : 'A person writes it on the proposal page, under Write to the client.') }
 }

 const ask = async (): Promise<Option> => {
  const open = await standing(() => askStanding(db, offer))
  if (open.refused !== undefined) return no('ask_for_items', open.refused)
  const agent = has(inputScopes)
  return { act: 'ask_for_items', can: true, by: agent ? 'agent' : 'person', tools: agent ? ['platter.inputs.request'] : undefined, note: (await buyerPage(db, offer.id)).note.replace('No message was sent.', 'Asking sends no message.') + (ways ? ' Email is off, so the buyer cannot verify now: a person asks them directly.' : '') }
 }

 const remind = async (): Promise<Option> => {
  if (offer.status === 'withdrawn') return no('remind_about_items', 'This offer was declined or withdrawn.')
  const ready = await standing(() => reminderStanding(db, offer))
  if (ready.refused !== undefined) return no('remind_about_items', ready.refused)
  if (ways) return no('remind_about_items', 'Mail is off for this workspace. The owner checks mail settings.')
  if (await remindedToday(db, offer, ready.value.share.recipient, at, zone)) return no('remind_about_items', 'A reminder already went out today, and only one can go each day.', 'One can be drafted now for a person to send tomorrow.')
  return { act: 'remind_about_items', can: true, by: 'person', tools: has(inputScopes) ? ['platter.inputs.remind'] : undefined, note: 'An agent drafts it and a person decides whether to send it. Do not tell the buyer that one is coming.' }
 }

 const undecided = !['accepted', 'withdrawn'].includes(offer.status)
 const accept = ways && undecided ? await signerMethod(db, offer.id, offer.revision) === 'SMS code'
  ? { byLink: true, why: 'Email is off, and this offer asks for a text code instead of an emailed one.' }
  : { byLink: false, why: noMailReason, ways: waysWithoutMail(ways) } : undefined
 return { id: offer.id, revision: row.revision, version: offer.version, status: row.negotiating ? 'negotiating' : offer.status, buyer: { name: client.name, emailStopped }, ...(clientHas ? { clientHas } : {}),...(accept ? { accept } : {}),
  options: [await send(), link(), await answer(), await write(), await ask(), await remind()],
  guide: 'Tell the buyer about something only when it is listed here with can true, and as done only once its own tool or status says so. What is not listed, such as an invoice, a payment link or a file, no agent can send from Platter.' }
}
