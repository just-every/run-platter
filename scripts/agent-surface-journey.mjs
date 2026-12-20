// Disposable store only. The lab supplies a CONSULT catalog item and retained
// agreement history. References point into the decoded MCP text result.
const from = ($from, pointer) => ({ $from, pointer })
const clientId = from('contact', '/id')
const draft = {
 clientId, title: 'Lab quote', scope: 'One hour', depositPercent: 25,
 packages: [{ id: 'one', label: 'Consultation', price: '100.00' }],
}
const due = { period: 'due', limit: 1 }
const february = { firstSentFrom: '2024-02-01', firstSentTo: '2024-02-29' }
const step = (id, tool, args) => ({ id, tool, args, expect: [{ class: 'standard' }] })

export const journey = [
 step('prices', 'read_catalog', {}),
 step('contact', 'create_client', { name: 'Lab contact', email: 'contact@example.test' }),
 step('notes', 'prepare_from_notes', {
  discoveryClientId: clientId, discoveryTitle: 'Lab consultation', discoveryDeposit: 25,
  discoveryNotes: '[01:02] Requirement: CONSULT',
 }),
 step('templates', 'search_templates', {}),
 step('starter', 'prepare_from_template', {
  clientId, templateId: from('templates', '/templates/0/id'), templateVersion: from('templates', '/templates/0/version'),
 }),
 step('draft', 'prepare_proposal', draft),
 step('revision', 'revise_proposal', {
  ...draft, id: from('draft', '/id'), version: from('draft', '/version'), scope: 'One hour with written summary',
 }),
 step('inspect', 'read_proposal', {
  id: from('revision', '/id'), revision: from('revision', '/revision'), version: from('revision', '/version'),
 }),
 step('review', 'request_send', { id: from('inspect', '/id'), revision: from('inspect', '/revision') }),
 step('outcome', 'read_engagement', { id: from('inspect', '/id') }),
 step('due', 'platter.followups.list', due),
 step('next', 'platter.followups.list', { ...due, cursor: from('due', '/nextCursor') }),
 // Separate, previously accepted fixture. Review never creates an agreement.
 step('accepted', 'search_proposals', { status: 'accepted' }),
 step('agreement', 'read_proposal', { id: 'reissue', revision: 2, version: 1 }),
 step('balance', 'read_settlements', { id: from('agreement', '/id'), receivedTo: '2024-03-31' }),
 step('renewals', 'read_agreement_renewals', { renewalFrom: '2024-03-01', renewalTo: '2024-03-31' }),
 step('firstSends', 'read_proposal_cohort', february),
 step('funding', 'read_funded_proposal_cohort', { ...february, cutoff: '2024-03-31' }),
]
