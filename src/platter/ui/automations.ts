import { automationEvents, type automationHistory } from '../followup/automation'
import { date, escape, field, form, hidden, panel, proposalPath, statusPill } from './shared'

export const automationPath = '/app/settings/automations'

export function automationPage(data: Awaited<ReturnType<typeof automationHistory>>) {
 const back = data.page===1 ? automationPath : automationPath+'?page='+data.page
 const rules = Object.entries(automationEvents).map(([event,label])=>{
  const rule = data.rules.find(row=>row.event===event)
  const fields = hidden('event',event)+hidden('version',rule?.version??0)
  const status = rule?.active?'Enabled':rule?.enabled?'Needs re-enabling':'Disabled'
  return '<li><article><h3>'+escape(label)+'</h3><p>'+statusPill(status)+'</p>'
   + form('automation.save',back,fields+field('Follow-up action','action',rule?.action??'','required maxlength="1000"')
    + '<button>'+ (rule?.active?'Save rule':'Enable rule')+'</button>')
   + (rule?.enabled?form('automation.disable',back,fields+'<button class="secondary">Disable rule</button>'):'')
   + '</article></li>'
 }).join('')
 const runs = data.runs.map(run=>{
  const status = run.status==='succeeded'?'Follow-up created':!run.active?'Inactive':run.status==='failed'?'Failed':'Pending'
  return '<li><article><h3><a href="'+proposalPath(run.proposal_id)+'">'+escape(run.title)+'</a></h3>'
   + '<p>'+escape(automationEvents[run.event])+' · Revision '+escape(run.revision)+' · '+date(run.queued_at)+'</p>'
   + '<p>'+statusPill(status)+' · '+run.attempts+(run.attempts===1?' attempt':' attempts')
   + (run.attempted_at?' · Last attempt '+date(run.attempted_at):'')+'</p><p>'+escape(run.action)+'</p>'
   + (run.error?'<p>'+escape(run.error)+'</p>':'')
   + (run.active&&run.status==='failed'?form('automation.retry',back,hidden('id',run.id)+hidden('attempts',run.attempts)
    + '<button class="secondary">Retry run</button>'):'')
   + '</article></li>'
 }).join('')
 const pagination = (data.page>1?'<a href="'+automationPath+'?page='+(data.page-1)+'">Previous page</a> ':'')
  + (data.hasNext?'<a href="'+automationPath+'?page='+(data.page+1)+'">Next page</a>':'')
 return panel('Rules','<p>Enabled rules schedule a task for the proposal’s sales owner, due today in their time zone. Each rule runs once per proposal revision. Complete or dismiss an open task before retrying a blocked run. Disabling a rule stops its pending runs and retries.</p>'
  + (data.trackingEnabled
   ? '<p>The first-view rule uses the first measured client visit.</p>'
   : '<p>The owner must enable engagement tracking in <a href="/app/settings">Settings</a> for the first-view rule to run.</p>')
  + '<ul class="records" aria-label="Proposal automation rules">'+rules+'</ul>')
  + panel('Run history',(runs?'<ul class="records" aria-label="Proposal automation runs">'+runs+'</ul>':'<p>No automation runs.</p>')
   + (pagination?'<nav aria-label="Run history pages">'+pagination+'</nav>':''))
}
