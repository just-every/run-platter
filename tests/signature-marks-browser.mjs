import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { PDFDocument } from 'pdf-lib'
import { installedApp } from './site-harness.mjs'

async function pdfContents(bytes) {
 const pdf = await getDocument({data:new Uint8Array(bytes),isEvalSupported:false,isOffscreenCanvasSupported:false}).promise
 try {
  const images = []
  const text = []
  for (let number = 1; number <= pdf.numPages; number++) {
   const page = await pdf.getPage(number)
   text.push(...(await page.getTextContent()).items.map(item=>item.str))
   const {fnArray,argsArray} = await page.getOperatorList()
   for (const [index,operator] of fnArray.entries()) {
    if (operator === OPS.paintImageXObject) images.push(await new Promise(resolve => page.objs.get(argsArray[index][0],resolve)))
    if (operator === OPS.paintInlineImageXObject) images.push(argsArray[index][0])
   }
  }
  return {images,text}
 } finally {
  await pdf.destroy()
 }
}

export async function signatureMarksBrowser() {
 const app = await installedApp({scheduled:true})
 let browser
 try {
  browser = await chromium.launch({headless:true,executablePath:process.env.PLATTER_CHROMIUM_PATH,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
  const owner = await browser.newContext()
  const headers = {origin:app.origin}
  const cmd = async (name,input) => {
   const response = await owner.request.post(app.origin+'/api/platter/command',{headers,data:{name,input}})
   assert.equal(response.status(),200,await response.text())
   return response.json()
  }
  assert.equal((await owner.request.post(app.origin+'/auth/bootstrap',{headers,data:{token:app.token,displayName:'Synthetic owner'},maxRedirects:0})).status(),303)
  const setup = await owner.newPage()
  await setup.goto(app.origin+'/setup')
  await setup.getByRole('checkbox').check()
  await setup.getByRole('button',{name:'Finish setup'}).click()

  const recipients = [
   {id:'draw',name:'Dara Reyes',email:'synthetic-platter-3401@example.test',role:'signer',group:1},
   {id:'upload',name:'Uma Patel',email:'synthetic-platter-3402@example.test',role:'signer',group:1}
  ]
  const blocks = recipients.flatMap((recipient,index) => {
   const assigned = {text:'',recipientRole:'slot',recipientId:recipient.id}
   return [
    {...assigned,id:recipient.id+'-signature',type:'signature',title:recipient.name+' signature'},
    ...Array.from({length:index===0?3:1},(_,i)=>({...assigned,id:recipient.id+'-initials-'+i,type:'field',title:recipient.name+' initials '+(i+1),fieldKind:'initials',required:true}))
   ]
  })
  const client = await cmd('client.save',{name:'Synthetic client',email:recipients[0].email})
  const prepared = await cmd('proposal.prepare',{clientId:client.id,title:'Two-signer studio agreement',scope:'The parties agree to the original studio scope.',optionOne:'Studio',priceOne:'2500',optionTwo:'Campaign',priceTwo:'4200',depositPercent:'25',document:{version:1,blocks}})
  const original = await PDFDocument.create()
  original.addPage().drawText('Original signing page',{x:48,y:720})
  const imported = await owner.request.post(app.origin+'/app/document-import',{headers:{...headers,accept:'application/json'},multipart:{
   id:prepared.id,version:'1',consent:'yes',file:{name:'signing-page.pdf',mimeType:'application/pdf',buffer:Buffer.from(await original.save())},
  }})
  assert.equal(imported.status(),200,await imported.text())
  const state = await (await owner.request.get(app.origin+'/api/platter/state')).json()
  const draft = state.proposals.find(proposal=>proposal.id===prepared.id)
  const fixedFile = draft.document.fixedPdf.fileId
  const placed = await cmd('proposal.document',{id:prepared.id,version:draft.version,document:{...draft.document,blocks:blocks.map(block=>
   block.id==='draw-initials-2'||block.id==='upload-initials-0'?{...block,page:1,x:48,y:block.id==='draw-initials-2'?220:160}:block,
  )}})
  const configured = await cmd('recipient.save',{id:prepared.id,version:placed.version,recipients})
  await cmd('proposal.approve',{id:prepared.id,version:configured.version,revision:configured.revision})
  const sent = await cmd('proposal.send',{id:prepared.id,version:configured.version+1})

  async function openSigner(index,options) {
   const recipient = recipients[index]
   const url = sent.recipients.find(r=>r.id===recipient.id).shareUrl
   const context = await browser.newContext(options)
   const page = await context.newPage()
   assert.equal((await page.goto(url)).status(),200)
   assert.equal(await page.getByLabel('Signature method').count(),0)
   assert.equal((await context.request.post(url+'/action?name=accept',{headers,data:{name:recipient.name,optionId:'one',consent:true,signatureMethod:'drawn'}})).status(),401)
   await page.getByRole('button',{name:'Send verification code',exact:true}).click()
   const mail = await app.db.prepare("SELECT body FROM p_mail WHERE proposal_id=? AND recipient=? AND subject='Your Platter verification code' ORDER BY rowid DESC LIMIT 1").bind(prepared.id,recipient.email).first()
   await page.getByLabel('Email verification code').fill(mail.body.match(/\b\d{6}\b/)[0])
   await page.getByRole('button',{name:'Verify email',exact:true}).click()
   await page.getByLabel('Signature method').waitFor()
   assert.equal(await page.getByRole('heading',{name:'Electronic records and signatures',exact:true}).count(),1)
   assert.equal(await page.locator('[data-document-block^="'+recipients[1-index].id+'-"]').count(),0)
   for (const route of ['/download.pdf?optionId=one','/media/'+fixedFile]) {
    const pdf = await context.request.get(url+route)
    assert.equal(pdf.status(),200)
    const {text} = await pdfContents(await pdf.body())
    assert.ok(text.some(line=>line.startsWith(recipient.name+' initials')),route)
    assert.ok(text.every(line=>!line.startsWith(recipients[1-index].name+' initials')),route)
   }
   await page.getByLabel('Your full name',{exact:true}).fill(recipient.name)
   await page.locator('#platter-acceptance input[name=optionId][value=one]').check()
   await page.locator('#platter-acceptance input[name=consent]').check()
   return {context,page,url,post: data => context.request.post(url+'/action?name=accept',{headers,data:{name:recipient.name,optionId:'one',consent:true,...data}})}
  }

  const first = await openSigner(0,{viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  await first.page.getByLabel('Signature method').selectOption('drawn')
  const pad = first.page.getByRole('img',{name:'Signature drawing area'})
  const adoption = 'I adopt this image as my signature for this agreement.'
  await pad.scrollIntoViewIfNeeded()
  assert.equal(await first.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  const {x,y,width,height} = await pad.boundingBox()
  const touch = await first.context.newCDPSession(first.page)
  const points = [[.1,.8],[.2,.2],[.3,.7],[.48,.4],[.8,.55]]
  for (const [index,[across,down]] of points.entries()) await touch.send('Input.dispatchTouchEvent',{type:index?'touchMove':'touchStart',touchPoints:[{x:x+across*width,y:y+down*height}]})
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  const drawn = await first.page.locator('[name=signatureImage]').inputValue()
  assert.match(drawn,/^data:image\/png;base64,/)
  const firstInitials = {'field:draw-initials-0':'D.R.','field:draw-initials-1':'DR','field:draw-initials-2':'D R'}
  for (const [index,value] of Object.values(firstInitials).entries()) await first.page.getByLabel('Dara Reyes initials '+(index+1)).fill(value)
  const drawSubmission = {...firstInitials,signatureMethod:'drawn',signatureImage:drawn}
  for (const [data,error] of [
   [drawSubmission,/Confirm that you adopt this signature/],
   [{...drawSubmission,signatureAdoption:'yes','field:upload-initials-0':'DR'},/A field does not belong/],
   [{...drawSubmission,signatureAdoption:'yes','signature:upload-signature':'Dara Reyes'},/A field does not belong/],
   [{...drawSubmission,signatureAdoption:'yes','field:draw-initials-2':'123'},/Enter initials/],
  ]) {
   const refused = await first.post(data)
   assert.equal(refused.status(),400)
   assert.match(await refused.text(),error)
  }
  await first.page.getByLabel(adoption).check()
  await first.page.getByRole('button',{name:'Accept proposal',exact:true}).click()
  assert.equal(await first.page.getByRole('alert').count(),0)
  assert.equal(await first.page.getByRole('img',{name:'Adopted drawn signature'}).getAttribute('src'),drawn)
  assert.equal((await first.context.request.get(first.url+'/agreement.pdf')).status(),401)

  const second = await openSigner(1,{viewport:{width:1000,height:850}})
  assert.equal(await second.page.getByRole('img',{name:'Adopted drawn signature'}).count(),0)
  await second.page.getByRole('button',{name:'Withdraw electronic consent',exact:true}).click()
  assert.equal(await second.page.getByLabel('Signature method').count(),0)
  const paused = await second.post({signatureMethod:'typed'})
  assert.equal(paused.status(),409)
  const ownerPage = await owner.request.get(app.origin+'/app')
  assert.equal(ownerPage.status(),200)
  assert.match(await ownerPage.text(),/Electronic records requests[\s\S]*synthetic-platter-3402@example\.test · Electronic consent withdrawn/)
  await first.page.reload()
  assert.equal(await first.page.getByRole('img',{name:'Adopted drawn signature'}).getAttribute('src'),drawn)
  await second.page.getByRole('button',{name:'Consent electronically again',exact:true}).click()
  await second.page.getByLabel('Your full name',{exact:true}).fill(recipients[1].name)
  await second.page.locator('#platter-acceptance input[name=optionId][value=one]').check()
  await second.page.locator('#platter-acceptance input[name=consent]').check()
  await second.page.getByLabel('Signature method').selectOption('uploaded')
  const uploaded = await second.page.evaluate(()=>{
   const canvas = document.createElement('canvas')
   canvas.width=112;canvas.height=50
   const pen=canvas.getContext('2d')
   pen.fillStyle='#325aa0';pen.fillRect(10,12,5,28);pen.fillRect(10,35,52,5);pen.fillRect(57,12,5,28)
   return canvas.toDataURL('image/png')
  })
  const uploadSubmission = {signatureMethod:'uploaded',signatureImage:uploaded,signatureAdoption:'yes','field:upload-initials-0':'UP'}
  for (const [data,error] of [
   [{...uploadSubmission,'field:draw-initials-0':'UP'},/A field does not belong/],
   [{...uploadSubmission,signatureImage:'data:image/png;base64,PHN2Zz4='},/Provide a readable PNG/],
  ]) {
   const refused = await second.post(data)
   assert.equal(refused.status(),400)
   assert.match(await refused.text(),error)
  }
  await second.page.getByLabel('Signature PNG').setInputFiles({name:'signature.png',mimeType:'image/png',buffer:Buffer.from(uploaded.split(',')[1],'base64')})
  await second.page.getByRole('img',{name:'Signature preview'}).waitFor()
  await second.page.getByLabel('Uma Patel initials 1').fill('UP')
  await second.page.getByLabel(adoption).check()
  await second.page.getByRole('button',{name:'Accept proposal',exact:true}).click()
  assert.equal(await second.page.getByRole('alert').count(),0)
  assert.equal(await second.page.getByRole('img',{name:'Adopted uploaded signature'}).getAttribute('src'),uploaded)
  await first.page.reload()
  assert.equal(await first.page.getByRole('img',{name:'Adopted drawn signature'}).getAttribute('src'),drawn)
  assert.equal(await first.page.getByRole('img',{name:'Adopted uploaded signature'}).getAttribute('src'),uploaded)
  assert.deepEqual((await (await first.context.request.get(first.url+'/data.json')).json()).acceptance.fieldValues,
   {'draw-signature':'Dara Reyes','draw-initials-0':'D.R.','draw-initials-1':'DR','draw-initials-2':'D R','upload-signature':'Uma Patel','upload-initials-0':'UP'})

  const downloaded = await first.context.request.get(first.url+'/agreement.pdf')
  assert.equal(downloaded.status(),200)
  const bytes = await downloaded.body()
  const later = await second.context.request.get(second.url+'/agreement.pdf')
  assert.equal(later.status(),200)
  assert.deepEqual(await later.body(),bytes)
  const {images,text} = await pdfContents(bytes)
  for (const line of ['Original signing page','The parties agree to the original studio scope.','D.R.','DR','Dara Reyes initials 3: D R','Uma Patel initials 1: UP','Adopted drawn signature','Adopted uploaded signature']) assert.ok(text.includes(line),line)
  assert.equal(images.length,2)
  for (const [index,source] of [drawn,uploaded].entries()) {
   const expected = await first.page.evaluate(async src=>{
    const mark=new Image()
    mark.src=src
    await mark.decode()
    const canvas=document.createElement('canvas')
    canvas.width=mark.naturalWidth;canvas.height=mark.naturalHeight
    const pen=canvas.getContext('2d')
    pen.drawImage(mark,0,0)
    const pixels=pen.getImageData(0,0,canvas.width,canvas.height).data
    // Opaque pixels preserve exact RGB regardless of alpha premultiplication.
    return {width:canvas.width,height:canvas.height,ink:Array.from({length:pixels.length/4},(_,i)=>i).filter(i=>pixels[i*4+3]===255).map(i=>[i,...pixels.slice(i*4,i*4+3)])}
   },source)
   const image = images[index]
   assert.deepEqual([image.width,image.height],[expected.width,expected.height])
   assert.ok(expected.ink.length>100)
   assert.equal(image.data.length,expected.width*expected.height*4)
   for (const [pixel,r,g,b] of expected.ink) {
    assert.deepEqual(Array.from(image.data.subarray(pixel*4,pixel*4+4)),[r,g,b,255])
   }
  }
 } finally {
  await browser?.close()
  await app.close()
 }
}
