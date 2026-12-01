import assert from 'node:assert/strict'

const settings = '/app/settings/automations'

async function finishSetup(h) {
 const response = await h.mf.dispatchFetch(h.origin+'/setup',{
  method:'POST', redirect:'manual',
  headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},
  body:'confirm=yes',
 })
 assert.equal(response.status,303)
}

async function submit(h, name, fields, cookie = h.owner) {
 const response = await h.mf.dispatchFetch(h.origin+'/app/action?'+new URLSearchParams({name,returnTo:settings}),{
  method:'POST', redirect:'manual',
  headers:{origin:h.origin,cookie,'content-type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams(fields).toString(),
 })
 return {status:response.status,text:await response.text()}
}

function retryFields(html) {
 const retry = html.match(/<form[^>]*name=automation\.retry[^>]*><input type="hidden" name="id" value="([^"]+)"><input type="hidden" name="attempts" value="(\d+)"/)
 assert.ok(retry,'the failed run has a retry form')
 return {id:retry[1],attempts:retry[2]}
}

async function scheduled(h, id) {
 return (await h.state()).followupActions.filter(row=>row.proposal_id===id && row.kind==='scheduled')
}

async function task(h, id) {
 const queue = await h.send('/api/platter/followups',undefined,h.owner)
 assert.equal(queue.status,200)
 return queue.value.rows.find(row=>row.id===id)
}

export async function automationJourney(h, sent) {
 await finishSetup(h)
 const memberEmail = 'automation-admin@example.test'
 assert.equal((await h.send('/auth/invite',{email:memberEmail,displayName:'Automation admin',role:'member',returnTo:'/app'},h.owner)).status,202)
 const member = await h.signIn(memberEmail)
 const memberId = (await h.state(member)).actor.id
 const sendRule = {event:'proposal.sent',version:0,action:'Call to confirm delivery'}
 const viewRule = {event:'proposal.viewed',version:0,action:'Discuss the proposal with the client'}
 assert.equal((await h.send(settings)).status,303)
 assert.equal((await h.send(settings,undefined,member)).status,403)
 assert.equal((await submit(h,'automation.save',sendRule,'')).status,401)
 assert.equal((await submit(h,'automation.save',sendRule,member)).status,403)
 await h.cmd('member.set',{operatorId:memberId,version:0,role:'admin',teams:[]})
 assert.match((await h.send('/app/settings',undefined,member)).text,/href="\/app\/settings\/automations">Proposal automations/)
 assert.match((await h.send(settings,undefined,member)).text,/enable engagement tracking/)

 await h.cmd('tracking.settings',{enabled:'yes',alerts:'no',retentionDays:1,quietMinutes:30,consent:'yes'})
 const earlier = await sent(h)
 assert.equal((await h.send(earlier.path)).status,200)
 assert.equal((await submit(h,'automation.save',sendRule,member)).status,200)
 assert.equal((await submit(h,'automation.save',viewRule,member)).status,200)
 assert.equal((await submit(h,'automation.save',sendRule,member)).status,409,'stale forms cannot change a rule')
 assert.equal((await h.send(earlier.path)).status,200)
 assert.equal((await scheduled(h,earlier.p.id)).length,0,'rules do not backfill prior sends or measured views')
 const later = Date.now()+2*86400000
 await (await h.mf.getWorker()).scheduled({scheduledTime:new Date(later),cron:'*/15 * * * *'})
 assert.equal((await h.send(earlier.path)).status,200)
 assert.equal((await scheduled(h,earlier.p.id)).length,0,'purging the first view does not turn a later visit into a first view')
 assert.equal((await h.state()).tracking.views.filter(view=>view.proposal_id===earlier.p.id).length,1)

 await h.cmd('tracking.settings',{enabled:'no',alerts:'no',retentionDays:90,quietMinutes:30})
 const {p,path} = await sent(h,'second-proposal@example.test')
 assert.equal((await task(h,p.id)).action,sendRule.action)
 assert.equal((await h.send(path)).status,200)
 assert.equal((await scheduled(h,p.id)).length,1,'a visit with tracking off creates no task')
 assert.doesNotMatch((await h.send(settings,undefined,member)).text,/Retry run/)

 // Replaying the send and resending the same revision leave one scheduled action.
 await h.cmd('proposal.send',{id:p.id,version:2},h.owner,409)
 const resend = await h.cmd('proposal.send',{id:p.id,version:3})
 const livePath = new URL(resend.shareUrl).pathname
 assert.equal((await scheduled(h,p.id)).length,1)

 await h.cmd('tracking.settings',{enabled:'yes',alerts:'no',retentionDays:90,quietMinutes:30,consent:'yes'})
 for(const result of await Promise.all([h.send(livePath),h.send(livePath)])) assert.equal(result.status,200)
 let history = await h.send(settings,undefined,member)
 assert.equal(history.status,200)
 assert.match(history.text,/Complete or dismiss the existing follow-up before retrying/)
 assert.equal((history.text.match(/>Retry run</g)??[]).length,1,'two opens produce one failed run')
 assert.equal((await task(h,p.id)).action,sendRule.action,'a failed automation preserves the open task')
 let retry = retryFields(history.text)
 const failed = await submit(h,'automation.retry',retry,member)
 assert.equal(failed.status,200)
 assert.match(failed.text,/Retry recorded/)
 assert.equal((await scheduled(h,p.id)).length,1,'retrying before resolving the conflict creates no task')
 retry = retryFields(failed.text)

 await h.cmd('followup.complete',{id:p.id,action:'Delivery confirmed'})
 const retries = await Promise.all([submit(h,'automation.retry',retry,member),submit(h,'automation.retry',retry,member)])
 assert.ok(retries.some(result=>result.status===200))
 assert.ok(retries.every(result=>[200,409].includes(result.status)))
 assert.equal((await task(h,p.id)).action,viewRule.action)
 assert.deepEqual((await scheduled(h,p.id)).map(row=>row.action).sort(),[sendRule.action,viewRule.action].sort())
 history = await h.send(settings,undefined,member)
 assert.equal((history.text.match(/>Follow-up created</g)??[]).length,2)
 assert.match(history.text,/3 attempts/)
 assert.doesNotMatch(history.text,/>Retry run</)
 assert.equal((await submit(h,'automation.retry',retry,member)).status,409)

 await h.cmd('followup.complete',{id:p.id,action:'Discussed the proposal'})
 assert.equal((await h.send(livePath)).status,200)
 await (await h.mf.getWorker()).scheduled({scheduledTime:new Date(later),cron:'*/15 * * * *'})
 assert.equal(await task(h,p.id),undefined,'event replay does not reopen a completed task')
 assert.equal((await scheduled(h,p.id)).length,2)

 assert.equal((await submit(h,'automation.disable',{event:'proposal.sent',version:1},member)).status,200)
 const disabled = await sent(h,'disabled-rule@example.test',p=>h.cmd('tracking.erase',{id:p.id,confirm:'erase'}))
 assert.equal((await scheduled(h,disabled.p.id)).length,0)
 for(const result of await Promise.all([h.send(disabled.path),h.send(disabled.path)])) assert.equal(result.status,200)
 assert.equal((await task(h,disabled.p.id)).action,viewRule.action,'erasing tracking from a draft does not suppress its later first view')
 assert.equal((await scheduled(h,disabled.p.id)).length,1,'replayed first-view events create exactly one task')

 await h.cmd('tracking.erase',{id:disabled.p.id,confirm:'erase'})
 history = await h.send(settings,undefined,member)
 assert.doesNotMatch(history.text,new RegExp('href="/app/proposal\\?id='+disabled.p.id+'"'))
 assert.equal((await task(h,disabled.p.id)).action,viewRule.action,'erasure keeps the native task without its view history')
 await h.cmd('followup.complete',{id:disabled.p.id,action:'Discussed the proposal'})
 assert.equal((await h.send(disabled.path)).status,200)
 assert.equal((await scheduled(h,disabled.p.id)).length,1,'a visit after erasure does not create another task for that revision')
 assert.doesNotMatch((await h.send(settings,undefined,member)).text,new RegExp('href="/app/proposal\\?id='+disabled.p.id+'"'))
 const audit = await h.send('/api/platter/audit?action=automation.retry&actor='+memberId,undefined,member)
 assert.equal(audit.status,200)
 assert.ok(audit.value.rows.some(row=>row.subject===retry.id&&row.actor_role==='admin'))
}

export async function automationRollback(h, sent) {
 await finishSetup(h)
 await h.cmd('automation.save',{event:'proposal.sent',version:0,action:'Confirm receipt'})
 // Fault injection at the second task write proves the queue row and history never split.
 await h.db.prepare(`CREATE TRIGGER test_followup_write_failure BEFORE INSERT ON p_followup_actions
  BEGIN SELECT RAISE(ABORT,'simulated follow-up write failure'); END`).run()
 const {p} = await sent(h)
 assert.equal((await task(h,p.id)).scheduled,false)
 assert.equal((await scheduled(h,p.id)).length,0)
 const history = await h.send(settings,undefined,h.owner)
 assert.match(history.text,/The follow-up could not be saved/)
 const retry = retryFields(history.text)
 await h.db.prepare('DROP TRIGGER test_followup_write_failure').run()
 const result = await h.cmd('automation.retry',retry)
 assert.equal(result.status,'succeeded')
 await h.cmd('automation.retry',retry,h.owner,409)
 assert.equal((await task(h,p.id)).action,'Confirm receipt')
 assert.equal((await scheduled(h,p.id)).length,1)
}
