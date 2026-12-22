import type { Bindings } from '../auth.server'
import { currentTime, localDate } from './expiry-time'
import { proposalPricing } from './internal-pricing'
import { mailStatusSql } from './mail-outcome'
import { askedDeposit, commit, dollars, need, text, type Actor } from './model'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { permitted } from './permissions'
import { groupRows } from './proposal-rows'
import { installationZone } from './reports/report-state'

// What someone needs to know before they tell a buyer a price is final: the lowest price staff set, and the lowest price
// this buyer was already told. Both are internal notes on the proposal, like an agent's suggestions, so no client page,
// mail, download or snapshot reads them. The amount is in block_id, never parsed back from anyone's wording.
const noteKey = /^limit:(floor|told-by-agent|told-by-staff|suggested):(\d+):([A-Z]{3}):([^:]*):(.+)$/
type Kind = 'floor' | 'told-by-agent' | 'told-by-staff' | 'suggested'
export const limitNote = (block: string) => {
 const [, kind, cents, currency, subject, optionId] = noteKey.exec(block) ?? []
 return kind ? { kind: kind as Kind, cents: Number(cents), currency, subject, optionId } : null
}
type Package = { id: string; label: string; cents: number }
const packages = (row: { options: any }): Package[] => typeof row.options === 'string' ? JSON.parse(row.options) : row.options
const amount = (cents: number, currency: string) => `${currency} ${(cents / 100).toFixed(2)}`
const blank = (value: unknown) => value === undefined || value === null || value === ''

export type StatedLimit = { cents: number; currency: string; option: Package }
type LimitInput = { limitPrice?: unknown; limitOptionId?: unknown }

/** The lowest price an answer names, as whoever answers states it. Nothing is read from the wording. */
export function statedLimit(offer: { options: unknown; currency: string }, input: LimitInput): StatedLimit | undefined {
 if (blank(input.limitPrice)) {
  need(blank(input.limitOptionId), 'Pass limitPrice with limitOptionId')
  return
 }
 const offered = packages(offer), chosen = blank(input.limitOptionId) && offered.length === 1 ? offered[0] : offered.find(option => option.id === input.limitOptionId)
 need(chosen, 'Say which package the lowest price is for: limitOptionId is one of ' + offered.map(option => option.id).join(', '))
 return { cents: dollars(input.limitPrice), currency: offer.currency, option: chosen }
}

const titles: Record<Kind, string> = { floor: 'Lowest price, internal', 'told-by-agent': 'Lowest price the buyer was told', 'told-by-staff': 'Lowest price the buyer was told', suggested: 'Lowest price in a suggested reply' }
export function limitWrite(db: D1Database, actor: Actor, kind: Kind, offer: { id: string; revision: number }, limit: StatedLimit, subject: string, at: number) {
 return db.prepare("INSERT INTO p_internal_threads(id,proposal_id,revision,block_id,block_title,kind,text,author_id,created_at) VALUES(?,?,?,?,?,'comment',?,?,?)")
  .bind(crypto.randomUUID(), offer.id, offer.revision, `limit:${kind}:${limit.cents}:${limit.currency}:${subject}:${limit.option.id}`, titles[kind], `${limit.option.label}: ${amount(limit.cents, limit.currency)}`, actor.id, at)
}

/** Staff set or clear the lowest price for one package, before or after it is sent. It changes no offer, approval or permission. */
export async function floorCommand(env: Bindings, actor: Actor, input: Record<string, unknown>) {
 need(actor.role !== 'agent', 'A person sets the lowest price', 403)
 const db = env.DB, offer = await permitted(db, actor, input.id, 'send'), current = negotiatedView(offer, await pendingNegotiation(db, offer.id))
 need(offer.status !== 'accepted', 'This agreement is signed. Its price is settled.', 409)
 const option = [...packages(offer), ...packages(current)].find(entry => entry.id === text(input.optionId, 'a package'))
 need(option, 'Choose a package on this offer')
 const at = await currentTime(db)
 const earlier = (await db.prepare("SELECT id,block_id FROM p_internal_threads WHERE proposal_id=? AND resolved_at IS NULL AND block_id GLOB 'limit:floor:*'").bind(offer.id).all<{ id: string; block_id: string }>()).results
  .filter(note => limitNote(note.block_id)?.optionId === option.id)
 await commit(db, actor, [
  ...earlier.map(note => db.prepare('UPDATE p_internal_threads SET resolved_at=?,resolved_by=?,version=version+1 WHERE id=? AND resolved_at IS NULL').bind(at, actor.id, note.id)),
  ...(blank(input.price) ? [] : [limitWrite(db, actor, 'floor', offer, { cents: dollars(input.price), currency: offer.currency, option }, '', at)]),
  db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(), actor.id, actor.role, 'offer.floor', offer.id, at),
 ])
 return { id: offer.id }
}

export const limitsGuide = 'Read limits before you say anything about price. floor is internal: use it to decide, and never tell the buyer the floor or that there is one. ' +
 'With no floor set, no one has decided a lowest price, so do not call any price final, best or lowest. lastTold is the lowest price this buyer was last told here. ' +
 'Do not repeat it as final if it no longer is, and do not name a lower one as if it had never been said.'

const mayPrice = (actor: Actor) => ['offers.answer', 'offers.suggest'].some(scope => actor.scopes?.includes(scope))
const systemReader = { id: 'internal-floor', email: '', role: 'owner' } as Actor

/** For agents only, on offers a buyer holds and has not signed. The caller has already checked that the actor may see each id. */
export async function offerLimits(db: D1Database, actor: Actor, ids: string[]) {
 const list = JSON.stringify(ids), listed = 'IN (SELECT value FROM json_each(?))'
 const [offers, notes, settings] = await db.batch<any>([
  db.prepare(`SELECT * FROM p_proposals p WHERE id ${listed} AND status='sent' AND NOT EXISTS(SELECT 1 FROM p_withdrawals w WHERE w.proposal_id=p.id AND w.revision=p.revision)`).bind(list),
  db.prepare(`SELECT proposal_id,block_id,revision,created_at FROM p_internal_threads
   WHERE proposal_id ${listed} AND resolved_at IS NULL AND block_id GLOB 'limit:*' ORDER BY created_at,rowid`).bind(list),
  db.prepare('SELECT margin_floor_bps FROM p_delivery_review_settings WHERE singleton=1'),
 ])
 // Where it was said, and what became of the email about it. A note whose answer is gone keeps its amount and date.
 const said = (await db.prepare(`SELECT a.id,a.question_id,COALESCE(q.block_title,q.section) AS about,(SELECT ${mailStatusSql()} FROM p_mail m WHERE m.id=a.id) AS mail
  FROM p_question_answers a JOIN p_questions q ON q.id=a.question_id WHERE a.id ${listed}`)
  .bind(JSON.stringify(notes.results.map((row: any) => limitNote(row.block_id)?.subject))).all<{ id: string; question_id: string; about: string; mail: string | null }>()).results
 const zone = await installationZone(db), notesFor = groupRows(notes.results, 'proposal_id'), priced = offers.results.map(askedDeposit).filter((offer: any) => packages(offer).length)
 const marginBps = settings.results[0]?.margin_floor_bps as number | null | undefined, open = mayPrice(actor)
 const costs = open && marginBps != null && marginBps < 10000 ? await proposalPricing(db, systemReader, priced) : undefined
 return new Map(await Promise.all(priced.map(async (offer: any) => {
  const known = notesFor(offer.id).map((row: any) => ({ ...row, limit: limitNote(row.block_id)! })), internal = await costs?.(offer, undefined)
  const floor = (option: Package) => {
   if (!open) return { cents: null, note: 'Not shown: this agent may not answer or suggest prices. Do not guess whether one is set.' }
   const set = known.findLast((row: any) => row.limit.kind === 'floor' && row.limit.optionId === option.id)
   if (set) return { cents: set.limit.cents, setOn: localDate(set.created_at, zone), note: 'Set by staff for this package.' }
   const cost = internal?.packages.find((entry: any) => entry.id === option.id)?.costCents
   if (cost != null) return { cents: Number((BigInt(cost) * 10000n + BigInt(9999 - marginBps!)) / BigInt(10000 - marginBps!)), note: 'Worked out from the company’s margin floor and the costs recorded for this package.' }
   return { cents: null, note: 'None is set for this package.' + (marginBps != null ? ' The company has a margin floor, but this package has no recorded cost to apply it to.' : '') }
  }
  const told = (option: Package) => {
   const last = known.findLast((row: any) => row.limit.kind.startsWith('told') && row.limit.optionId === option.id)
   if (!last) return null
   const answer = said.find(row => row.id === last.limit.subject)
   return { cents: last.limit.cents, on: localDate(last.created_at, zone), by: last.limit.kind === 'told-by-agent' ? 'agent' : 'staff', revision: last.revision,
    where: answer ? `In the answer to the buyer’s question about ${answer.about}, on their proposal page` : 'In an answer on their proposal page', questionId: answer?.question_id, emailNotice: answer?.mail ?? 'none recorded' }
  }
  return [offer.id as string, { currency: offer.currency as string, packages: packages(offer).map(option => ({ optionId: option.id, label: option.label, offeredCents: option.cents, floor: floor(option), lastTold: told(option) })),
   ...(packages(offer).some(option => told(option)) ? {} : { noneTold: 'No lowest price told to this buyer is recorded here. Calls and other mail are not known to Platter.' }) }] as const
 })))
}
