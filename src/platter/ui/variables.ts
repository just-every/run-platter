import type { ProposalDocument } from '../documents/blocks'
import { missingMerge, variableCondition, variableNames } from '../variables'
import { unfilledVariables } from '../api/variables'
import { escape, field, form, hidden, panel, proposalPath } from './shared'

// Two blocks can have identical rendered wording. Only the saved pattern (or
// a still-unfilled token) identifies the text a personal template will reuse.
function draftUses(doc?: ProposalDocument) {
 const uses = new Map<string, { text: string[]; visibility: string[] }>()
 const record = (name: string, kind: 'text' | 'visibility', location: string) => {
  if (!name.startsWith('Custom.')) return
  const use = uses.get(name) ?? { text: [], visibility: [] }
  use[kind].push(location)
  uses.set(name, use)
 }
 for (const [i, block] of (doc?.blocks ?? []).entries()) {
  if (!['cover', 'heading', 'text', 'columns', 'case_study', 'table'].includes(block.type)) continue
  const location = 'block ' + (i + 1)
  const condition = variableCondition(block.condition ?? '')
  if (condition) record(condition[1], 'visibility', String(i + 1))
  for (const key of ['title', 'text', 'second'] as const) {
   if (block[key] === undefined) continue
   const pattern = doc?.merge?.patterns[`/document/blocks/${i}/${key}`] ?? block[key]
   if (!pattern.includes('{{')) continue
   const part = key === 'title' ? 'heading' : key === 'second' ? 'second column' : block.type === 'columns' ? 'first column' : 'text'
   for (const name of variableNames(pattern)) record(name, 'text', `${location} (${part})`)
  }
 }
 return uses
}

export function variablesPanel(p:any){
 if(!p.canEdit||!['draft','approved'].includes(p.status))return ''
 const missing=[...new Set([...unfilledVariables({title:p.title,scope:p.scope,terms:p.terms,options:p.options,document:p.document}),...missingMerge(p)])]
 const merge = p.document?.merge, values = merge?.values ?? {}
 const uses = draftUses(p.status === 'draft' ? p.document : undefined)
 for (const name of uses.keys()) {
  if (!Object.hasOwn(values, name) && !missing.includes(name)) missing.push(name)
 }
 const names = [...new Set([...missing, ...variableNames(Object.values(merge?.patterns ?? {})), ...(merge?.conditions ?? []), ...uses.keys()])].sort()
 // An empty input keeps the saved value. Show it separately so editing one
 // choice doesn't resubmit all the other values in the draft.
 const input = (name: string) => {
  const use = uses.get(name)
  if (!use) return field(name, 'variable:' + name, '')
  const saved = !Object.hasOwn(values, name) ? 'No saved value.' : values[name] === '' ? 'Saved as empty.' : 'Saved value “' + escape(values[name]) + '”.'
  const text = use.text.length ? ` {{${escape(name)}}} appears in ${use.text.join(', ')}.` : ''
  const visibility = use.visibility.length ? ` This value controls visibility for ${use.visibility.length === 1 ? 'block' : 'blocks'} ${use.visibility.join(', ')}.` : ''
  const id = 'draft-variable-' + escape(name)
  return field(name, 'variable:' + name, '', `aria-describedby="${id}"`) +
   `<p id="${id}" class="muted preserve"><span>${saved}</span>${text}${visibility}</p>`
 }
 const hint = uses.size ? `<p>Block references are for revision ${escape(p.revision)}. Reload after saving changes. Leave a field blank to keep its saved value. Select Deliberately clear to use an empty value.</p>` : ''
 return panel('Variables',`<p>Use tokens such as {{Client.Company}}, {{Contact.Title}}, {{Deal.Name}}, {{Deal.Amount}}, {{Sender.FirstName}} or {{Custom.Region}} in text and prices. Fill from client records or choose a connected HubSpot deal. A sent revision keeps its values.</p>`+(missing.length?'<p role="status">Unfilled variables: '+missing.map(escape).join(', ')+'</p>':'<p>All recorded variables are filled.</p>')+form('proposal.variables',proposalPath(p.id),hidden('id',p.id)+hidden('version',p.version)+'<label>Deal provider<select name="dealProvider"><option value="hubspot">HubSpot</option><option value="salesforce"'+(p.document?.merge?.deal?.provider==='salesforce'?' selected':'')+'>Salesforce</option></select></label>'+field('Connected deal ID (optional)','dealId',p.document?.merge?.deal?.id??'')+hint+names.map(name=>input(name)+'<label class="choice"><input type="checkbox" name="clear:'+escape(name)+'" value="yes">Deliberately clear '+escape(name)+'</label>').join('')+'<button>Fill proposal variables</button>'))
}
