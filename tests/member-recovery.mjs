import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { archiveCommand, archiveTemplate } from './archive-template.mjs'
import { browserEdge } from './browser-edge.mjs'
import { harness } from './harness.mjs'

const email = 'ellis@studio.example'
const member = { email, displayName: 'Ellis Harper', role: 'viewer' }
const person = h => h.db.prepare('SELECT id,status,role FROM oa_operators WHERE email=?').bind(email).first()
const cancel = (h, operatorId) => h.send('/auth/invite/cancel', { operatorId }, h.owner)
const issue = (h, input, cookie=h.owner) => h.send('/api/platter/command', {name:'member.invite',input},cookie)
const confirm = (h, token) => h.send('/auth/confirm', { token })

async function refused(h, token) {
 assert.equal((await h.send('/auth/confirm?token='+token)).status, 400)
 const result = await confirm(h, token)
 assert.ok([400,403].includes(result.status))
 assert.ok(!result.cookie)
}

async function invite(page, h, width) {
 await page.setViewportSize({ width, height: 900 })
 await page.goto(h.origin+'/app/team')
 const form = page.locator('form[action*="member.invite"]')
 await form.locator('[name="displayName"]').fill(member.displayName)
 await form.locator('[name="email"]').fill(email)
 await form.locator('[name="role"]').selectOption(member.role)
 await form.getByRole('checkbox', { name: 'Studio North', exact: true }).check()
 const [response] = await Promise.all([
  page.waitForResponse(r => r.request().method()==='POST' && r.url().includes('/app/action?name=member.invite')),
  form.getByRole('button').click(),
 ])
 assert.equal(response.status(), 200)
 assert.match(response.headers()['cache-control'], /no-store/)
 const field = page.locator('input[readonly][autocomplete="off"]')
 await field.waitFor({ state: 'visible' })
 const url = new URL(await field.inputValue())
 assert.ok(url.origin===h.origin && url.pathname==='/auth/confirm')
 const token = url.searchParams.get('token')
 assert.ok(token)
 assert.ok(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth))
 assert.ok(!page.url().includes(token))
 assert.ok(await page.evaluate(t => ![localStorage,sessionStorage].some(store => JSON.stringify(store).includes(t)), token))
 // The field can paint before deferred platter.js replaces the invitation POST
 // in history. Reloading that POST issues a new link and revokes this one.
 await page.waitForURL(h.origin+'/app/team')
 const reload = await page.reload()
 assert.equal(reload.request().method(),'GET')
 assert.equal(await field.count(),0)
 assert.ok(!(await page.content()).includes(token))
 for (const path of ['/api/platter/state','/api/platter/audit']) {
  const result = await h.send(path, undefined, h.owner)
  assert.equal(result.status, 200)
  assert.ok(!result.text.includes(token))
 }
 console.log('Owner invitation at',width,'returned a private handoff once')
 return token
}

async function ownerPage(browser, h) {
 const context = await browser.newContext({ ignoreHTTPSErrors:true })
 const [name,value] = h.owner.split('=')
 await context.addCookies([{ name, value, url:h.origin, secure:true, httpOnly:true }])
 const page = await context.newPage()
 await page.goto(h.origin+'/setup')
 if (new URL(page.url()).pathname==='/setup') {
  await page.locator('input[name="confirm"]').check()
  await page.getByRole('button').click()
 }
 return page
}

export async function memberRecovery() {
 const root = await mkdtemp(join(tmpdir(),'platter-member-'))
 const source = join(root,'source'), destination = join(root,'restored'), file = join(root,'business.rer')
 const template = archiveTemplate()
 let edge, browser, h, outbound = 0
 try {
  await template.prepare()
  await template.checkout(source)
  await template.checkout(destination)
  edge = await browserEdge()
  browser = await chromium.launch({ headless:true, args:['--no-sandbox','--use-mock-keychain','--password-store=basic'] })
  const options = { origin:edge.origin, entry:'dist/server/index.js', assetsDirectory:'dist/client',
   auth:{ AUTH_LOCAL:'false', MAIL_PROVIDER:'none' },
   outboundService:async () => { outbound++; throw Error('Unexpected external request') } }
  h = await harness({ ...options, root:source })
  edge.attach(h)
  const page = await ownerPage(browser,h)
  const team = await h.cmd('team.create',{ name:'Studio North' })
  const cancelled = await invite(page,h,1440)
  const { id } = await person(h)
  assert.equal((await cancel(h,id)).status,200)
  await refused(h,cancelled)
  const original = await invite(page,h,390)
  await refused(h,cancelled)
  const joined = await confirm(h,original)
  assert.equal(joined.status,303)
  await refused(h,original)
  assert.equal((await h.state(joined.cookie)).actor.id,id)
  const client = await h.cmd('client.save',{ name:'North Studio',email:'client@studio.example' })
  const draft = { clientId:client.id,title:'Studio refresh',scope:'Signage',optionOne:'Small',priceOne:'500',optionTwo:'Large',priceTwo:'800',depositPercent:'25' }
  const proposal = await h.cmd('proposal.prepare',draft)
  await h.cmd('proposal.share',{ id:proposal.id,operatorId:id })
  const records = async () => Promise.all(['p_members','p_team_members','p_collaborators'].map(async table =>
   (await h.db.prepare('SELECT * FROM '+table+' WHERE operator_id=?').bind(id).all()).results))
  const retained = await records()
  assert.deepEqual(retained.map(rows=>rows.length),[1,1,1])
  await page.context().close()
  await h.close(); h = undefined
  await archiveCommand(source,['export','--output',file,'--no-queue'])
  await archiveCommand(destination,['import','--input',file,'--yes','--no-queue'])

  // Use the test mailbox only for the restored owner's fresh session. Reopen
  // the compiled Worker on the same destination with delivery disabled.
  h = await harness({ root:destination, origin:edge.origin, unclaimed:true, auth:{AUTH_LOCAL:'false'}, outboundService:options.outboundService })
  const owner = await h.signIn(h.auth.OWNER_EMAIL)
  const auth = { ...h.auth,...options.auth }
  await h.close(); h = undefined
  h = await harness({ ...options, root:destination, auth, owner })
  edge.attach(h)
  const restored = await ownerPage(browser,h)
  assert.deepEqual(await person(h), { id,status:'inactive',role:'member' })
  assert.deepEqual(await records(),retained)
  assert.equal(await h.db.prepare('SELECT * FROM p_member_invitations WHERE email=?').bind(email).first(),null)
  const oldSession = async () => assert.equal((await h.send('/api/platter/state',undefined,joined.cookie)).status,401)
  await oldSession()
  await refused(h,original)
  const second = await issue(h,{ ...member,email:'sam@studio.example',displayName:'Sam Carey' })
  assert.equal(second.status,200)
  assert.equal(second.value.delivery,'failed')
  const observer = await confirm(h,new URL(second.value.inviteUrl).searchParams.get('token'))
  assert.equal(observer.status,303)
  assert.equal((await issue(h,{ ...member,role:'admin',teams:[team.id] })).status,409)
  assert.equal((await issue(h,{ ...member,teams:[] })).status,409)
  const replaced = await invite(restored,h,1440)
  const stale = await invite(restored,h,1440)
  await refused(h,replaced)
  assert.equal((await cancel(h,id)).status,200)
  await refused(h,stale)
  assert.equal((await h.send('/auth/operator/status',{ operatorId:id,status:'active' },owner)).status,409)
  const fresh = await invite(restored,h,390)
  await refused(h,stale)
  for (const path of ['/app/team','/api/platter/state']) {
   const other = await h.send(path,undefined,observer.cookie)
   assert.equal(other.status,200)
   assert.ok(!other.text.includes(fresh))
  }
  assert.equal((await issue(h,{ ...member,teams:[team.id] },observer.cookie)).status,403)
  assert.equal((await h.send('/auth/confirm?token='+fresh)).status,200)
  await oldSession()
  assert.deepEqual(await person(h), { id,status:'invited',role:'member' })
  assert.equal(await h.db.prepare('SELECT id FROM oa_sessions WHERE operator_id=?').bind(id).first(),null)
  const accepted = await confirm(h,fresh)
  assert.equal(accepted.status,303)
  await refused(h,fresh)
  await oldSession()
  const viewer = accepted.cookie, state = await h.state(viewer)
  assert.deepEqual(await person(h), { id,status:'active',role:'member' })
  assert.deepEqual(await records(),retained)
  assert.equal(state.actor.id,id)
  assert.equal(state.actor.role,'viewer')
  assert.deepEqual(state.teams.map(t=>t.id),[team.id])
  assert.equal((await h.send('/app/proposal?id='+proposal.id,undefined,viewer)).status,200)
  assert.ok(!(await h.send('/app/team',undefined,viewer)).text.includes(fresh))
  await h.cmd('proposal.revise',{ ...draft,id:proposal.id,version:1 },viewer,403)
  await h.cmd('member.set',{ operatorId:id,version:1,role:'admin',teams:[team.id] },viewer,403)
  assert.equal((await issue(h,{ ...member,email:'other@studio.example' },viewer)).status,403)
  assert.equal((await h.send('/auth/operator/role',{ operatorId:id,role:'admin' },viewer)).status,403)
  assert.equal((await cancel(h,id)).status,409)
  assert.equal((await h.send('/auth/operator/status',{ operatorId:id,status:'inactive' },owner)).status,200)
  assert.equal((await h.send('/api/platter/state',undefined,viewer)).status,401)
  assert.equal((await issue(h,{ ...member,teams:[team.id] })).status,409)
  assert.equal((await h.send('/auth/invite',{ ...member,role:'member' },owner)).status,409)
  assert.equal(outbound,0)
 } finally {
  await browser?.close()
  await edge?.close()
  await h?.close()
  await template.close()
  await rm(root,{recursive:true,force:true})
 }
}
