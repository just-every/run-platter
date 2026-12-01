import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { browserEdge } from './browser-edge.mjs'
import { harness } from './harness.mjs'

const proposalPath = id => '/app/proposal?id=' + id

export async function priceSuggestionsBrowser() {
 const edge = await browserEdge(), mail = []
 let browser, h
 try {
  h = await harness({entry:'dist/server/index.js',assetsDirectory:'dist/client',origin:edge.origin,
   auth:{AUTH_LOCAL:'false',MAIL_PROVIDER:'resend',MAIL_API_KEY:'synthetic-test-mail'},
   outboundService:async request=>{
    assert.equal(new URL(request.url).hostname,'api.resend.com')
    mail.push(await request.json())
    return Response.json({id:'price-suggestion-mail-'+mail.length})
   }})
  edge.attach(h)
  browser = await chromium.launch({headless:true, executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
   args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
  const context = await browser.newContext({viewport:{width:1440,height:900},ignoreHTTPSErrors:true})
  const [name,value] = h.owner.split('=')
  await context.addCookies([{name,value,url:h.origin}])
  const page = await context.newPage()
  await page.goto(h.origin+'/setup')
  await page.getByRole('checkbox').check()
  await page.getByRole('button',{name:'Finish setup'}).click()

  const client = (name,segment) => h.cmd('client.save',{name,email:name.toLowerCase()+'@example.test',segment})
  const draftClient = await client('Spruce')
  const peer = await client('Alder',' STUDIO ')
  const otherSegment = await client('Juniper','Retail')
  await page.goto(h.origin+'/app/clients')
  const clientCard = page.locator('.client-card').filter({has:page.getByRole('heading',{name:'Spruce',exact:true})})
  await clientCard.getByText('Client segment · Unassigned',{exact:true}).click()
  await clientCard.getByLabel('Client segment (optional)').fill('Studio')
  await clientCard.getByRole('button',{name:'Save client segment'}).click()
  await expect(clientCard.getByText('Client segment · Studio',{exact:true})).toBeVisible()

  const catalogItem = sku => h.cmd('catalog.save',{sku,name:'Studio time',unit:'hour',unitPrice:'125'})
  const catalog = await catalogItem('STUDIO'), otherCatalog = await catalogItem('OTHER')
  const fields = (title,unitPrice,{clientId=peer.id,unit='hour',catalogId=catalog.id}={}) => ({
   title,clientId,scope:'Synthetic studio work',depositPercent:25,
   packages:[{id:'main',label:'Studio services',price:'125'}],
   pricingTables:[{optionId:'main',name:'Work',lines:[{catalogId,name:'Studio time',quantity:'1',unit,unitPrice}]}],
  })
  async function decide(input, outcome, legacyCurrency=false) {
   const proposal = await h.cmd('proposal.prepare',input)
   // Itemized AUD history cannot be created through today's USD-only composer.
   if (legacyCurrency) await h.db.batch([
    h.db.prepare(`INSERT INTO p_revisions(proposal_id,revision,currency,snapshot,prepared_by,prepared_at)
     SELECT proposal_id,2,'AUD',json_set(snapshot,'$.currency','AUD','$.revision',2),prepared_by,prepared_at
     FROM p_revisions WHERE proposal_id=? AND revision=1`).bind(proposal.id),
    h.db.prepare("UPDATE p_proposals SET currency='AUD',revision=2 WHERE id=?").bind(proposal.id),
   ])
   await h.cmd('proposal.approve',{id:proposal.id,version:1,revision:legacyCurrency?2:1})
   const shared = await h.cmd('proposal.send',{id:proposal.id,version:2})
   if (outcome === 'signed') {
    const path = new URL(shared.shareUrl).pathname
    assert.equal((await h.send(path+'/action?name=code.request',{})).status,200)
    const code = mail.findLast(message=>message.subject.includes('verification code')).text.match(/\b\d{6}\b/)[0]
    const verified = await h.send(path+'/action?name=code.verify',{code})
    assert.equal(verified.status,200)
    assert.equal((await h.send(path+'/action?name=accept',{name:'Synthetic Signer',optionId:'main',consent:true},verified.cookie)).status,200)
   } else {
    await h.cmd(outcome==='won'?'proposal.win':'proposal.lose',{id:proposal.id,version:3,reason:'Synthetic decision'})
   }
   return proposal.id
  }

  const lost = await decide(fields('Lost in spring','80'),'lost')
  await h.cmd('proposal.negotiate',{...fields('Reopened in summer','900'),id:lost,version:4})
  const high = await decide(fields('Won offline','140'),'won')
  const signed = fields('Signed in spring','100')
  signed.packages.push({id:'alternate',label:'Alternate',price:'999'})
  signed.pricingTables.push({...fields('Unused option','999').pricingTables[0],optionId:'alternate'})
  const win = await decide(signed,'signed')
  await decide(fields('Different unit','5',{unit:'day'}),'lost')
  await decide(fields('Different segment','5',{clientId:otherSegment.id}),'lost')
  await decide(fields('Different catalog reference','5',{catalogId:otherCatalog.id}),'lost')
  await decide(fields('Different currency','5'),'lost',true)
  await h.cmd('proposal.prepare',fields('Undecided offer','5'))

  const draft = fields('Draft studio estimate','125',{clientId:draftClient.id})
  const proposal = await h.cmd('proposal.prepare',draft), path = proposalPath(proposal.id)
  const saved = async () => (await h.state()).proposals.find(p=>p.id===proposal.id)
  const price = page.locator('[data-pricing-field=unitPrice]')
  const suggestion = page.locator('[data-price-suggestion]')
  const reveal = () => suggestion.getByText('Price suggestion from history',{exact:true}).click()
  const confirm = suggestion.getByRole('button',{name:'Confirm $110.00 USD and save revision'})
  await page.goto(h.origin+path)
  await reveal()
  await expect(suggestion).toContainText('Suggested unit-price range $80.00–$140.00 USD')
  await expect(suggestion).toContainText('3 matching proposals · Studio · per hour')
  const links = suggestion.getByRole('link')
  await expect(links).toHaveCount(3)
  for (const [index,id,title,outcome,price] of [[0,lost,'Lost in spring','Lost','$80.00'],[1,high,'Won offline','Won','$140.00'],[2,win,'Signed in spring','Won','$100.00']]) {
   const link = links.nth(index)
   await expect(link).toHaveText(title+' · revision 1')
   await expect(link).toHaveAttribute('href',proposalPath(id)+'&pricingRevision=1#revision-pricing')
   await expect(suggestion.locator('li').nth(index)).toContainText(outcome+' · '+price+' USD')
  }
  await links.first().click()
  await expect(page.locator('#revision-pricing')).toContainText('Revision 1 pricing')
  await expect(page.locator('#revision-pricing')).toContainText('$80.00 USD')
  await expect(page.locator('#revision-pricing')).not.toContainText('$900.00')

  await page.goto(h.origin+path)
  await page.setViewportSize({width:390,height:900})
  await reveal()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'suggestion fits phone width')
  await expect(price).toHaveValue('125.00')
  assert.equal((await saved()).revision,1)
  await page.locator('[data-pricing-field=unit]').fill('day')
  await confirm.click()
  await expect(suggestion.getByRole('status')).toContainText('reload this revision')
  await expect(price).toHaveValue('125.00')
  await page.locator('[data-pricing-field=unit]').fill('hour')

  async function confirmRevision(status) {
   const request = page.waitForResponse(r=>new URL(r.url()).searchParams.get('name')==='proposal.revise' && r.request().method()==='POST')
   await confirm.click()
   assert.equal((await request).status(),status)
  }
  await confirmRevision(200)
  await expect(price).toHaveValue('110.00')
  const applied = await saved()
  assert.equal(applied.revision,2)
  assert.equal(applied.options[0].tables[0].lines[0].unitPrice,'110.00')
  assert.equal(applied.options[0].cents,11000)

  await reveal()
  await h.cmd('proposal.revise',{...fields(draft.title,'175',{clientId:draftClient.id}),id:proposal.id,version:applied.version})
  await confirmRevision(409)
  await expect(page.getByRole('alert')).toContainText('This proposal changed while you were editing.')
  const latest = await saved()
  assert.equal(latest.revision,3)
  assert.equal(latest.options[0].tables[0].lines[0].unitPrice,'175.00')

  const email = 'sales@example.test'
  assert.equal((await h.send('/auth/invite',{email,displayName:'Scoped Sales',role:'member',returnTo:'/app'},h.owner)).status,202)
  assert.equal((await h.send('/auth/magic-link',{email})).status,202)
  const link = mail.findLast(message=>message.to.includes(email)).text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]
  const signedIn = await h.send('/auth/confirm',{token:new URL(link).searchParams.get('token')})
  assert.equal(signedIn.status,303)
  const sales = signedIn.cookie, actor = (await h.state(sales)).actor
  const scoped = await h.cmd('proposal.prepare',fields('Sales draft','125'),sales)
  await h.cmd('proposal.share',{id:high,operatorId:actor.id})
  const scopedPage = await h.send(proposalPath(scoped.id),undefined,sales)
  assert.equal(scopedPage.status,200)
  assert.match(scopedPage.text,/1 matching proposal/)
  assert.match(scopedPage.text,/Won offline · revision 1/)
  assert.doesNotMatch(scopedPage.text,/Lost in spring|Signed in spring/)
  assert.equal((await h.send(proposalPath(lost)+'&pricingRevision=1',undefined,sales)).status,403)
 } finally {
  await browser?.close()
  await edge.close()
  await h?.close()
 }
}
