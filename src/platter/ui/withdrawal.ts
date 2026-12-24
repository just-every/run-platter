import { inClientLocale, ui, type ClientLocale } from '../locales'
import { date, escape, field, form, hidden, panel, proposalPath } from './shared'
import { document } from './shell'

export function withdrawalPanel(state:any,p:any) {
 const outcomes=(p.outcomes??[]).map((o:any)=>`<li><article><p>Revision ${escape(o.revision)} · ${escape(o.kind)} · ${escape(o.actor_email)} · ${date(o.occurred_at)}</p><p class="preserve">${escape(o.reason)}</p></article></li>`).join('')
 const reason=(label:string)=>state.outcomeSettings?.reasons?.length?'<label>'+escape(label)+'<select name="reason" aria-label="'+escape(label)+'" required><option value="">Choose a reason</option>'+state.outcomeSettings.reasons.map((r:string)=>'<option value="'+escape(r)+'">'+escape(r)+'</option>').join('')+'</select></label>':field(label,'reason','','required maxlength="1000"')
 const lost=p.canSend&&['sent','expired'].includes(p.status)?form('proposal.lose',proposalPath(p.id),hidden('id',p.id)+hidden('version',p.version)+reason('Lost reason')+'<p>Marks this offer lost and withdraws its client links. No recipient notice is sent.</p><button class="secondary">Mark proposal lost</button>'):''
 const won=p.canSend&&['owner','admin'].includes(state.actor.role)&&['sent','expired'].includes(p.status)?form('proposal.win',proposalPath(p.id),hidden('id',p.id)+hidden('version',p.version)+reason('Won reason')+'<p>Records an explicit won override and closes client links without a recipient notice. It does not create a signed agreement, payment or invoice.</p><button class="secondary">Mark proposal won</button>'):''
 const binding=state.crmOutcomes?.bindings.find((b:any)=>b.proposal_id===p.id),attempts=state.crmOutcomes?.attempts.filter((r:any)=>r.proposal_id===p.id)??[]
 const crm=state.crmOutcomes?'<details><summary>CRM outcome sync</summary><p>Off until an admin explicitly authorizes this revision and a verified HubSpot deal. Only the outcome stage is sent. Uncertain attempts are held without retry; restored destinations require fresh consent.</p>'+form('outcome.crm',proposalPath(p.id),hidden('id',p.id)+hidden('version',p.version)+hidden('bindingVersion',binding?.version??0)+field('HubSpot deal id','dealId',binding?.deal_id??'','required')+field('HubSpot pipeline id','pipelineId',binding?.pipeline_id??'','required')+field('Closed won stage id','wonStage',binding?.won_stage??'','required')+field('Closed lost stage id','lostStage',binding?.lost_stage??'','required')+'<label><input type="checkbox" name="consent" value="yes" required>Authorize this revision and the deal and closed-stage mapping shown above. Only the outcome stage is written when recorded.</label><button>Authorize CRM outcome sync</button>')+(binding?form('outcome.crm',proposalPath(p.id),hidden('id',p.id)+hidden('version',p.version)+hidden('bindingVersion',binding.version)+hidden('enabled','no')+'<p>Execution '+(binding.authorized?'authorized':'off')+' for revision '+escape(binding.revision)+'.</p><button class="secondary">Turn off CRM outcome sync</button>'):'')+attempts.map((r:any)=>'<p>Revision '+escape(r.revision)+' · '+escape(r.kind)+' · CRM '+escape(r.status)+'</p>').join('')+'</details>':''
 const outcomePanel=outcomes||lost||won||crm?panel('Proposal outcome',(outcomes?`<ol class="records">${outcomes}</ol>`:'')+lost+won+crm):''
 const rows=(p.withdrawals??[]).map((w:any)=>`<li><article><p>Revision ${escape(w.revision)} · ${escape(w.actor_email)} · ${date(w.withdrawn_at)}</p><p class="preserve">${escape(w.reason)}</p><p>Recipient notice ${w.notice?'queued':'turned off'}.</p></article></li>`).join('')
 const action=p.canSend&&['sent','expired'].includes(p.status)?form('proposal.withdraw',proposalPath(p.id),hidden('id',p.id)+hidden('version',p.version)+field('Withdrawal reason','reason','','required maxlength="1000"')+'<label>Recipient notice<select name="notice"><option value="yes">Send withdrawal notice</option><option value="no">Do not send a notice</option></select></label><p>The notice gives the client this reason word for word. Someone who asked not to be emailed gets no notice.</p><button>Withdraw proposal</button>'):''
 return outcomePanel+(rows||action?panel('Withdrawal', (p.status==='withdrawn'?'<p>This offer is withdrawn and read-only. Prepare a new revision for approval to send again.</p>':'')+(rows?`<ol class="records">${rows}</ol>`:'')+action):'')
}
export function withdrawnPage(contact:string,locale:ClientLocale='en',firm?:string) {
 return inClientLocale(locale,()=>document(ui('Proposal withdrawn'),panel(ui('Contact the firm'),ui`<p>This proposal has been withdrawn. Contact <a href="mailto:${escape(contact)}">${escape(contact)}</a>.</p>`),{client:true,firm,status:410}))
}

/** The firm stopped signing while it prepares a new version. It took nothing back. */
export function newVersionPage(contact:string|null,locale:ClientLocale='en',firm?:string) {
 return inClientLocale(locale,()=>document(ui('A new version is coming'),panel(ui('Nothing to do now'),ui('<p>The firm is preparing a new version of this offer. This version can no longer be signed. The new version comes with its own link.</p>')+(contact?ui`<p>Questions? Contact <a href="mailto:${escape(contact)}">${escape(contact)}</a>.</p>`:'')),{client:true,firm,status:410}))
}

/** The answer to a client's own no, which the firm did not withdraw. */
export function declinedPage(contact:string,locale:ClientLocale='en',firm?:string) {
 return inClientLocale(locale,()=>document(ui('You declined this proposal'),panel(ui('Contact the firm'),ui`<p>The firm has been told. If you change your mind, contact <a href="mailto:${escape(contact)}">${escape(contact)}</a>.</p>`),{client:true,firm,status:410}))
}

export function replacedInvitationPage(locale:ClientLocale='en',status=410,firm?:string){
 return inClientLocale(locale,()=>document(ui('Signer invitation replaced'),panel(ui('Contact the firm'),ui('<p>This signer invitation was replaced. Contact the firm for a current invitation.</p>')),{client:true,firm,status}))
}
