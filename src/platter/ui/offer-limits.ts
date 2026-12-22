import { limitNote } from '../offer-limits'
import { date, escape, field, form, hidden, money, panel, proposalPath } from './shared'

const notes = (p: any) => (p.collaboration?.threads ?? []).flatMap((thread: any) => {
 const limit = thread.resolved_at ? null : limitNote(thread.block_id)
 return limit ? [{ ...limit, at: thread.created_at, by: thread.author_name }] : []
})
const decimal = (cents: number) => (cents / 100).toFixed(2)

/** Said beside a reply, so the next person or agent knows what this buyer was already told. */
export function limitFields(p: any, suggestionId?: string) {
 if (!p.options?.length) return ''
 const stated = suggestionId && notes(p).find((note: any) => note.kind === 'suggested' && note.subject === suggestionId)
 return field('Lowest price this reply names, if any', 'limitPrice', stated ? decimal(stated.cents) : '', 'inputmode="decimal"')
  + (p.options.length > 1 ? `<label>Package it is for<select name="limitOptionId"><option value="">No lowest price named</option>${p.options.map((option: any) =>
   `<option value="${escape(option.id)}"${stated && stated.optionId === option.id ? ' selected' : ''}>${escape(option.label)}</option>`).join('')}</select></label>` : '')
}

/** For staff who may send this offer. Agents that answer buyers read the same two facts. */
export function limitsPanel(p: any) {
 if (!p.canSend || p.acceptance || p.status === 'withdrawn' || !p.options?.length) return ''
 const known = notes(p)
 return panel('Lowest price', '<p>Firm use only. Agents that answer this buyer see it, and are told never to pass it on. Client pages, emails and downloads leave it out. It blocks nothing. ' +
  'With no price here, agents see one worked out from your company margin floor and the costs recorded for the package, or that none is set.</p>' + p.options.map((option: any) => {
  const about = known.filter((note: any) => note.optionId === option.id), floor = about.findLast((note: any) => note.kind === 'floor'), told = about.findLast((note: any) => note.kind.startsWith('told'))
  return `<article><h3>${escape(option.label)}</h3><p>${told ? `The buyer was last told ${money(told.cents, told.currency)} on ${date(told.at)}, in an answer from ${told.kind === 'told-by-agent' ? 'an agent' : escape(told.by)}.` : 'No lowest price told to this buyer is recorded.'}</p>`
   + form('offer.floor', proposalPath(p.id), hidden('id', p.id) + hidden('optionId', option.id) + field('Lowest price you would accept', 'price', floor ? decimal(floor.cents) : '', 'inputmode="decimal"') + '<button class="secondary">Save lowest price</button>') + '</article>'
 }).join(''))
}
