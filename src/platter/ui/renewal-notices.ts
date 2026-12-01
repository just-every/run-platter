import { noticeChannels } from './expiry-notices'
import { date, escape, field, form, hidden, panel, proposalPath } from './shared'

export function renewalNoticePanel(state:any,p:any){
 const links=state.renewalLinks??[],source=links.find((r:any)=>r.draft_id===p.id),link=links.find((r:any)=>r.source_id===p.id)
 const lineage=source?panel('Source agreement','<p><a href="'+proposalPath(source.source_id)+'">Open original agreement</a> · Revision '+escape(source.source_revision)+'</p><p>Next term starts '+escape(source.renews_on)+'</p>'):''
 const draft=link&&state.proposals.find((row:any)=>row.id===link.draft_id)
 const reviewLink=draft?'<p><a href="'+proposalPath(draft.id)+'">'+(draft.status==='draft'?'Open renewal draft':'Open renewal proposal')+'</a> · Prepared for '+escape(link.notice_date)+'</p>':''
 if(!p.canSend||!state.renewalNotices)return lineage+(draft?panel('Renewal',reviewLink):'')
 const rows=state.renewalNotices,s=rows.settings.find((r:any)=>r.proposal_id===p.id),defaults=state.expiryNoticeDefaults
 const d=s??{enabled:defaults.renewal_enabled,lead_days:defaults.renewal_days},path=proposalPath(p.id),base=hidden('id',p.id)+hidden('version',p.version)+hidden('settingsVersion',s?.version??0)
 const events=rows.events.filter((r:any)=>r.proposal_id===p.id),terms=rows.terms.filter((r:any)=>r.proposal_id===p.id),followups=rows.followups.filter((r:any)=>r.proposal_id===p.id)
 const owner=state.expiryNotices.recipients.find((r:any)=>r.proposal_id===p.id)
 const manualCopy=form('proposal.duplicate','/app',base+hidden('clientId',p.client_id)+field('Renewal copy title','title',p.title.slice(0,180)+' (renewal)','required maxlength="200"')+'<button>Prepare independent renewal copy</button>')
 const review=terms.length?'<div id="renewal-review"><h3>Review renewal</h3>'+(reviewLink||
  (rows.issues[p.id]?'<p>Renewal draft could not be prepared. '+escape(rows.issues[p.id])+'</p>':rows.draftActive.includes(p.id)?'<p>Review the draft when its notice date arrives, then use proposal approval and sending.</p>':'<p>Authorize draft preparation to have a linked draft ready for review on the notice date.</p>')+manualCopy)+'</div>':''
 const increase=draft?'<p>Use the renewal proposal to edit its price.</p>':state.actor.role==='owner'?'<p>Choose a percentage of the recurring fees or a fixed increase across the full recurring term.</p>'+
  field('Renewal increase (%)','increasePercent',s?.increase_bps?s.increase_bps/100:'','type="number" min="0" max="100" step="0.01"')+
  field('Fixed renewal increase ('+p.currency+')','increaseAmount',s?.increase_cents?(s.increase_cents/100).toFixed(2):'','type="number" min="0" max="10000000" step="0.01"'):''
 return lineage+panel('Sender renewal notice','<p>Recipient: '+escape(owner?.name??'Recorded sales owner')+(owner?.email?' · '+escape(owner.email):'')+'. Notices use the selected accepted recurring terms. An unrelated manual sales follow-up stays unchanged.</p>'+
 '<p data-renewal-consent>'+ (rows.draftActive.includes(p.id)?'Authorized for this revision · notices and draft preparation':rows.active.includes(p.id)?'Authorized for this revision · notices only':'Inactive · explicit authorization required')+'</p>'+
 (terms.length?'<ul>'+terms.map((r:any)=>'<li>Term ends '+escape(r.termEnd)+' · next term starts '+escape(r.renewsOn)+'</li>').join('')+'</ul>':'<p>A fixed recurring term must be accepted before a renewal notice can be due. Historical terms are never inferred.</p>')+
 '<details><summary>Renewal notice Settings</summary><p>Save changes, then authorize this revision. Editing cancels previous authorization.</p>'+
 form('notification.renewal',path,base+hidden('action','save')+'<label>Sender renewal notices<select name="enabled"><option value="yes"'+(d.enabled?' selected':'')+'>On</option><option value="no"'+(!d.enabled?' selected':'')+'>Off</option></select></label>'+
 field('Proposal renewal lead days','leadDays',d.lead_days,'type="number" min="1" max="365" required')+noticeChannels(state,p,s,'Renewal')+increase+'<button>Save renewal settings</button>')+'</details>'+
 (d.enabled?form('notification.renewal',path,base+hidden('action','authorize')+hidden('prepareDraft','yes')+'<label><input type="checkbox" name="consent" value="yes" required>I authorize renewal draft preparation for this revision and notices to the recorded active sales owner on the selected channels.</label><button>Authorize renewal notices</button>'):'')+
 form('notification.renewal',path,base+hidden('action','revoke')+'<button class="secondary">Revoke renewal notices</button>')+
 followups.map((r:any)=>'<article><h3>Renewal follow-up · '+escape(r.term_end)+'</h3><p>'+escape(r.action)+' · due '+escape(r.due_date)+'</p>'+(r.closed_at?'<p>Reviewed: '+escape(r.resolution)+' · '+date(r.closed_at)+'</p>':form('notification.renewal.complete',path,hidden('id',p.id)+hidden('termEnd',r.term_end)+field('Renewal review outcome','resolution','','required maxlength="1000"')+'<button>Complete renewal review</button>'))+'</article>').join('')+review+
 (events.length?'<details><summary>Renewal notice history</summary><ul class="records">'+events.map((r:any)=>'<li>'+escape(r.action)+' · Revision '+escape(r.revision)+' · '+escape(r.lead_days)+' days · '+date(r.occurred_at)+'</li>').join('')+'</ul></details>':''))
}
