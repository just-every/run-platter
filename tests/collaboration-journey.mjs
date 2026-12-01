import assert from 'node:assert/strict'
import { expect, chromium } from '@playwright/test'
import { harness } from './harness.mjs'
import { browserEdge } from './browser-edge.mjs'

export async function collaborationJourney() {
 const edge = await browserEdge(), mail = [], browsers = []
 let app
 try {
  app = await harness({
   entry: 'dist/server/index.js', assetsDirectory: 'dist/client', origin: edge.origin, unclaimed: true,
   auth: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-platter-collab' },
   outboundService: async request => {
    assert.equal(new URL(request.url).hostname, 'api.resend.com')
    mail.push(await request.json())
    return Response.json({ id: 'synthetic-platter-' + mail.length })
   },
  })
  edge.attach(app)
  for (let i = 0; i < 2; i++) browsers.push(await chromium.launch({
   headless: true, args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
   ...(process.env.PLATTER_CHROMIUM ? { executablePath: process.env.PLATTER_CHROMIUM } : {}),
  }))
  const [owner, member] = await Promise.all(browsers.map(browser => browser.newPage({ ignoreHTTPSErrors: true })))
  const post = (page, path, data) => page.request.post(app.origin + path, {
   headers: { origin: app.origin }, data, maxRedirects: 0,
  })
  const command = async (name, input, status = 200) => {
   const response = await post(owner, '/api/platter/command', { name, input })
   assert.equal(response.status(), status, await response.text())
   return response.json()
  }
  const state = async page => (await page.request.get(app.origin + '/api/platter/state')).json()
  assert.equal((await post(owner, '/auth/bootstrap', { token: app.auth.SETUP_TOKEN, displayName: 'Jordan Northstar' })).status(), 303)
  await owner.goto(app.origin + '/setup')
  await owner.getByRole('checkbox').check()
  await owner.getByRole('button', { name: 'Finish setup' }).click()

  const email = 'morgan@northstar.example'
  assert.equal((await post(owner, '/auth/invite', { email, displayName: 'Morgan Northstar', role: 'member', returnTo: '/app' })).status(), 202)
  assert.equal((await post(member, '/auth/magic-link', { email })).status(), 202)
  const invitation = mail.findLast(message => message.to.includes(email))
  assert.ok(invitation)
  const token = new URL(invitation.text.match(/https?:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
  assert.equal((await post(member, '/auth/confirm', { token })).status(), 303)

  const client = await command('client.save', { name: 'Synthetic client', email: 'client@northstar.example' })
  const document = { version: 1, blocks: [
   { id: 'scope', type: 'text', title: 'Project scope', text: 'The project includes research.' },
   { id: 'handoff', type: 'text', title: 'Handoff', text: 'We will hand over the files.' },
  ] }
  const proposal = await command('proposal.prepare', {
   clientId: client.id, title: 'Shared draft', scope: 'Original scope', optionOne: 'Studio', priceOne: '100',
   optionTwo: 'Campaign', priceTwo: '200', depositPercent: 25, document,
  })
  const sync = (page, input) => post(page, '/api/platter/draft-sync', { id: proposal.id, version: proposal.version, ...input })
  assert.equal((await sync(member, { cursor: null })).status(), 403, 'an unshared member cannot publish presence or read the draft')
  assert.equal((await owner.request.post(app.origin + '/api/platter/draft-sync', {
   headers: { origin: 'https://another-installation.example' }, data: { id: proposal.id, version: proposal.version },
  })).status(), 403)
  const anonymous = await browsers[0].newContext({ ignoreHTTPSErrors: true })
  try {
   const response = await anonymous.request.post(app.origin + '/api/platter/draft-sync', {
    headers: { origin: app.origin }, data: { id: proposal.id, version: proposal.version },
   })
   assert.equal(response.status(), 401)
  } finally { await anonymous.close() }
  const pricing = { id: 'price', type: 'pricing', title: 'Unlisted table', text: '', optionId: 'one', tableIndex: 50 }
  await command('proposal.document', {
   id: proposal.id, version: proposal.version, liveDraft: true, document: { ...document, blocks: [...document.blocks, pricing] },
  }, 400)
  assert.deepEqual((await state(owner)).proposals.find(row => row.id === proposal.id).document, document)
  await command('proposal.share', { id: proposal.id, operatorId: (await state(member)).actor.id })

  const path = app.origin + '/app/proposal?id=' + proposal.id
  const pages = [owner, member]
  const errors = []
  for (const page of pages) page.on('pageerror', error => errors.push(error.message))
  await Promise.all(pages.map(page => page.goto(path)))
  const section = (page, block) => page.locator(`[data-block-id="${block}"]`)
  const text = (page, block) => section(page, block).getByRole('textbox', { name: 'Block text', exact: true })
  const scope = pages.map(page => text(page, 'scope'))
  await Promise.all(scope.map(field => field.press('End')))
  await Promise.all([
   expect(section(owner, 'scope').locator('.draft-caret')).toHaveText('Morgan Northstar', { timeout: 1000 }),
   expect(section(member, 'scope').locator('.draft-caret')).toHaveText('Jordan Northstar', { timeout: 1000 }),
  ])

  // Release the first saves together so both submit edits against the same version.
  const commandPath = '**/api/platter/command'
  let releaseSaves
  const gate = new Promise(resolve => { releaseSaves = resolve })
  const versions = []
  const holdFirstSave = async route => {
   const { input } = route.request().postDataJSON()
   if (versions.length < 2) {
    versions.push(input.version)
    if (versions.length === 2) releaseSaves()
    await gate
   }
   await route.continue()
  }
  await Promise.all(pages.map(page => page.route(commandPath, holdFirstSave)))
  const start = performance.now()
  await Promise.all([scope[0].press('Home'), scope[1].press('End')])
  await Promise.all([owner.keyboard.insertText('Phase one: '), member.keyboard.insertText(' And design.')])
  const expected = 'Phase one: The project includes research. And design.'
  await Promise.all(scope.map(field => expect(field).toHaveValue(expected, { timeout: 1000 })))
  assert.ok(performance.now() - start < 1000, 'both browsers show both edits within one second')
  assert.deepEqual(versions, [proposal.version, proposal.version])
  await Promise.all(pages.map(page => page.unroute(commandPath, holdFirstSave)))
  assert.equal((await state(owner)).proposals.find(row => row.id === proposal.id).document.blocks[0].text, expected)

  // Keep Morgan's edit in flight until Jordan's deletion is committed.
  let releaseEdit
  const deletion = new Promise(resolve => { releaseEdit = resolve })
  const delayEdit = async route => { await deletion; await route.continue() }
  await member.route(commandPath, delayEdit)
  try {
   await text(member, 'handoff').fill('We will hand over files and a training guide.')
   await section(owner, 'handoff').getByRole('button', { name: 'Delete block', exact: true }).click()
   await expect.poll(async () => (await state(owner)).proposals.find(row => row.id === proposal.id).document.blocks.map(block => block.id)).toEqual(['scope'])
  } finally { releaseEdit() }
  const restore = member.getByRole('button', { name: 'Restore block', exact: true })
  await expect(restore).toBeVisible({ timeout: 1000 })
  await expect(member.locator('[data-draft-conflicts]')).toContainText('A teammate deleted “Handoff”')
  await expect(section(member, 'handoff')).toHaveCount(0)
  await restore.click()
  await Promise.all(pages.map(page => expect(text(page, 'handoff')).toHaveValue('We will hand over files and a training guide.', { timeout: 1000 })))
  await expect.poll(async () => (await state(owner)).proposals.find(row => row.id === proposal.id).document.blocks.at(-1)?.text).toBe('We will hand over files and a training guide.')

  // A save normalizes the color while the author continues editing the brand.
  let firstBrandWrite, releaseBrandWrite
  const brandWriteStarted = new Promise(resolve => { firstBrandWrite = resolve })
  const brandWriteGate = new Promise(resolve => { releaseBrandWrite = resolve })
  await owner.route(commandPath, async route => {
   firstBrandWrite()
   await brandWriteGate
   await route.continue()
  }, { times: 1 })
  await Promise.all(pages.map(page => page.getByText('Brand kit', { exact: true }).click()))
  const applyBrand = owner.getByRole('button', { name: 'Apply brand kit' })
  try {
   await owner.getByRole('textbox', { name: 'Accent color' }).fill('#4C2375')
   await applyBrand.click()
   await brandWriteStarted
   await owner.getByRole('textbox', { name: 'Brand name' }).fill('Northstar Studio')
   await applyBrand.click()
  } finally { releaseBrandWrite() }
  await expect(member.getByRole('textbox', { name: 'Brand name' })).toHaveValue('Northstar Studio', { timeout: 1000 })
  await expect(member.getByRole('textbox', { name: 'Accent color' })).toHaveValue('#4c2375')
  await expect(member.getByRole('link', { name: 'Reload proposal to review and approve' })).toBeVisible()

  // Correct a failed autosave directly in the field, without losing live edits.
  const move = section(member, 'scope').getByRole('button', { name: 'Move down' })
  await move.focus()
  await owner.getByRole('combobox', { name: 'Block type' }).selectOption('signature')
  await owner.getByRole('button', { name: 'Add block', exact: true }).click()
  const signatures = pages.map(page => page.getByRole('region', { name: /^Signature block\b/ }))
  const titles = signatures.map(block => block.getByRole('textbox', { name: 'Block heading' }))
  await expect(titles[1]).toHaveValue('Client signature')
  await expect(move).toBeFocused()
  await titles[0].fill('')
  await expect(owner.locator('[data-document-error]')).toContainText('Name each field or signature block')
  await expect(titles[1]).toHaveValue('Client signature')
  await titles[0].fill('Approval signature')
  await expect(titles[1]).toHaveValue('Approval signature', { timeout: 1000 })
  await expect(owner.locator('[data-document-error]')).toBeHidden()

  await command('proposal.share', { id: proposal.id, operatorId: (await state(member)).actor.id, shared: false })
  assert.equal((await sync(member, { cursor: null })).status(), 403)
  await expect(member.locator('[data-draft-presence]')).toContainText('outside your permissions')
  const latest = async () => (await state(owner)).proposals.find(row => row.id === proposal.id)
  const draft = await latest()
  await command('proposal.approve', { id: proposal.id, version: draft.version, revision: draft.revision })
  await command('proposal.send', { id: proposal.id, version: (await latest()).version })
  const sent = await latest()
  assert.equal((await sync(owner, { version: sent.version, cursor: null })).status(), 409)
  await command('proposal.document', { id: proposal.id, version: sent.version, liveDraft: true, document }, 409)
  assert.deepEqual((await latest()).document, sent.document)
  assert.deepEqual(errors, [])
 } finally {
  await Promise.all(browsers.map(browser => browser.close()))
  await edge.close()
  await app?.close()
 }
}
