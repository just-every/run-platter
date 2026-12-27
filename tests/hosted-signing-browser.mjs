import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import { installedApp } from './site-harness.mjs'
import { pdfPages } from './pdf-document.mjs'

const device='/hosted-signing'
const host={email:'host@northstar.example',name:'Morgan Host'}
const owner='owner@northstar.example'
const signers=[
 {id:'ceo',role:'signer',name:'Avery Chen',email:'avery@northstar.example',group:1},
 {id:'cfo',role:'signer',name:'Jules Park',email:'jules@northstar.example',group:2},
]
const fields=[
 {id:'ceo-ref',type:'field',title:'Avery reference',recipientRole:'slot',recipientId:'ceo',fieldKind:'text',required:true},
 {id:'cfo-ref',type:'field',title:'Jules reference',recipientRole:'slot',recipientId:'cfo',fieldKind:'text',required:true},
 {id:'cfo-sign',type:'signature',title:'Jules signature',recipientRole:'slot',recipientId:'cfo'},
]
const title='Northstar hosted agreement'

export async function hostedSigningBrowser(){
 const sentMail=[]
 const app=await installedApp({
  scheduled:true,https:true,
  auth:{AUTH_LOCAL:'false',MAIL_PROVIDER:'resend',MAIL_API_KEY:'synthetic-platter-1010'},
  outboundService:async request=>{
   assert.equal(new URL(request.url).hostname,'api.resend.com')
   sentMail.push(await request.json())
   return Response.json({id:'synthetic-platter-'+sentMail.length})
  },
 })
 let browser
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLATTER_CHROMIUM_PATH,args:['--no-sandbox','--use-mock-keychain','--password-store=basic','--ignore-certificate-errors']})
  const newContext=()=>browser.newContext({viewport:{width:390,height:844},ignoreHTTPSErrors:true})
  const office=await newContext(),phone=await newContext(),remote=await newContext()
  for(const c of [office,phone,remote])c.setDefaultTimeout(15000)
  const post=(c,path,data)=>c.request.post(app.origin+path,{headers:{origin:app.origin},data,maxRedirects:0})
  const cmd=async(c,name,input)=>{
   const r=await post(c,'/api/platter/command',{name,input})
   assert.equal(r.status(),200,await r.text())
   return r.json()
  }
  const mailTo=(email,match)=>sentMail.findLast(m=>(Array.isArray(m.to)?m.to:[m.to]).includes(email)&&match(m))
  const openAuthMail=async(page,email,subject)=>{
   const message=mailTo(email,m=>m.subject.includes(subject))
   assert.ok(message,'native auth mail delivered to fake')
   await page.goto(message.text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
   await page.getByRole('button',{name:/Confirm|Accept invitation/}).click()
  }
  assert.equal((await post(office,'/auth/bootstrap',{token:app.token,displayName:'Northstar Owner'})).status(),303)
  const adminPage=await office.newPage()
  await adminPage.goto(app.origin+'/setup')
  await adminPage.getByRole('checkbox').check()
  await adminPage.getByRole('button',{name:'Finish setup'}).click()
  assert.equal((await cmd(office,'member.invite',{email:host.email,displayName:host.name,role:'sales'})).status,'invited')
  const page=await phone.newPage()
  await openAuthMail(page,host.email,'invited')
  const staff=await phone.cookies()
  const oldCookie=staff.find(c=>c.name.includes('operator_session'))
  assert.ok(oldCookie)
  const member=(await (await phone.request.get(app.origin+'/api/platter/state')).json()).actor
  assert.equal(member.role,'sales')

  const client=await cmd(office,'client.save',{name:'Northstar clients',email:signers[0].email})
  const proposal=await cmd(office,'proposal.prepare',{clientId:client.id,title,scope:'Review the same frozen terms on the staff device.',optionOne:'Studio',priceOne:'2400',optionTwo:'Campaign',priceTwo:'4200',depositPercent:'25'})
  const plan=await cmd(office,'recipient.save',{id:proposal.id,version:1,recipients:signers})
  const draft=await cmd(office,'proposal.document',{id:proposal.id,version:plan.version,revision:plan.revision,document:{version:1,blocks:fields}})
  await cmd(office,'proposal.approve',{id:proposal.id,version:draft.version,revision:draft.revision})
  const sent=await cmd(office,'proposal.send',{id:proposal.id,version:draft.version+1})
  const links=Object.fromEntries(sent.recipients.map(r=>[r.id,new URL(r.shareUrl).pathname]))
  const url=app.origin+'/app/proposal?id='+proposal.id
  const version=(await (await office.request.get(app.origin+'/api/platter/state')).json()).proposals.find(p=>p.id===proposal.id).version
  const start={id:proposal.id,version}
  assert.equal((await post(remote,device+'/start',start)).status(),401)
  assert.equal((await post(phone,device+'/start',start)).status(),403,'sales cannot host outside send scope')

  await cmd(office,'proposal.share',{id:proposal.id,collaboratorEmail:host.email})
  await page.goto(url)
  const sideTab=await phone.newPage()
  await sideTab.goto(app.origin+'/app')
  await page.getByLabel(/Require a code for each signer/).check()
  await page.getByRole('button',{name:'Start in-person signing'}).click()
  const handBack=()=>expect(page.getByRole('heading',{name:'Hand the device back'})).toBeVisible()
  await handBack()
  await expect(sideTab.getByRole('heading',{name:'Hand the device back'})).toBeVisible()
  const noOverflow=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  await noOverflow()
  await expect(page.getByText(/When Avery Chen has the device/)).toBeVisible()

  const locked=async()=>{
   const state=await phone.request.get(app.origin+'/api/platter/state')
   assert.equal(state.status(),423)
   assert.doesNotMatch(await state.text(),new RegExp(title))
   assert.equal((await phone.request.get(app.origin+'/auth/session')).status(),423)
   const stale=await remote.request.get(app.origin+'/api/platter/state',{headers:{cookie:oldCookie.name+'='+oldCookie.value}})
   assert.equal(stale.status(),401,'the original staff session was revoked')
   const queue=await phone.request.get(app.origin+'/app',{headers:{accept:'text/html'},maxRedirects:0})
   assert.equal(queue.status(),303)
   assert.equal(queue.headers().location,device)
  }
  await locked()
  assert.equal((await post(phone,device+'/finish',{})).status(),403)
  const verifySigner=async signer=>{
   await expect(page.getByRole('heading',{name:'Verify your email'})).toBeVisible()
   await expect(page.getByRole('heading',{name:title})).toHaveCount(0)
   await page.getByRole('button',{name:'Send verification code'}).click()
   const mail=mailTo(signer.email,m=>m.subject==='Your verification code')
   assert.ok(mail)
   await page.getByLabel('Email verification code').fill(mail.text.match(/\b\d{6}\b/)[0])
   await page.getByRole('button',{name:'Verify code'}).click()
  }
  await page.getByRole('button',{name:'Continue to signer'}).click()
  await verifySigner(signers[0])
  await expect(page.getByRole('heading',{name:title})).toBeVisible()
  await noOverflow()
  const acceptance=page.locator('#platter-acceptance')
  const consent=acceptance.getByRole('checkbox',{
   name:'I accept the scope of work, chosen option, total price, and deposit shown above.',exact:true,
  })
  const disclosure=page.getByRole('heading',{name:'Electronic records and signatures'})
  await expect(disclosure).toBeVisible()
  await expect(consent).not.toBeChecked()
  await expect(page.getByLabel('Jules reference')).toHaveCount(0)
  const firstStep=await acceptance.locator('input[name=step]').inputValue()
  const submission={step:firstStep,optionId:'two',name:'Avery Chen',consent:'yes','field:ceo-ref':'A-123'}
  for(const [data,error] of [
   [{...submission,name:'Jules Park'},/full name shown/],
   [{...submission,consent:'no'},/Confirm your decision/],
   [{...submission,'field:ceo-ref':''},/Complete required field/],
   [{...submission,'field:cfo-ref':'out of order'},/does not belong/],
  ]){
   const denied=await post(phone,device+'/action?name=accept',data)
   assert.equal(denied.status(),400)
   assert.match(await denied.text(),error)
  }
  await page.getByLabel('Avery reference').fill('A-123')
  await page.getByLabel('Your full name',{exact:true}).fill(signers[0].name)
  await acceptance.getByRole('radio').last().check()
  await consent.check()
  await acceptance.getByRole('button',{name:'Accept proposal'}).click()
  await handBack()
  await expect(page.getByText(/When Jules Park has the device/)).toBeVisible()
  assert.equal(sentMail.filter(m=>m.subject.startsWith('Agreement complete:')).length,0)
  await locked()
  await page.getByRole('button',{name:'Continue to signer'}).click()
  await verifySigner(signers[1])
  await expect(disclosure).toBeVisible()
  await expect(consent).not.toBeChecked()
  await noOverflow()
  await expect(page.getByLabel('Avery reference')).toHaveCount(0)
  await expect(acceptance.getByRole('radio')).toHaveCount(1)
  await expect(acceptance.getByRole('radio')).toBeChecked()
  assert.equal((await post(phone,device+'/action?name=accept',submission)).status(),409)
  await page.getByLabel('Jules reference').fill('J-456')
  await page.getByLabel('Type your full name for Jules signature').fill(signers[1].name)
  await page.getByLabel('Your full name',{exact:true}).fill(signers[1].name)
  await consent.check()
  await acceptance.getByRole('button',{name:'Accept proposal'}).click()
  await handBack()
  await expect(page.getByText('All required signatures are retained.')).toBeVisible()
  await locked()

  // A different staff account cannot reopen the host's workspace on this device.
  const signIn=async email=>{
   await page.getByRole('link',{name:'Sign in to return to the workspace'}).click()
   await page.getByLabel('Email',{exact:true}).fill(email)
   await page.getByRole('button',{name:'Email a sign-in link'}).click()
   await openAuthMail(page,email,'Your sign-in link')
  }
  await signIn(owner)
  await handBack()
  await expect(page.getByRole('button',{name:'Return to proposal'})).toHaveCount(0)
  assert.equal((await post(phone,device+'/finish',{})).status(),403)
  await signIn(host.email)
  await handBack()
  assert.equal((await phone.request.get(app.origin+'/api/platter/state')).status(),423)
  await page.getByRole('button',{name:'Return to proposal'}).click()
  await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible()
  const certificateUrl=app.origin+'/api/platter/certificate'
  const json=await phone.request.get(certificateUrl+'.json?id='+proposal.id)
  assert.equal(json.status(),200,await json.text())
  const facts=await json.json()
  assert.deepEqual(facts.signers.map(s=>[s.name,s.method,s.hostedBy.name,s.hostedBy.email]),signers.map(s=>[s.name,'in person',host.name,host.email]))
  assert.ok(facts.signers.every(s=>s.signedAt>0&&s.userAgent.includes('Chrome')&&s.verifiedAt>0&&s.verificationMethod==='mailbox code'))
  assert.ok(facts.signers[0].signedAt<=facts.signers[1].signedAt)
  const pdf=await phone.request.get(certificateUrl+'.pdf?id='+proposal.id)
  assert.equal(pdf.status(),200)
  const certificate=await pdf.body()
  const text=(await pdfPages(certificate)).join(' ')
  assert.match(text,/In person, hosted by Morgan Host/)
  assert.match(text,/Avery Chen/)
  assert.match(text,/Jules Park/)
  for(const signer of signers){
   const completed=mailTo(signer.email,m=>m.subject==='Agreement complete: '+title)
   assert.ok(completed,'completion copy goes to '+signer.name)
   const attachments=Object.fromEntries(completed.attachments.map(f=>[f.filename,Buffer.from(f.content,'base64')]))
   assert.deepEqual(Object.keys(attachments).sort(),['agreement.pdf','certificate.pdf'])
   assert.deepEqual(attachments['certificate.pdf'],certificate)
   assert.equal(createHash('sha256').update(attachments['agreement.pdf']).digest('hex'),facts.documentSha256)
   const agreement=(await pdfPages(attachments['agreement.pdf'])).join(' ')
   assert.match(agreement,/A-123/)
   assert.match(agreement,/J-456/)
   assert.match(agreement,/Client signature: Jules Park/)
  }

  await app.fireCron(Date.now()+60_000)
  const clientPage=await remote.newPage()
  await clientPage.goto(app.origin+links.ceo)
  await clientPage.getByRole('button',{name:'Send verification code'}).click()
  const verification=mailTo(signers[0].email,m=>m.subject==='Your verification code')
  await clientPage.getByLabel('Email verification code').fill(verification.text.match(/\b\d{6}\b/)[0])
  await clientPage.getByRole('button',{name:'Verify email'}).click()
  await expect(clientPage.getByRole('heading',{name:'Proposal accepted'})).toBeVisible()
  await expect(clientPage.getByRole('button',{name:'Accept proposal'})).toHaveCount(0)
 }finally{
  try{await browser?.close()}finally{await app.close()}
 }
}
