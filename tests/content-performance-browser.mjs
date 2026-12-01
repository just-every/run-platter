import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { installedApp } from './site-harness.mjs'

test('REPORT-003 compiled client pricing measurements reach the responsive staff report and CSV', { timeout: 120_000 }, async () => {
 const app = await installedApp()
 let browser
 try {
  browser = await chromium.launch({
   headless: true,
   executablePath: process.env.PLATTER_CHROMIUM_EXECUTABLE,
   args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic']
  })
  const owner = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const publicContext = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await owner.newPage()
  const clientPage = await publicContext.newPage()
  const post = (path, data) => owner.request.post(app.origin + path, { headers: { origin: app.origin }, data, maxRedirects: 0 })
  const cmd = async (name, input) => {
   const result = await post('/api/platter/command', { name, input })
   assert.equal(result.status(), 200, await result.text())
   return result.json()
  }

  assert.equal((await post('/auth/bootstrap', { token: app.token, displayName: 'Jordan Northstar' })).status(), 303)
  await page.goto(app.origin + '/setup')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Finish setup' }).click()
  await cmd('tracking.settings', { enabled: 'yes', alerts: 'no', retentionDays: 90, quietMinutes: 30, consent: 'yes' })
  const contact = await cmd('client.save', { name: 'Platter customer', email: 'content-report@example.test' })
  const offer = await cmd('proposal.prepare', {
   clientId: contact.id, title: 'Content report offer', scope: 'Client work', depositPercent: '25',
   packages: [
    { id: 'growth', label: 'Growth', price: '200', optionalItems: [
     { id: 'rush', label: 'Rush delivery', unitPrice: '35', min: 1, max: 3, quantity: 1, editable: true }
    ] },
    { id: 'studio', label: '=Studio, "plus"', price: '300' }
   ]
  })
  await cmd('proposal.approve', { id: offer.id, version: 1, revision: 1 })
  const invitation = await cmd('proposal.send', { id: offer.id, version: 2 })
  await clientPage.goto(invitation.shareUrl)
  await expect(clientPage.getByText('Measurement includes time spent on content, packages and optional items.')).toBeVisible()
  for (const key of ['package:growth', 'add-on:growth:rush']) {
   await clientPage.locator(`[data-engagement-detail="${key}"]`).evaluate(node => node.scrollIntoView({ block: 'center' }))
   await expect.poll(async () => {
    const response = await owner.request.get(app.origin + '/api/platter/engagement?id=' + offer.id)
    assert.equal(response.status(), 200)
    return (await response.json()).views[0].reading.find(row => row.section === key)?.milliseconds ?? 0
   }).toBeGreaterThan(250)
  }
  await cmd('proposal.win', { id: offer.id, version: 3, reason: 'Won offline' })

  for (const width of [1440, 390]) {
   await page.setViewportSize({ width, height: 900 })
   await page.goto(app.origin + '/app')
   await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Content performance' }).click()
   await expect(page.getByRole('heading', { name: 'Content and pricing performance' })).toBeVisible()
   await expect(page.getByText(/1 decided proposal\./)).toBeVisible()
   for (const name of ['Growth', 'Rush delivery']) {
    const row = page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) })
    await expect(row).toContainText('1 won · 0 lost')
    await expect(row).toContainText('Median reading time across 1 measured proposal')
   }
   assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  const received = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download CSV' }).click()
  const download = await received
  assert.equal(download.suggestedFilename(), 'platter-content-performance.csv')
  const csv = await readFile(await download.path(), 'utf8')
  assert.match(csv, /^Package,Growth,1,0,,1,0,0\.0%,1,/m)
  assert.match(csv, /^Add-on,Rush delivery,1,0,,1,0,0\.0%,1,/m)
  assert.match(csv, /^Package,"'=Studio, ""plus""",1,0,/m)
 } finally {
  await browser?.close()
  await app.close()
 }
})
