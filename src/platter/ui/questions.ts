import { ui, clientEnum } from '../locales'
import { documentOf } from '../documents/blocks'
import { area, date, escape, form, hidden, panel, proposalPath, statusPill } from './shared'
import type { QuestionThread } from '../questions'
import { dismissSuggestion, waitingSuggestions } from './collaboration'
import { limitFields } from './offer-limits'
import { flatQuestionPackages, questionTextTarget } from '../question-drafts'

function thread(question:QuestionThread,controls='') {
 const status=question.status==='answered'?ui('Awaiting acknowledgement'):question.status==='acknowledged'?ui('Acknowledged'):clientEnum(question.status)
 return ui`<article id="question-${escape(question.id)}"><h3>${escape(question.block_title||clientEnum(question.section))} · Revision ${escape(question.revision)}</h3><p>${statusPill(status)} · Asked ${date(question.created_at)}</p><p class="preserve">${escape(question.text)}</p>${question.answers.map(answer=>ui`<article><h4>Team answer</h4><p>${date(answer.created_at)}</p><p class="preserve">${escape(answer.text)}</p></article>`).join('')}${controls}</article>`
}

function draftControls(question:QuestionThread,state:any,p:any){
 if(question.id===p.questionId)return '<p>Revised offer in review · External and commitment</p>'
 if(question.status!=='open')return ''
 const draft=question.draft
 const target=proposalPath(p.id),fields=hidden('id',p.id)+hidden('questionId',question.id)+hidden('version',p.version)
 const salesOwner=p.sales_owner_id===state.actor.id||(!p.sales_owner_id&&state.actor.role==='owner')
 const reply=draft?.kind==='reply'?'<h4>Draft cited reply · External</h4><p class="preserve">'+escape(draft.text)+'</p>'+
  (salesOwner?form('question.approve-answer',target,fields+hidden('text',draft.text)+'<button>Approve and send cited reply</button>'):'<p>Awaiting sales owner approval.</p>'):''
 if(p.negotiating||question.revision!==p.revision)return reply
 const revision=draft?.kind==='revision'?draft:undefined
 const packages=flatQuestionPackages(p)
 const pricing=packages.length?form('question.negotiate',target,fields+
  '<label>Package<select name="optionId" required><option value="">Choose a package</option>'+
  packages.map(option=>'<option value="'+escape(option.id)+'"'+(option.id===revision?.optionId?' selected':'')+'>'+escape(option.label)+'</option>').join('')+
  '</select></label><label>Revised package price<input name="price" inputmode="decimal" required value="'+escape(revision?.price??'')+'"></label><button>Prepare price revision</button>'):''
 const section=questionTextTarget(question,p)
 const scope=section?form('question.negotiate',target,fields+area(section.section==='scope'?'Revised scope':'Revised section text','scope',revision?.scope??section.text,'required maxlength="10000"')+'<button>Prepare text revision</button>'):''
 if(!pricing&&!scope)return reply
 return reply+'<details'+(revision?' open':'')+'><summary>Prepare revised offer · External and commitment</summary><p>The revised offer goes through proposal approval before it can be sent.</p>'+
  (revision?.change==='pricing'?pricing+scope:scope+pricing)+'</details>'
}

// The text stays editable, so approving, changing and dismissing are one place.
const suggestedReplies=(question:QuestionThread,p:any)=>question.status!=='open'?'':waitingSuggestions(p,'reply',question.id).map((note:any)=>
 '<h4>Suggested reply from an agent · Not sent</h4>'+form('offer-suggestion.reply',proposalPath(p.id),hidden('id',p.id)+hidden('suggestionId',note.id)+
  area('Reply to the client','text',note.text,'required maxlength="10000"')+limitFields(p,note.id)+'<button>Send this reply to client</button>')+dismissSuggestion(p,note)).join('')

export function ownerQuestions(state:any,p:any) {
 if(!['owner','admin','manager','sales','content_editor','viewer','billing'].includes(state.actor?.role))return ''
 const questions:QuestionThread[]=p.questions??[]
 if(!questions.length)return ''
 const rows=questions.map(q=>thread(q,p.status!=='accepted'&&p.canSend&&q.status!=='closed'?draftControls(q,state,p)+suggestedReplies(q,p)+form('question.answer',proposalPath(p.id),hidden('id',p.id)+hidden('questionId',q.id)+hidden('requestId',crypto.randomUUID())+area('Answer this question','text','','required maxlength="10000"')+limitFields(p)+'<button>Send answer to client</button>')+(state.actor.role==='owner'?form('question.email',proposalPath(p.id),hidden('id',p.id)+hidden('questionId',q.id)+'<button>Email me this question</button>'):''):'')).join('')
 return panel('Client questions',rows)
}

export function clientQuestions(view:any,publicForm:(name:string,body:string)=>string) {
 if(!view.verified)return ['sent','expired'].includes(view.status)?panel(ui('Questions for the owner'),ui('<p>Verify your ')+(view.verificationMethod==='SMS code'?'identity':ui('email'))+ui(' to ask about scope, pricing, or terms.</p>')):''
 const questions:QuestionThread[]=view.questions??[]
 const create=['sent','expired'].includes(view.status)?publicForm('question.create',hidden('revision',view.revision)+ui('<label>Question about<select name="section" aria-label="Question about" required><option value="scope">Scope</option><option value="pricing">Pricing</option><option value="terms">Terms</option>')+documentOf(view).blocks.filter(b=>b.type!=='page_break').map(b=>'<option value="block:'+escape(b.id)+'">'+escape(b.title||b.type)+'</option>').join('')+'</select></label>'+area(ui('Your question'),'text','','required maxlength="10000"')+ui('<button>Send question to owner</button>')):''
 const payment=view.canAskAboutPayment&&view.acceptance?publicForm('question.create',
  hidden('revision',view.revision)+hidden('acceptedAt',view.acceptance.acceptedAt)+hidden('section','pricing')+
  area(ui('Your payment question'),'text','','required maxlength="10000"')+
  ui('<p>Check this page for the answer. No email will be sent.</p><button>Ask about payment</button>')):''
 return questions.length||create||payment?panel(view.status==='accepted'?ui('Agreement question history'):ui('Questions for the owner'),questions.map(q=>{
  const latest=q.answers.at(-1)
  const acknowledgement=q.status==='answered'&&latest?publicForm('question.acknowledge',hidden('questionId',q.id)+hidden('answerId',latest.id)+ui('<button>Acknowledge answer</button>')):''
  return thread(q,acknowledgement)
 }).join('')+create+payment):''
}

export function openQuestionsPanel(state:any) {
 if(!state.openQuestions?.length)return ''
 const questions:QuestionThread[]=state.openQuestions??[]
 return panel('Open client questions',`<ul class="records">${questions.map(q=>`<li><article><h3><a href="${proposalPath(q.proposal_id)}#question-${escape(q.id)}">${escape(q.title)}</a></h3><p>${escape(q.clientName)} · ${escape(q.block_title||q.section)} · Revision ${escape(q.revision)} · ${date(q.created_at)}</p><p>${q.status==='answered'?'Awaiting acknowledgement':'Awaiting answer'}</p><p class="preserve">${escape(q.text)}</p></article></li>`).join('')}</ul>`)
}
