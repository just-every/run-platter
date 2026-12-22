import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { installedApp } from './site-harness.mjs'

async function acceptWithTypedSignature(page){
 const signing=page.locator('#platter-acceptance')
 const method=signing.locator('select[name="signatureMethod"]:enabled')
 await method.waitFor()
 assert.equal(await method.inputValue(),'typed')
 await signing.getByRole('radio').first().check()
 assert.equal(await signing.getByRole('checkbox').count(),1)
 const consent=signing.locator('input[type="checkbox"][name="consent"]')
 const adoption=signing.locator('input[type="checkbox"][name="signatureAdoption"]')
 assert.ok(await adoption.isHidden())
 assert.ok(await adoption.isDisabled())
 assert.equal(await consent.isChecked(),false)
 await consent.check()
 assert.ok(await consent.isChecked())
 assert.equal(await adoption.isChecked(),false)
 await signing.getByRole('button',{name:'Accept proposal',exact:true}).click()
}

export async function publicSigningBrowser() {
 const app=await installedApp({scheduled:true})
 let browser
 try {
  browser=await chromium.launch({headless:true,executablePath:process.env.PLATTER_CHROMIUM_PATH,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
  const owner=await browser.newContext({viewport:{width:1440,height:900}}),page=await owner.newPage()
  const at=path=>app.origin+path, headers={origin:app.origin}
  const cmd=async(name,input,status=200,context=owner)=>{
   const response=await context.request.post(at('/api/platter/command'),{headers,data:{name,input}})
   assert.equal(response.status(),status,await response.text())
   return response.json()
  }
  const state=async()=>await (await owner.request.get(at('/api/platter/state'))).json()
  assert.equal((await owner.request.post(at('/auth/bootstrap'),{headers,data:{token:app.token,displayName:'Public form owner'},maxRedirects:0})).status(),303)
  await page.goto(at('/setup'))
  await page.getByRole('checkbox').check()
  await page.getByRole('button',{name:'Finish setup'}).click()
  const ownerEmail=(await state()).actor.email
  await cmd('workspace.defaults',{version:0,expiryDays:7,warningDays:7})
  // A warning waits for quiet hours to end, so here they end with the hour this runs in.
  const hour=new Date().getUTCHours()
  await cmd('reminder.policy',{version:0,quietStart:(hour+23)%24,quietEnd:hour})
  const sample=await cmd('client.save',{name:'Sample review client',email:'sample@public-form.example'})
  const offer={
   clientId:sample.id,title:'Studio services agreement',scope:'Studio work at the published prices.',terms:'Delivery in two weeks.',
   depositPercent:'25',paymentTerms:{netDays:15,depositFixed:'500',milestones:[]},packages:[{id:'studio',label:'Studio',optionalItems:[{id:'print',label:'Print',unitPrice:'100',min:1,max:2,quantity:1,editable:true}]}],
   pricingTables:[{optionId:'studio',name:'Studio fees',lines:[{name:'Production',quantity:'1',unit:'project',unitPrice:'2000'}]}],
   document:{version:1,blocks:[{id:'reference',type:'field',title:'Project reference',recipientRole:'client',fieldKind:'text',required:true}]},
  }
  const source=await cmd('proposal.prepare',offer)
  const configured=await cmd('recipient.save',{id:source.id,version:1,recipients:[
   {id:'public',name:'Client',role:'signer',group:1},
   {id:'owner',name:'Firm',role:'countersigner',group:2,email:ownerEmail},
  ]})
  const template=await cmd('template.save',{id:source.id,version:configured.version,name:'Studio signing template',retainRecipients:true})
  await page.goto(at('/app'))
  const card=page.locator('article').filter({has:page.getByRole('heading',{name:'Studio signing template',exact:true})})
  await card.getByRole('button',{name:'Start from Studio signing template'}).click()
  const reviewId=new URL(page.url()).searchParams.get('id')
  const expiryDate=new Date(Date.now()+3*86400000).toISOString().slice(0,10)
  const settings={id:template.id,version:1,reviewId,signerSlot:'public',cap:3,expiresOn:expiryDate,consent:true}
  await cmd('template.public.publish',settings,409)
  await page.getByRole('button',{name:'Approve this revision',exact:true}).click()
  await page.goto(at('/app'))
  await card.getByText('Public signing for Studio signing template',{exact:true}).click()
  const publish=card.locator('form[action*="name=template.public.publish"]')
  await publish.getByLabel('Submission cap').fill('3')
  await publish.getByLabel('Link expiry date').fill(expiryDate)
  await publish.getByRole('checkbox').check()
  await publish.getByRole('button',{name:'Publish public signing link'}).click()
  await card.getByText('Public signing for Studio signing template',{exact:true}).click()
  const path=await card.getByRole('link',{name:'Open public signing form'}).getAttribute('href')

  const post=(context,target,data,origin=app.origin)=>context.request.post(at(target),{headers:{origin},data,maxRedirects:0})
  const outbox=async(to,subject,proposalId=null)=>await app.db.prepare(
   "SELECT proposal_id,body FROM p_mail WHERE recipient=? AND subject=? AND status='local' AND (? IS NULL OR proposal_id=?) ORDER BY rowid DESC LIMIT 1",
  ).bind(to,subject,proposalId,proposalId).first()
  const invite=async(to,id)=>{
   const message=await outbox(to,'Your proposal: '+offer.title,id)
   assert.ok(message,'the private invitation reached local mail')
   return {id:message.proposal_id,path:new URL(message.body.match(/https?:\/\/[^\s]+/)[0]).pathname}
  }
  const verify=async(context,to,invitation)=>{
   const signerPage=await context.newPage()
   await signerPage.goto(at(invitation.path))
   assert.equal(await signerPage.getByRole('heading',{name:offer.title,exact:true}).count(),0)
   assert.equal((await context.request.get(at(invitation.path+'/download.pdf'))).status(),401)
   await signerPage.getByRole('button',{name:'Send verification code'}).click()
   const message=await outbox(to,'Your verification code',invitation.id)
   await signerPage.getByLabel('Email verification code').fill(message.body.match(/\b\d{6}\b/)[0])
   await signerPage.getByRole('button',{name:'Verify email',exact:true}).click()
   await signerPage.getByRole('heading',{name:offer.title,exact:true}).waitFor()
   return signerPage
  }
  const contact={name:'First Visitor',email:'one@public-form.example',company:'First Company'}
  const visitor=await browser.newContext({viewport:{width:390,height:900}})
  await cmd('template.public.publish',settings,401,visitor)
  assert.equal((await post(visitor,path,{...contact,linePrice:1})).status(),400)
  assert.equal((await post(visitor,path,contact,'https://different.example')).status(),403)
  assert.equal(await outbox(contact.email,'Your proposal: '+offer.title),null)
  const agreements=[],manualViewer='manual-viewer@public-form.example'
  for(const [i,details] of [contact,{name:'Second Visitor',email:'two@public-form.example',company:'Second Company'}].entries()){
   const context=i?await browser.newContext():visitor,form=await context.newPage()
   assert.equal((await form.goto(at(path))).status(),200)
   assert.equal(await form.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
   for(const [label,value] of [['Full name',details.name],['Email',details.email],['Company',details.company]])await form.getByLabel(label,{exact:true}).fill(value)
   await form.getByRole('button',{name:'Send my signing invitation'}).click()
   await form.getByRole('heading',{name:'Check your email'}).waitFor()
   assert.doesNotMatch(await form.locator('main').innerHTML(),/\/p\/[a-f0-9]{64}/)
   const invitation=await invite(details.email)
   assert.equal(await outbox(ownerEmail,'Your proposal: '+offer.title,invitation.id),null,
    'An unverified public submission cannot send the assigned invitation')
   assert.equal((await post(context,invitation.path+'/action?name=accept',{name:details.name,optionId:'studio',consent:true})).status(),401)
   if(i===0){
    await app.fireCron(new Date().toISOString())
    assert.ok(await outbox(details.email,'Expiry warning: '+offer.title,invitation.id))
    assert.equal(Boolean(await outbox(ownerEmail,'Expiry warning: '+offer.title,invitation.id)),false,
     'Expiry warnings cannot release a countersigner invitation ahead of the public signature')
    const {version}=(await state()).proposals.find(p=>p.id===invitation.id)
    await cmd('recipient.share',{id:invitation.id,version,recipientName:'Shared Viewer',recipientEmail:manualViewer,shareConsent:true})
   }
   const active=await verify(context,details.email,invitation)
   assert.equal(await outbox(ownerEmail,'Your proposal: '+offer.title,invitation.id),null,
    'The verified visitor still needs to sign before the firm is invited')
   assert.equal(await active.getByLabel('Your full name',{exact:true}).inputValue(),details.name)
   const data=await (await context.request.get(at(invitation.path+'/data.json'))).json()
   assert.equal(data.options[0].tables[0].lines[0].lineTotalCents,200000)
   assert.equal(data.terms,offer.terms)
   const signInput={name:details.name,optionId:'studio',consent:true,'field:reference':'Reference '+i}
   assert.equal((await post(context,invitation.path+'/action?name=accept',{...signInput,items:[{id:'print',quantity:1,unitPrice:1}]})).status(),400)
   assert.equal((await post(context,invitation.path+'/action?name=accept',{...signInput,pricingTables:[{lines:[{unitPrice:1}]}]})).status(),400)
   if(i===1){
    await active.locator('input[name="add.print"]').check()
    await active.getByRole('button',{name:'Review package',exact:true}).click()
   }
   await active.getByLabel('Project reference',{exact:true}).fill('Reference '+i)
   await acceptWithTypedSignature(active)
   assert.match(await active.locator('main').innerText(),/Waiting for the remaining recipients/)
   const assigned=await invite(ownerEmail,invitation.id)
   assert.equal(await outbox(manualViewer,'Your proposal: '+offer.title,invitation.id),null,
    'Only template-assigned recipient slots are notified automatically')
   assert.equal((await post(context,invitation.path+'/action?name=accept',signInput)).status(),200)
   assert.equal((await invite(ownerEmail,invitation.id)).path,assigned.path)
   const assignedMail=await app.db.prepare('SELECT COUNT(*) AS count FROM p_invitation_messages WHERE proposal_id=? AND recipient=?')
    .bind(invitation.id,ownerEmail).first()
   assert.equal(assignedMail.count,1,'A repeated signature does not queue another countersigner invitation')
   assert.equal((await context.request.get(at(invitation.path+'/certificate.json'))).status(),401)
   const recorded=(await state()).proposals.find(p=>p.id===invitation.id)
   assert.equal(recorded.status,'sent')
   assert.equal(recorded.publicSigningCompany,details.company)
   assert.equal(recorded.approval.complete,true)
   agreements.push({details,context,invitation,i})
  }
  assert.notEqual(agreements[0].invitation.id,agreements[1].invitation.id)
  assert.notEqual(agreements[0].invitation.path,agreements[1].invitation.path)
  assert.equal((await agreements[1].context.request.get(at(agreements[0].invitation.path+'/data.json'))).status(),401)

  // An edited template fences the same URL, and only new approval can reopen it.
  const revised=await cmd('proposal.revise',{...offer,id:source.id,version:configured.version,terms:'Delivery in four weeks.'})
  const replacement=await cmd('template.save',{id:source.id,version:revised.version,templateId:template.id,templateVersion:1,name:'Studio signing template',retainRecipients:true})
  assert.equal((await visitor.request.get(at(path))).status(),410)
  await cmd('template.public.publish',{...settings,version:replacement.version},409)
  const next=await cmd('template.start',{id:template.id,version:replacement.version,clientId:sample.id})
  await cmd('proposal.approve',{id:next.id,version:next.version,revision:1})
  assert.equal((await cmd('template.public.publish',{...settings,version:replacement.version,reviewId:next.id})).path,path)
  await page.goto(at('/app'))
  await card.getByText('Public signing for Studio signing template',{exact:true}).click()
  await card.getByRole('button',{name:'Disable public signing link'}).click()
  assert.equal((await visitor.request.get(at(path))).status(),410)
  assert.equal((await post(visitor,path,contact)).status(),410)

  // Disabling the reusable form leaves each issued invitation independent.
  const certificates=[]
  for(const {details,context,invitation,i} of agreements){
   const counter=await invite(ownerEmail,invitation.id),counterPage=await verify(owner,ownerEmail,counter)
   await counterPage.getByLabel('Your full name',{exact:true}).fill('Firm Owner')
   await acceptWithTypedSignature(counterPage)
   const r=await context.request.get(at(invitation.path+'/certificate.json'))
   assert.equal(r.status(),200)
   const certificate=await r.json()
   assert.equal(certificate.proposalId,invitation.id)
   assert.deepEqual(certificate.signers.map(s=>[s.email,s.method]),[[details.email,'mailbox code'],[ownerEmail,'mailbox code']])
   certificates.push(certificate)
   const view=await (await context.request.get(at(invitation.path+'/data.json'))).json()
   assert.equal(view.terms,offer.terms)
   assert.deepEqual([view.acceptance.email,view.acceptance.name,view.acceptance.totalCents,view.acceptance.depositCents,view.acceptance.fieldValues.reference],
    [details.email,details.name,i?210000:200000,50000,'Reference '+i])
   const invoice=await cmd('invoice.export',{id:invitation.id})
   const csv=await owner.request.get(at('/api/platter/invoices/'+invoice.id+'.csv'))
   assert.equal(csv.status(),200)
   assert.match(await csv.text(),/500[.]00/)
  }
  assert.notEqual(certificates[0].documentSha256,certificates[1].documentSha256)

  const reopened=(await cmd('template.public.publish',{...settings,cap:1,version:replacement.version,reviewId:next.id})).path
  assert.notEqual(reopened,path)
  const attempts=await Promise.all([1,2].map(i=>post(visitor,reopened,{...contact,email:'race'+i+'@public-form.example'})))
  assert.deepEqual(attempts.map(r=>r.status()).sort(),[303,410])
  assert.equal((await visitor.request.get(at(reopened))).status(),410)
  await cmd('template.public.publish',{...settings,cap:3,version:replacement.version,reviewId:next.id})
  assert.equal((await visitor.request.get(at(reopened))).status(),200)
  await app.fireCron(new Date(Date.now()+4*86400000).toISOString())
  assert.equal((await post(visitor,reopened,contact)).status(),410)
 } finally {
  await browser?.close()
  await app.close()
 }
}
