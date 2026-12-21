import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { harness } from './harness.mjs'
import { browserEdge } from './browser-edge.mjs'
import { followupReportingJourney } from './followup-reporting-journey.mjs'

export async function followupReportingBrowser(){
 const edge=await browserEdge(),mail=[]
 let h,browser
 const sessions=new Map(),screenshots=process.env.PLATTER_SCREENSHOTS
 const money=(cents,currency)=>'$'+(cents/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+currency
 try{
  h=await harness({entry:'dist/server/index.js',assetsDirectory:'./dist/client',origin:edge.origin,auth:{AUTH_LOCAL:'false',MAIL_PROVIDER:'resend',MAIL_API_KEY:'synthetic-platter-9991'},outboundService:async request=>{assert.equal(new URL(request.url).hostname,'api.resend.com');mail.push(await request.json());return Response.json({id:'synthetic-platter-'+mail.length})}})
  edge.attach(h)
  h.signIn=async email=>{
   const sent=await h.send('/auth/magic-link',{email});assert.equal(sent.status,202,sent.text)
   const message=mail.findLast(m=>m.to.includes(email));assert.ok(message,'native sign-in reached the mailbox edge')
   const url=message.text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]
   const confirmed=await h.send('/auth/confirm',{token:new URL(url).searchParams.get('token')});assert.equal(confirmed.status,303,confirmed.text);return confirmed.cookie
  }
  browser=await chromium.launch({headless:true,executablePath:process.env.PLATTER_CHROMIUM_PATH,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
  if(screenshots)await mkdir(screenshots,{recursive:true})
  const session=async cookie=>{
   if(!sessions.has(cookie)){
    const context=await browser.newContext({viewport:{width:1440,height:1000},ignoreHTTPSErrors:true})
    const split=cookie.indexOf('=')
    await context.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:h.origin}])
    const page=await context.newPage();page.setDefaultTimeout(10000)
    sessions.set(cookie,{context,page})
   }
   return sessions.get(cookie)
  }
  const {page:setup}=await session(h.owner)
  await setup.goto(h.origin+'/setup');await setup.getByRole('checkbox').check();await setup.getByRole('button',{name:'Finish setup'}).click()
  await followupReportingJourney(h,{inspect:async({label,person,query,rows,queueRows,totals,ownerIds})=>{
   const {page}=await session(person.cookie)
   await page.setViewportSize({width:1440,height:1000})
   assert.equal((await page.goto(h.origin+'/app?'+query)).status(),200,label)
   // Read the rendered rows together at each width so crossing the browser
   // boundary doesn't cost a round trip per proposal, field and queue item.
   for(const width of [1440,390]){
    await page.setViewportSize({width,height:1000})
    await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})
    const screen=label+' '+(query.get('dueFollowup')??'all')+' at '+width
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),screen+' overflow')
    assert.deepEqual((await page.getByLabel('Owner',{exact:true}).locator('option').evaluateAll(nodes=>nodes.map(n=>n.value).filter(Boolean))).sort(),ownerIds,screen+' exact owner filter choices')
    assert.equal(await page.locator('[data-pipeline-count]').getAttribute('data-pipeline-count'),String(rows.length))
    const shownTotals=await page.locator('[data-pipeline-total]').evaluateAll(nodes=>nodes.map(n=>
     [n.dataset.pipelineTotal,n.innerText,n.previousElementSibling.textContent]))
    assert.deepEqual(shownTotals,totals.map(t=>[t.currency,money(t.valueCents,t.currency),t.currency+' total · '+t.count+' proposals']),screen+' totals')
    const pipeline=await page.locator('[data-proposal-id]').evaluateAll(nodes=>nodes.map(n=>{
     const facts=n.querySelectorAll('.line-facts dd')
     return [n.dataset.proposalId,facts[0].textContent,facts[3].textContent,facts[4].textContent]
    }))
    const actions={followup:'Sales follow-up',approve:'Approve revision',send:'Send approved offer','await-client':'Await client decision','export-deposit':'Export deposit invoice',withdrawn:'Prepare a new revision',reopen:'Review expiry or reopening'}
    assert.deepEqual(pipeline,rows.map(r=>[r.id,r.ownerName,r.dueDate??'None',actions[r.nextAction]]),screen+' ordered pipeline facts')
    const queue=await page.locator('[data-followup-id]').evaluateAll(nodes=>nodes.map(n=>({id:n.dataset.followupId,text:n.innerText})))
    assert.deepEqual(queue.map(r=>r.id),queueRows.map(r=>r.id),screen+' browser queue ids')
    for(const [index,row] of queueRows.entries()){
     const {text}=queue[index]
     assert.ok(text.includes(row.action+' · '+row.dueDate+' · '+row.period),screen+' queue action')
     assert.ok(text.includes(money(row.valueCents,row.currency)),screen+' queue value')
    }
    if(screenshots&&query.get('dueFollowup')==='yes'&&(label.includes('manager')||label==='initial owner'||label.startsWith('handoff'))){
     await page.screenshot({path:join(screenshots,'FOLLOW-010-'+label.replaceAll(' ','-')+'-'+width+'.png'),fullPage:true})
    }
   }
  }})
 }finally{
  for(const {context} of sessions.values())await context.close()
  await browser?.close();await edge.close();await h?.close()
 }
}
