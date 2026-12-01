export const proposalSectionLabels = {
 scope: 'Scope of work',
 pricing: 'Pricing',
 terms: 'Terms',
 attachments: 'Attachments'
}
export const isProposalSection = (key: string) => Object.hasOwn(proposalSectionLabels, key) || key.startsWith('block:')
export const proposalReading = 'proposal'
export const packageReading = (optionId: string) => 'package:' + optionId
export const addOnReading = (optionId: string, itemId: string) => 'add-on:' + optionId + ':' + itemId
