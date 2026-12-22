import { ToolRefusal } from '../../modules/agent-door/index'

/** The name each key-based tool goes by at the shared door. Both run the same native action. */
export const doorNames: Record<string, string> = {
 read_catalog: 'platter.catalog.read', create_client: 'platter.clients.create', search_templates: 'platter.templates.search',
 prepare_proposal: 'platter.drafts.prepare', prepare_from_template: 'platter.drafts.prepare_from_template', prepare_from_notes: 'platter.drafts.prepare_from_notes',
 revise_proposal: 'platter.drafts.revise', request_send: 'platter.proposals.request_review', inspect_delivery: 'platter.deliveries.inspect',
 search_proposals: 'platter.proposals.search', read_proposal: 'platter.proposals.read', read_engagement: 'platter.proposals.engagement',
 read_settlements: 'platter.settlements.read', read_agreement_renewals: 'platter.reports.renewals', read_proposal_cohort: 'platter.reports.first_sends',
 read_funded_proposal_cohort: 'platter.reports.funded',
}
const names = new RegExp(`\\b(${Object.keys(doorNames).join('|')})\\b`, 'g')
const phrases: [RegExp, string][] = [
 [/, and this key sends first invitations only\. Ask a person to send it, or the owner for a key with revisions\.deliver\./g, '. Ask a person to send it, or use platter.revisions.inspect and platter.revisions.send, which need the revisions.deliver permission.'],
 [/ask for a key with ([a-z.]+[a-z])/g, 'ask for the $1 permission'], [/\bif this grant lists it\b/g, 'if you have permission for it'],
 [/needs a key the owner gave ([a-z.]+[a-z])/g, 'needs the $1 permission'],
 [/\bthis key(?:’s|'s) owner\b/gi, 'the owner you work for'], [/\bits key owner\b/g, 'the owner you work for'],
 [/\bthe key owner’s\b/g, 'the owner’s'], [/\bthis key\b/g, 'this agent'], [/\bYour key is\b/g, 'You are'],
 [/\bthe same operation key\b/g, 'the same idempotency_key'], [/\bLook up this operation later\b/g, 'Look it up later with platter.deliveries.lookup'],
 [/\bUse a new grant\b/g, 'Ask for access'],
]
/** Platter’s own words for a key holder, said for an agent at this door. Never pass it text a buyer or a person wrote. */
export const doorWords = (text: string) => phrases.reduce((words, [pattern, to]) => words.replace(pattern, to),
 text.replace(names, name => doorNames[name]))

const kinds: Record<number, [string, string]> = {
 400: ['invalid_request', 'Correct the named value and call again.'],
 401: ['access_ended', 'Stop calling Platter and report that this agent’s access ended.'],
 403: ['not_permitted', 'Do not look for a way around it. Tell the person you work for what is needed, or carry on with permitted work.'],
 404: ['record_not_found', 'Find the current id with platter.proposals.search or platter.proposals.overview.'],
 409: ['record_changed', 'Read the record again. If the work is still right, call again with its current identifiers and a new idempotency_key.'],
}
/** Native refusals keep their own words. An unexpected failure stays one, so the door never calls it a refusal. */
export function refusal(error: unknown): unknown {
 const status = Number((error as { status?: number })?.status)
 if (error instanceof ToolRefusal || !(status >= 400 && status < 500)) return error
 const [code, next] = kinds[status] ?? kinds[400], message = doorWords((error as Error).message)
 return new ToolRefusal(code, message, { next: status === 409 && /\bapproval\b/i.test(message)
  ? 'If nobody has been asked, use platter.proposals.request_review. After a person approves it in Platter, read the proposal again for its new version.' : next })
}
