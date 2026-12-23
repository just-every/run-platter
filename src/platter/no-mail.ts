import { mailOff } from '../mail.server.mjs'
import type { Bindings } from '../auth.server'
import { recipientPlan } from './recipients'
import { smsTransportConfigured } from './sms'

/** What selling without email rests on. Acceptance by link keeps its check. These are the proofs that need no email. */
export type NoMail = { inPerson: boolean; ownerCode: boolean; textCodes: boolean; paper: boolean; countersigner: boolean }

/** A signer who came from a public form named themselves, so only an emailed code proves who signs in Platter. */
export function noMailFacts(row: { recipient_plan?: unknown }, texts: boolean, publicForm: boolean): NoMail {
 const plan = recipientPlan(row)
 return { inPerson: !publicForm, ownerCode: !publicForm && !plan.length, textCodes: !publicForm && !plan.length && texts, paper: !plan.length, countersigner: plan.some(person => person.role === 'countersigner') }
}
/** Null when email is on. Only then can a client get the emailed code that accepting by link needs. */
export const withoutMail = (env: Bindings, row: { recipient_plan?: unknown }, publicForm: boolean) => mailOff(env) ? noMailFacts(row, smsTransportConfigured(env), publicForm) : null
/** Whether an answer or reminder can leave by email: the company's email is on, or the sender's own connected mailbox carries it. */
export const mailLeaves = async (env: Bindings, senderId: string) => !mailOff(env) || Boolean(await env.DB.prepare(
 "SELECT 1 FROM p_connections WHERE operator_id=? AND provider IN ('gmail','microsoft') AND status='connected' AND broken_at IS NULL").bind(senderId).first())
export const fromPublicForm = async (db: D1Database, id: string) => Boolean(await db.prepare('SELECT 1 FROM p_public_signing_submissions WHERE proposal_id=?').bind(id).first())

const inPerson = 'In person: under In-person signing on the proposal page a person hands their own device to the client, who chooses and signs there.'
const onPaper = 'On a copy: a person downloads Export A4 PDF or Export US Letter PDF on the proposal page once the offer is sent, and sends it to the client. The client signs it on screen or on paper and sends it back, and the owner uploads it under Record acceptance signed outside Platter.'
const byText = 'By text code: text messages are set up. Once a person records the client’s consent to verification texts and requires a text code, both under SMS Settings on the proposal page, the client can accept by link.'

const byOwnerCode = 'With a code from the owner: once the offer is sent, the owner makes a code under Acceptance code on the proposal page and tells it to the client, for example by phone. The client enters it at the link and accepts there. It works once, within one day, for this revision only. No agent can make it.'

/** The ways this offer can be accepted without email, in words for an agent to pass on. */
export const waysWithoutMail = (facts: NoMail) => [
 ...(facts.ownerCode ? [byOwnerCode] : []),
 !facts.inPerson ? 'This client came from a public form, so signing in Platter needs an emailed code and waits until email is on.'
  : facts.countersigner ? inPerson + ' The countersigner needs an emailed code, so this offer completes only once email is on.' : inPerson,
 ...(facts.paper ? [onPaper] : []), ...(facts.textCodes ? [byText] : [])]

export const noMailReason = 'Email is off for this company. Platter cannot email this offer, and the client cannot get the emailed code that accepting by link needs.'
/** Only a person can take the next step, so an agent hands them exactly this. */
export const sendByHand = (facts: NoMail) => 'Tell the person you work for: they press Send this invitation on the proposal page, which freezes the offer and shows a client link, and pass that link on themselves so the client can read the offer. Then the client accepts in one of these ways. '
 + waysWithoutMail(facts).join(' ') + ' Do not tell the client they can accept by the link alone.'
export const noMailNext = (facts: NoMail) => 'Nothing changed, so do not read or call again. ' + sendByHand(facts) + ' If the owner turns on email, inspect again.'
