import { proposalReferenceLabel, proposalReferenceLimit } from '../customization'
import { lockChoices } from '../section-locks'
import { searchTemplates } from '../pipeline'
import { reminderMessageChoice } from './reminder-messages'
import { resourceEditors } from '../folders'
import { documentOf, fieldSlot } from '../documents/blocks'
import { recipientPlan } from '../recipients'
import { folderSelect } from './folders'
import { currencyCode, date, escape, field, form, hidden, panel, proposalPath } from './shared'

const referenceField = proposalReferenceLabel
 ? field(proposalReferenceLabel, 'proposalReference', '', `maxlength="${proposalReferenceLimit}"`) : ''

const signingRoleLabel={signer:'Signer',approver:'Client approver',viewer:'Viewer',cc:'CC',countersigner:'Owner countersigner'}

function templateSigningRoles(snapshot:any){
 const roles=recipientPlan(snapshot)
 if(!roles.length)return ''
 const blocks=documentOf(snapshot).blocks.filter(b=>b.type==='field'||b.type==='signature')
 const clientSlot=roles.find(r=>r.role==='signer')?.id
 const entries=roles.toSorted((a,b)=>a.group-b.group).map(role=>{
  const fields=blocks.filter(b=>fieldSlot(b,clientSlot)===role.id).map(b=>escape(b.title))
  const mailbox=role.role==='countersigner'&&role.email?' · Preassigned to '+escape(role.email):''
  return '<li><strong>'+escape(role.name)+'</strong> · '+signingRoleLabel[role.role]+' · Group '+escape(role.group)+mailbox+(fields.length?'<p>Assigned fields · '+fields.join(', ')+'</p>':'')+'</li>'
 }).join('')
 return '<details><summary>Signing roles</summary><p>Roles in the same group act in parallel. Fill any empty client mailboxes on the draft. A saved countersigner mailbox fills the slot while it belongs to an active owner.</p><ol class="records">'+entries+'</ol></details>'
}

function templateDelivery(state:any,t:any){
 if(!(t.shared?resourceEditors.includes(state.actor.role):t.owner_id===state.actor.id))return ''
 const d=t.deliveryDefaults??{},sources=t.deliverySources??{reminders:'override',expiry:'override',warning:'override'}
 const source=(key:string,label:string)=>'<label>'+label+'<select name="'+key+'Source"><option value="inherit"'+(sources[key]==='inherit'?' selected':'')+'>Follow workspace at creation</option><option value="override"'+(sources[key]==='override'?' selected':'')+'>Use this template’s override</option></select></label>'
 return '<details><summary>Reminder and expiry defaults for '+escape(t.name)+'</summary><p>Each new draft copies these choices. Later changes never alter existing proposals. Copies require fresh reminder authorization and a recipient time zone.</p>'+form('template.delivery','/app',hidden('id',t.id)+hidden('version',t.version)
 +source('reminders','Reminder source')+'<label>Template reminders<select name="remindersEnabled"><option value="yes"'+(d.remindersEnabled?' selected':'')+'>On, once authorized on each proposal</option><option value="no"'+(!d.remindersEnabled?' selected':'')+'>Off</option></select></label>'
 +field('Template days after sending','reminderDays',(d.reminderDays??[]).join(', '))+field('Template days before expiry','beforeExpiryDays',(d.beforeExpiryDays??[]).join(', '))+field('Template reminder cap','reminderCap',d.reminderCap??3,'type="number" required min="0" max="365"')
 +reminderMessageChoice(state,t.reminderTemplateId,'reminderTemplateId','Template reminder message')+source('expiry','Expiry source')+field('Template expiry days (empty for no expiry)','expiryDays',t.expiry.period_days??'','type="number" min="1" max="36500"')+(t.expiry.mode==='date'?'<p>The saved fixed expiry date '+escape(t.expiry.expires_on)+' will be replaced by the period above when saving these controls.</p>':'')
 +source('warning','Warning source')+field('Template warning days (empty for no warning)','warningDays',t.expiry.warning_days??'','type="number" min="1" max="36500"')
 +hidden('methodsProvided','yes')+'<fieldset><legend>Template payment methods</legend>'+[['card','Card'],['ach','ACH'],['apple_pay','Apple Pay'],['google_pay','Google Pay']].map(([id,label])=>'<label><input type="checkbox" name="method:'+id+'" value="yes"'+((d.paymentMethods??[]).includes(id)?' checked':'')+'>'+escape(label)+'</label>').join('')+'</fieldset><p>New drafts copy these payment choices with collection off. Configure collection separately on each proposal.</p>'+senderNoticeDefaults(t)+'<button>Save template delivery defaults</button>')+'</details>'
}

function publicSigning(state:any,t:any){
 if(state.actor.role!=='owner')return ''
 const link=t.publicSigning,plan=t.snapshot.recipient_plan??[],stale=link&&link.template_version!==t.version
 const reviews=t.publicationReviews??[]
 const status=link&&!link.disabled_at?'<p>'+link.submissions+' of '+link.submission_cap+' submissions used. Expires '+date(link.expires_at)+'.'+(stale?' Review and publish the current template version to reopen the link.':'')+'</p>'+
  '<p><a href="/forms/'+escape(link.token)+'">Open public signing form</a></p>'+
  form('template.public.disable','/app',hidden('id',t.id)+hidden('token',link.token)+'<button class="secondary">Disable public signing link</button>'):''
 const publish=reviews.length?form('template.public.publish','/app',hidden('id',t.id)+hidden('version',t.version)+
  '<label>Publication review<select name="reviewId" required>'+reviews.map((r:any)=>'<option value="'+escape(r.id)+'">'+escape(r.client)+'</option>').join('')+'</select></label>'+
  '<ul>'+reviews.map((r:any)=>'<li><a href="'+proposalPath(r.id)+'">Review draft for '+escape(r.client)+'</a></li>').join('')+'</ul>'+
  (plan.length?'<label>Public signer role<select name="signerSlot" required>'+plan.filter((r:any)=>r.role==='signer').map((r:any)=>'<option value="'+escape(r.id)+'">'+escape(r.name)+'</option>').join('')+'</select></label>':'')+
  field('Submission cap','cap',link?.submission_cap??'','type="number" required min="1" max="10000"')+
  field('Link expiry date','expiresOn','','type="date" required')+
  '<p>The link closes at the start of this date in the workspace time zone.</p>'+
  '<label><input type="checkbox" name="consent" value="yes" required> I authorize public use of this reviewed template version.</label>'+
  '<button>Publish public signing link</button>'):''
 return '<details><summary>Public signing for '+escape(t.name)+'</summary>'+
  '<p>Start a draft above with a sample client and leave its offer unchanged. Review and approve it under your proposal approval policy, then return here to publish.</p>'+status+publish+'</details>'
}

const fixedRecipients=(state:any,p:any)=>state.actor.role==='owner'&&(typeof p.recipient_plan==='string'?JSON.parse(p.recipient_plan):p.recipient_plan??[]).some((r:any)=>r.email)?
 '<label><input type="checkbox" name="retainRecipients" value="yes"> Keep the assigned recipient mailboxes in this template.</label>':''

export function personalTemplates(state: any,query='',params=new URLSearchParams()): string {
 if (!['owner','admin','manager','sales','content_editor'].includes(state.actor?.role) || !state.templates?.length) return ''
 const clients = (state.clients ?? []).map((c: any) => `<option value="${escape(c.id)}">${escape(c.name)}</option>`).join('')
 const matching=searchTemplates(state.templates,query,params)
 const group=(shared:boolean)=>{const rows=matching.filter((t:any)=>Boolean(t.shared)===shared);if(!rows.length)return '';return panel(shared?'Shared templates':'Personal templates','<p>Start an independent draft for a client. Later template changes do not change that draft.</p>'+rows.map((t:any)=>`<article><h3>${escape(t.name)}</h3><p>Version ${escape(t.version)} · ${shared?'shared template':'your personal template'}</p>`+(clients?form('template.start','/app',hidden('id',t.id)+hidden('version',t.version)+`<label>Client for ${escape(t.name)}<select name="clientId" required>${clients}</select></label>`+(t.snapshot.importedContent?field('New proposal scope','scope','','required maxlength="10000"')+field('New deposit percentage','depositPercent','','required type="number" min="0" max="100" step="0.01" title="Enter 0 when nothing is paid up front"'):'')+(!t.snapshot.options?.length?'<p>Source price not supplied. Enter a new price for this draft.</p>'+field('New proposal price ('+currencyCode()+')','price','','required inputmode="decimal"'):'')+field('New proposal title (optional)','title','','maxlength="200"')+referenceField+`<button>Start from ${escape(t.name)}</button>`):'<p>Add a client to use this template.</p>')+(resourceEditors.includes(state.actor.role)&&(t.shared||t.owner_id===state.actor.id)?form('template.locks','/app',hidden('id',t.id)+hidden('version',t.version)+'<fieldset><legend>Locked sections for '+escape(t.name)+'</legend>'+lockChoices(t.snapshot).map(({section,label})=>'<label><input type="checkbox" name="lock:'+section+'" value="yes"'+(t.lockedSections?.includes(section)?' checked':'')+'>'+escape(label)+'</label>').join('')+'</fieldset><button>Save template locks</button>'):'')+templateSigningRoles(t.snapshot)+templateDelivery(state,t)+publicSigning(state,t)+'</article>').join(''))}
 return (query?panel('Template search', '<p data-template-search-count="'+matching.length+'">'+matching.length+' template'+(matching.length===1?' matches':'s match')+' this phrase. Other pipeline filters apply to proposals.</p>'):'')+group(false)+group(true)
}

export function savePersonalTemplate(state: any, p: any): string {
 if (!['owner','admin','manager','sales','content_editor'].includes(state.actor?.role) || p.currency !== currencyCode()) return ''
 const source = hidden('id', p.id) + hidden('version', p.version)
 const replace = (state.templates ?? []).filter((t:any)=>!t.shared||resourceEditors.includes(state.actor.role)).map((t: any) => form('template.save', proposalPath(p.id), source
  + hidden('templateId', t.id) + hidden('templateVersion', t.version) + hidden('name', t.name) + fixedRecipients(state,p)
  + (t.shared?folderSelect(state,'template',t.folder_id)+'<label><input type="checkbox" name="shareConsent" value="yes">I authorize sharing with the selected folder audience if it widens access.</label>':'')
  + (!t.shared&&p.status==='draft'?`<p>Current template version ${escape(t.version)}. Only future drafts will use this replacement.</p>`:'')
  + `<button class="secondary">Replace ${escape(t.name)} with this revision</button>`)).join('')
 const signingHelp=recipientPlan(p).length?'<p>Saving this revision keeps its named signing roles, assigned document fields and signing groups. Fill any empty client mailboxes on the draft.'+(state.actor.role==='owner'?' To preassign the owner countersigner, enter your mailbox in that slot under Recipients and signing before saving.':'')+'</p>':''
 return panel('Save a personal template', '<p>Keep this displayed revision’s content, packages, attachments, PDF-download choice and expiry settings for future drafts. Variable patterns refill from the new client and sender. Filled variable values, approvals and signing links are not copied.</p>'+signingHelp
  + (p.status==='draft'?`<p data-template-source="${escape(p.id)}" role="status">Saved draft revision ${escape(p.revision)}.</p>`:'')
  + form('template.save', proposalPath(p.id), source + field('Template name', 'name', p.title, 'required maxlength="200"') + fixedRecipients(state,p) + '<button>Save personal template</button>')
  + (resourceEditors.includes(state.actor.role)?form('template.save',proposalPath(p.id),source+hidden('shared','yes')+field('Shared template name','name',p.title,'required maxlength="200"')+folderSelect(state,'template')+fixedRecipients(state,p)+'<label><input type="checkbox" name="shareConsent" value="yes" required>I authorize sharing this content with the selected audience.</label><button>Save shared template</button>'):'')
  + (replace ? `<details><summary>Replace an existing personal template</summary>${replace}</details>` : ''))
}

export function starterTemplatesPanel(state: any): string {
 if (!['owner','admin','manager','sales','content_editor'].includes(state.actor?.role)) return ''
 const clients = (state.clients ?? []).map((c: any) => `<option value="${escape(c.id)}">${escape(c.name)}</option>`).join('')
 const choices = (state.starterTemplates ?? []).map((t: any) => `<option value="${escape(t.id)}">${escape(t.name)}</option>`).join('')
 return panel('Starter templates', '<p>Five starting points with example pricing in '+currencyCode()+'. Client and sender details are filled when you start an independent draft. Review scope, prices and terms before approval.</p>'
  + (clients ? form('template.start', '/app', hidden('version', 1)
   + `<label for="starter-template">Starter template</label><select id="starter-template" name="id" required>${choices}</select>`
   + `<label for="starter-client">Client for starter proposal</label><select id="starter-client" name="starterClientId" required>${clients}</select>`
   + referenceField + '<button>Start starter proposal</button>') : '<p>Add a client to start from Agency, Consultancy, IT managed services, Creative studio or Professional services.</p>'))
}

function senderNoticeDefaults(t:any){
 const notices=t.noticeDefaults??{source:'inherit',settings:{expiry:{enabled:1,leadDays:3},renewal:{enabled:1,leadDays:30}}}
 return '<fieldset><legend>Sender notice Settings</legend><label>Sender notice source<select name="noticeSource" aria-label="Sender notice source"><option value="inherit"'+(notices.source==='inherit'?' selected':'')+'>Follow workspace at creation</option><option value="override"'+(notices.source==='override'?' selected':'')+'>Use this template’s override</option></select></label>'+(['expiry','renewal'] as const).map(kind=>{const label=kind==='expiry'?'Expiry':'Renewal',d=notices.settings[kind];return '<label>Template '+label.toLowerCase()+' notices<select name="'+kind+'NoticeEnabled"><option value="yes"'+(d.enabled?' selected':'')+'>On when explicitly authorized</option><option value="no"'+(!d.enabled?' selected':'')+'>Off</option></select></label>'+field('Template '+label.toLowerCase()+' lead days',kind+'NoticeDays',d.leadDays,'type="number" min="1" max="365" required')}).join('')+'<p>New drafts copy independent timing choices. Personal destinations and outbound authorization are never copied.</p></fieldset>'
}
