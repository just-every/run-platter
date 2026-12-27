import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { installedApp } from './site-harness.mjs'
import { pdfPages } from './pdf-document.mjs'
import { templateClients, variableTemplateFields, templateExpected } from './template-variables-fixture.mjs'

async function templateOwner(app, context) {
 const page = await context.newPage()
 const state = async () => (await (await context.request.get(app.origin + '/api/platter/state')).json())
 const cmd = async (name, input) => {
  const r = await context.request.post(app.origin + '/api/platter/command', { headers: { origin: app.origin }, data: { name, input } })
  assert.equal(r.status(), 200, await r.text())
  return r.json()
 }
 const claimed = await context.request.post(app.origin + '/auth/bootstrap', { headers: { origin: app.origin }, data: { token: app.token, displayName: 'Jordan Northstar' }, maxRedirects: 0 })
 assert.equal(claimed.status(), 303)
 await page.goto(app.origin + '/setup')
 await page.getByRole('checkbox').check()
 await page.getByRole('button', { name: 'Finish setup' }).click()
 return { page, state, cmd }
}

const launchBrowser = () => chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ['--use-mock-keychain', '--password-store=basic', '--no-sandbox'] })

export async function templatesJourney() {
 const screenshots = process.env.PLATTER_SCREENSHOTS
 if (screenshots) await mkdir(screenshots, { recursive: true })
 const browser = await launchBrowser()
 try {
  for (const width of [1440, 390]) {
   const app = await installedApp(), context = await browser.newContext({ viewport: { width, height: 900 } })
   let clientContext
   try {
    const { page, state, cmd } = await templateOwner(app, context)
    const capture = async name => {
     await page.waitForLoadState('load'); await page.evaluate(async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))) })
     assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
     if (screenshots) {
      await page.screenshot({ path: join(screenshots, `MOB-001-templates-${name}-${width}.png`), fullPage: true })
      const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: name === 'list' ? 'Personal templates' : 'Save a personal template', exact: true }) })
      if (await panel.count()) await panel.screenshot({ path: join(screenshots, `MOB-001-templates-${name}-panel-${width}.png`) })
     }
    }
    const firstClient = await cmd('client.save', { name: 'Northstar Coffee', email: 'avery@northstar.example' })
    const secondClient = await cmd('client.save', { name: 'Juniper Studio', email: 'morgan@juniper.example' })
    // EDIT-002: use each real starter form on a fresh installation at both widths.
    await page.goto(app.origin + '/app')
    const starters = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Starter templates', exact: true }) })
    await starters.getByLabel('Starter template', { exact: true }).waitFor({ state: 'visible' })
    const starterOptions = await starters.getByLabel('Starter template', { exact: true }).locator('option').allTextContents()
    assert.deepEqual(starterOptions, ['Agency', 'Consultancy', 'IT managed services', 'Creative studio', 'Professional services'])
    await starters.getByLabel('Client for starter proposal', { exact: true }).selectOption(secondClient.id)
    if (screenshots) await starters.screenshot({ path: join(screenshots, `EDIT-002-starters-list-${width}.png`) })
    for (const [i, name] of starterOptions.entries()) {
     await starters.getByLabel('Starter template', { exact: true }).selectOption({ label: name })
     await starters.getByLabel('Client for starter proposal', { exact: true }).selectOption(secondClient.id)
     await starters.getByRole('button', { name: 'Start starter proposal', exact: true }).click()
     const id = new URL(page.url()).searchParams.get('id'), p = (await state()).proposals.find(p => p.id === id)
     assert.equal(await page.getByLabel('Proposal title', { exact: true }).inputValue(), name + ' proposal')
     assert.match(await page.locator('textarea[name=scope]').inputValue(), /Juniper Studio/)
     assert.match(await page.locator('textarea[name=terms]').inputValue(), /owner@northstar\.example/)
     assert.ok(p.options.every(option => option.tables[0].lines.length === 2))
     assert.equal(p.status, 'draft'); assert.equal(p.approved_by, null)
     assert.equal(await page.getByRole('button', { name: 'Send approved proposal', exact: true }).count(), 0)
     await page.evaluate(async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))) })
     assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
     if (screenshots) await page.screenshot({ path: join(screenshots, `EDIT-002-starter-${i}-draft-${width}.png`), fullPage: true })
     await page.getByRole('link', { name: 'Preview client page', exact: true }).click()
     if (width === 390) { await page.getByLabel('Preview width').selectOption('390'); await page.getByRole('button', { name: 'Change preview width', exact: true }).click() }
     const preview = page.frameLocator('iframe')
     assert.match(await preview.locator('main').innerText(), /Juniper Studio/)
     assert.match(await preview.locator('main').innerText(), /USD/)
     assert.equal(await preview.getByRole('button', { name: 'Accept proposal', exact: true }).isDisabled(), true)
     const refused = await context.request.post(app.origin + '/app/preview/client/action?name=accept', { headers: { origin: app.origin }, data: { id, name: 'Preview visitor', optionId: 'one', consent: true } })
     assert.equal(refused.status(), 403)
     assert.equal((await state()).proposals.find(p => p.id === id).acceptance, undefined)
     if (screenshots) await page.screenshot({ path: join(screenshots, `EDIT-002-starter-${i}-preview-${width}.png`), fullPage: true })
     await page.goto(app.origin + '/app')
    }
    const source = await cmd('proposal.prepare', { clientId: firstClient.id, title: 'Campaign photography', scope: 'Studio photography and a usage licence.', terms: 'Delivery within two weeks.', optionOne: 'Essential campaign', priceOne: '2400', optionTwo: 'Complete campaign', priceTwo: '4200', depositPercent: 30 })
    await page.goto(app.origin + '/app/proposal?id=' + source.id)
    await page.getByRole('button', { name: 'Turn off client PDF downloads', exact: true }).click()
    await page.getByRole('combobox', { name: 'Expiry type', exact: true }).selectOption('days'); await page.getByLabel('Expiry period in calendar days', { exact: true }).fill('14'); await page.getByRole('button', { name: 'Save expiry', exact: true }).click()
    const templatePanel = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Save a personal template', exact: true }) })
    await templatePanel.getByLabel('Template name', { exact: true }).fill('Agency campaign')
    await templatePanel.getByRole('button', { name: 'Save personal template', exact: true }).click()
    assert.equal((await state()).templates[0].name, 'Agency campaign'); await capture('saved-source')
    await page.getByRole('link', { name: 'All proposals', exact: true }).click()
    let start = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Personal templates', exact: true }) })
    await start.locator('select[name=clientId]').selectOption(secondClient.id)
    await start.getByLabel('New proposal title (optional)', { exact: true }).fill('Juniper campaign')
    await capture('list')
    await start.getByRole('button', { name: 'Start from Agency campaign', exact: true }).click()
    const firstId = new URL(page.url()).searchParams.get('id')
    assert.notEqual(firstId, source.id); assert.equal(await page.locator('textarea[name=scope]').inputValue(), 'Studio photography and a usage licence.')
    assert.equal(await page.getByLabel('Proposal title', { exact: true }).inputValue(), 'Juniper campaign')
    assert.equal(await page.locator('form.composer select[name=clientId]').inputValue(), secondClient.id)
    assert.match(await page.locator('main').innerText(), /Unsigned PDF downloads are off/); assert.match(await page.locator('main').innerText(), /14 calendar days/)
    assert.equal(await page.getByRole('button', { name: 'Send approved proposal', exact: true }).count(), 0)
    await capture('draft')
    await page.getByRole('link', { name: 'Preview client page', exact: true }).click()
    if (width === 390) { await page.getByLabel('Preview width').selectOption('390'); await page.getByRole('button', { name: 'Change preview width', exact: true }).click() }
    const frame = page.frameLocator('iframe'); assert.match(await frame.locator('main').innerText(), /Studio photography and a usage licence/)
    await capture('preview')
    await page.goto(app.origin + '/app/proposal?id=' + source.id)
    await page.locator('textarea[name=scope]').fill('Expanded campaign with interviews.'); await page.getByRole('button', { name: 'Save revision', exact: true }).click()
    await page.getByText('Replace an existing personal template', { exact: true }).click()
    await page.getByRole('button', { name: 'Replace Agency campaign with this revision', exact: true }).click(); await capture('updated-source')
    await page.getByRole('link', { name: 'All proposals', exact: true }).click()
    start = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Personal templates', exact: true }) })
    await start.locator('select[name=clientId]').selectOption(secondClient.id)
    await start.getByRole('button', { name: 'Start from Agency campaign', exact: true }).click()
    const thirdId = new URL(page.url()).searchParams.get('id')
    assert.equal(await page.locator('textarea[name=scope]').inputValue(), 'Expanded campaign with interviews.')
    assert.equal((await state()).proposals.find(p => p.id === firstId).scope, 'Studio photography and a usage licence.')
    await capture('updated-draft')
    await page.getByRole('button', { name: 'Approve this revision', exact: true }).click(); await page.getByRole('button', { name: 'Send approved proposal', exact: true }).click()
    const path = await page.getByRole('link', { name: 'Open client proposal', exact: true }).getAttribute('href'); await capture('sent')
    clientContext = await browser.newContext({ viewport: { width, height: 900 } }); const clientPage = await clientContext.newPage()
    await clientPage.goto(app.origin + path); await clientPage.getByRole('button', { name: 'Send verification code', exact: true }).click()
    const code = (await state()).outbox.find(m => m.proposal_id === thirdId && m.subject.includes('verification code')).body.match(/\b\d{6}\b/)[0]
    await clientPage.getByLabel('Email verification code').fill(code); await clientPage.getByRole('button', { name: 'Verify email', exact: true }).click()
    assert.match(await clientPage.locator('main').innerText(), /Expanded campaign with interviews/)
    const pdf = await clientContext.request.get(app.origin + path + '/download.pdf?optionId=one'); assert.equal(pdf.status(), 403)
    await clientPage.getByRole('radio', { name: /Essential campaign/ }).check(); await clientPage.getByLabel('Your full name').fill('Morgan Lee'); await clientPage.getByRole('checkbox').check(); await clientPage.getByRole('button', { name: 'Accept proposal', exact: true }).click()
    assert.equal(await clientPage.getByRole('heading', { name: 'Proposal accepted', exact: true }).count(), 1)
    const accepted = (await state()).proposals.find(p => p.id === thirdId)
    assert.equal(accepted.acceptance.totalCents, 240000); assert.equal(accepted.acceptance.depositCents, 72000)
    await page.goto(app.origin + '/app/proposal?id=' + thirdId); await capture('accepted')
   } finally { await clientContext?.close(); await context.close(); await app.close() }
  }
 } finally { await browser.close() }
}

export async function variableTemplatesJourney() {
 const screenshots = process.env.PLATTER_SCREENSHOTS
 if (screenshots) await mkdir(screenshots, { recursive: true })
 const browser = await launchBrowser()
 try {
  for (const width of [1440, 390]) {
   const app = await installedApp()
   try {
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    try {
     const owner = await templateOwner(app, context)
     await variableTemplateJourney({ ...owner, app, browser, width, screenshots })
    } finally { await context.close() }
   } finally { await app.close() }
  }
 } finally { await browser.close() }
}

async function variableTemplateJourney({ page, app, browser, state, cmd, width, screenshots }) {
 const clients=[]
 for(const input of templateClients)clients.push(await cmd('client.save',input))
 const fields=variableTemplateFields(clients[0].id),source=await cmd('proposal.prepare',fields)
 const capture=async(target,name)=>{
  await target.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})
  assert.ok(await target.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Variable template fits at '+width)
  if(screenshots)await target.screenshot({path:join(screenshots,'EDIT-002-variables-'+name+'-'+width+'.png'),fullPage:true})
 }
 await page.goto(app.origin+'/app/proposal?id='+source.id)
 await page.getByLabel('Template name',{exact:true}).fill('Synthetic variable campaign')
 await page.getByRole('button',{name:'Save personal template',exact:true}).click()
 const template=(await state()).templates.find(t=>t.name==='Synthetic variable campaign')
 for(const value of ['Synthetic source agency','Sage Source','SourceOnly','97.00','Jordan Northstar'])assert.ok(!JSON.stringify(template.snapshot).includes(value),value)
 const start=async(clientId)=>{
  await page.goto(app.origin+'/app')
  const form=page.locator('form').filter({has:page.getByRole('button',{name:'Start from Synthetic variable campaign',exact:true})})
  await form.locator('select[name=clientId]').selectOption(clientId)
  await form.getByRole('button',{name:'Start from Synthetic variable campaign',exact:true}).click()
  return (await state()).proposals.find(p=>p.id===new URL(page.url()).searchParams.get('id'))
 }
 const earlier=[]
 for(const [i,client]of clients.slice(1).entries()){
  const draft=await start(client.id),expected=templateExpected[i]
  assert.equal(await page.getByLabel('Proposal title',{exact:true}).inputValue(),expected.title)
  assert.equal(await page.locator('textarea[name=scope]').inputValue(),expected.scope)
  assert.equal(await page.locator('textarea[name=terms]').inputValue(),'Prepared by Jordan Northstar.')
  assert.deepEqual(draft.options.map(o=>o.cents),expected.prices)
  assert.equal(draft.approved_by,null);assert.equal(draft.collectionPolicy.enabled,false)
  earlier.push(draft)
  await capture(page,i===0?'west-draft':'east-draft')
 }
 await cmd('proposal.variables',{id:source.id,version:1,fields:{scope:'Expanded {{Contact.Name}} at {{Client.Address}}; region {{Custom.Region}}.',terms:'Prepared by {{Sender.Name}}. Note {{Custom.Note}}.',pricingTables:fields.pricingTables.map((t,i)=>({...t,lines:t.lines.map(l=>({...l,quantity:i===0?'4':'3'}))}))}})
 await page.goto(app.origin+'/app/proposal?id='+source.id)
 await page.getByText('Replace an existing personal template',{exact:true}).click()
 await page.getByRole('button',{name:'Replace Synthetic variable campaign with this revision',exact:true}).click()
 const third=await start(clients[1].id)
 assert.equal(third.scope,'Expanded Wren West at 42 West Street; region West.')
 assert.deepEqual(third.options.map(o=>o.cents),[50000,37500])
 assert.deepEqual((await state()).proposals.filter(p=>earlier.some(d=>d.id===p.id)).sort((a,b)=>a.id.localeCompare(b.id)),earlier.toSorted((a,b)=>a.id.localeCompare(b.id)))
 assert.match(await page.locator('main').innerText(),/Unfilled variables: Custom.Note/)
 await capture(page,'missing-variable')
 await page.getByLabel('Custom.Note',{exact:true}).fill('Reviewed West scope')
 await page.getByRole('button',{name:'Fill proposal variables',exact:true}).click()
 assert.equal(await page.locator('textarea[name=terms]').inputValue(),'Prepared by Jordan Northstar. Note Reviewed West scope.')
 await page.getByRole('link',{name:'Preview client page',exact:true}).click()
 if(width===390){await page.getByLabel('Preview width').selectOption('390');await page.getByRole('button',{name:'Change preview width',exact:true}).click()}
 const preview=await page.frameLocator('iframe').locator('main').innerText()
 for(const text of [third.scope,'Reviewed West scope','500.00'])assert.ok(preview.includes(text),text)
 await capture(page,'preview')
 await page.goto(app.origin+'/app/proposal?id='+third.id)
 await page.getByRole('button',{name:'Approve this revision',exact:true}).click()
 await page.getByRole('button',{name:'Send approved proposal',exact:true}).click()
 const path=await page.getByRole('link',{name:'Open client proposal',exact:true}).getAttribute('href')
 const clientContext=await browser.newContext({viewport:{width,height:900}})
 try{
  const clientPage=await clientContext.newPage()
  await clientPage.goto(app.origin+path)
  await clientPage.getByRole('button',{name:'Send verification code',exact:true}).click()
  const code=(await state()).outbox.find(m=>m.proposal_id===third.id&&m.subject.includes('verification code')).body.match(/\b\d{6}\b/)[0]
  await clientPage.getByLabel('Email verification code').fill(code)
  await clientPage.getByRole('button',{name:'Verify email',exact:true}).click()
  const clientText=await clientPage.locator('main').innerText()
  for(const text of [third.scope,'Reviewed West scope','500.00'])assert.ok(clientText.includes(text),text)
  const pdf=await clientContext.request.get(app.origin+path+'/download.pdf?optionId=one')
  assert.equal(pdf.status(),200)
  const written=(await pdfPages(await pdf.body())).join(' ').replace(/\s+/g,' ')
  for(const text of [third.scope,'Reviewed West scope','500.00'])assert.ok(written.includes(text),text)
  await capture(clientPage,'client')
  await clientPage.getByRole('radio',{name:/Essential campaign/}).check()
  await clientPage.getByLabel('Your full name').fill('Wren West')
  await clientPage.getByRole('checkbox').check()
  await clientPage.getByRole('button',{name:'Accept proposal',exact:true}).click()
  assert.equal(await clientPage.getByRole('heading',{name:'Proposal accepted',exact:true}).count(),1)
  const accepted=(await state()).proposals.find(p=>p.id===third.id)
  assert.equal(accepted.acceptance.totalCents,50000);assert.equal(accepted.acceptance.depositCents,15000)
  assert.equal(accepted.scope,third.scope)
  await capture(clientPage,'accepted')
 }finally{await clientContext.close()}
 await exhibitionDraft({page,app,state,cmd},earlier,template.id)
}

// Reopen an unsent draft made before replacement. Only its document changes.
async function exhibitionDraft({page,app,state,cmd},[draft,other],templateId){
 const id=draft.id,read=async()=>(await state()).proposals.find(p=>p.id===id)
 const starter=s=>s.templates.find(t=>t.id===templateId)
 const original=starter(await state())
 const blocks=[
  {id:'room',type:'text',title:'Room',text:'Enter the {{Custom.Room}}.'},
  {id:'sequence',type:'columns',title:'Sequence',text:'Paper leaves',second:'Shadows in the {{Custom.Room}}.'},
  {id:'ink',type:'case_study',title:'Ink study',text:'Indigo fronds.',condition:'variable:Custom.Example=Ink'},
  {id:'clay',type:'case_study',title:'Clay study',text:'Pressed leaves.',condition:'variable:Custom.Example=Clay'},
 ]
 await cmd('proposal.variables',{id,version:draft.version,fields:{document:{...draft.document,blocks:[...draft.document.blocks,...blocks]}},values:{'Custom.Room':'fern room','Custom.Example':'Ink'}})
 await page.goto(app.origin+'/app/proposal?id='+id)
 const editor=page.locator('[data-document-editor]'),card=name=>editor.locator(`[data-block-id="${name}"]`)
 // What the client would see decides which example is in use, not the editor's wording.
 const shown=async()=>{
  const {revision}=await read()
  return page.evaluate(async path=>{
   const response=await fetch(path,{cache:'no-store'})
   if(response.status!==200)throw new Error('GET '+path+' returned '+response.status)
   const html=new DOMParser().parseFromString(await response.text(),'text/html')
   return Array.from(html.querySelectorAll('[data-document-block]'),node=>node.dataset.documentBlock).filter(id=>['room','sequence','ink','clay'].includes(id))
  },`/app/preview/client?id=${id}&revision=${revision}&optionId=one`)
 }
 const save=async()=>{
  await editor.getByRole('button',{name:'Save document',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('[data-document-editor]').dataset.saveState==='saved')
 }
 await card('room').getByRole('button',{name:'Move down'}).click()
 await save()
 const earlier=await read()
 assert.deepEqual(await shown(),['sequence','room','ink'])
 await page.reload()
 await page.getByLabel('Custom.Room',{exact:true}).fill('glass room')
 await page.getByLabel('Custom.Example',{exact:true}).fill('Clay')
 await page.getByRole('button',{name:'Fill proposal variables',exact:true}).click()
 assert.deepEqual((await read()).document.blocks.slice(-4).map(b=>b.id),['sequence','room','ink','clay'])
 assert.equal(await card('room').getByLabel('Block text').inputValue(),'Enter the glass room.')
 assert.equal(await card('sequence').getByLabel('Second column').inputValue(),'Shadows in the glass room.')
 assert.deepEqual(await shown(),['sequence','room','clay'])
 // Bring back one example without undoing the later room description.
 await page.getByLabel('Custom.Example',{exact:true}).fill('Ink')
 await page.getByRole('button',{name:'Fill proposal variables',exact:true}).click()
 assert.equal(await card('room').getByLabel('Block text').inputValue(),'Enter the glass room.')
 assert.deepEqual(await shown(),['sequence','room','ink'])
 await card('sequence').getByLabel('Block heading').fill('Evening sequence')
 await save()
 const latest=await read()
 assert.ok(latest.revision>earlier.revision+1)
 assert.equal(latest.document.blocks.find(b=>b.id==='sequence').title,'Evening sequence')
 // Without a reload, a template saved now takes the revision just saved.
 const sources=await page.locator('form[action*="name=template.save"] [name=version]').evaluateAll(nodes=>nodes.map(node=>node.value))
 assert.ok(sources.length>1);assert.deepEqual([...new Set(sources)],[String(latest.version)])
 const [restore]=await Promise.all([
  page.waitForRequest(request=>request.method()==='POST'&&new URL(request.url()).searchParams.get('name')==='proposal.restore'),
  page.getByRole('button',{name:'Restore revision '+earlier.revision,exact:true}).click(),
 ])
 assert.deepEqual(new URLSearchParams(restore.postData()).getAll('revision'),[String(earlier.revision)],'the request names the revision that was chosen')
 await page.waitForFunction(revision=>document.querySelector('[data-document-editor]')?.dataset.revision===revision,String(latest.revision+1))
 const after=await state(),restored=after.proposals.find(p=>p.id===id)
 const chosen=after.revisions.find(r=>r.proposal_id===id&&r.revision===earlier.revision).snapshot
 assert.equal(restored.revision,latest.revision+1)
 assert.deepEqual(restored.document,chosen.document,'restore brings back the chosen revision after a later save')
 assert.deepEqual(restored.document,earlier.document)
 assert.notDeepEqual(restored.document,latest.document)
 assert.deepEqual(await shown(),['sequence','room','ink'])
 assert.equal(await card('room').getByLabel('Block text').inputValue(),'Enter the fern room.')
 assert.deepEqual(after.proposals.find(p=>p.id===other.id),other)
 assert.equal(starter(after).version,original.version)
 assert.deepEqual(starter(after).snapshot.document,original.snapshot.document)
}
