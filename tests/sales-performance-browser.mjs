import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { harness } from './harness.mjs'
import { browserOffer, openWorkspace } from './sales-performance-journey.mjs'

export async function salesPerformanceBrowser() {
 const h = await harness({ entry:'dist/server/index.js', assetsDirectory:'dist/client' })
 let browser
 try {
  await openWorkspace(h)
  const draft = await browserOffer(h)
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  browser = await chromium.launch({ headless:true, ...(executablePath ? { executablePath } : {}), args:['--no-sandbox'] })
  const context = await browser.newContext({ viewport:{ width:1440, height:900 } })
  const [name,value] = h.owner.split('=')
  await context.addCookies([{ name, value, url:h.origin }])
  const page = await context.newPage()
  await page.goto(h.origin + '/app/clients')
  await page.locator('summary').filter({ hasText:/^Client segment$/ }).click()
  await page.getByLabel('Client segment', { exact:true }).fill('Independent studio')
  await page.getByRole('button', { name:'Save segment' }).click()
  await page.getByText('Client segment · Independent studio', { exact:true }).waitFor()
  await page.goto(h.origin + '/app/proposal?id=' + draft.id)
  await page.getByLabel('Service', { exact:true }).fill('Strategy')
  await page.getByRole('button', { name:'Save service' }).click()
  assert.equal(await page.getByLabel('Service', { exact:true }).inputValue(), 'Strategy')

  await page.goto(h.origin + '/app')
  await page.getByRole('link', { name:'Sales performance', exact:true }).click()
  await page.getByRole('heading', { name:'Sales performance', level:1 }).waitFor()
  const quarter = await page.locator('select[name=quarter] option').nth(1).getAttribute('value')
  assert.match(quarter, /^\d{4}-Q[1-4]$/)
  const groupBy = page.getByLabel('Group by')
  await groupBy.selectOption('segment')
  await page.getByLabel('Decision quarter (UTC)').selectOption(quarter)
  await page.getByRole('button', { name:'Update report' }).click()
  await page.getByRole('heading', { name:'Independent studio', exact:true }).waitFor()
  await groupBy.selectOption('service')
  await page.getByRole('button', { name:'Update report' }).click()
  const group = page.locator('section.panel').filter({ has:page.getByRole('heading', { name:'Strategy', exact:true }) })
  assert.match(await group.innerText(), /Decided\s+1\s+Won\s+0\s+Lost\s+1\s+Win rate\s+0\.0%/)
  assert.match(await group.innerText(), /Budget \(1\)/)
  const href = await page.getByRole('link', { name:'Download sales performance CSV' }).getAttribute('href')
  assert.equal(new URL(href, h.origin).searchParams.get('quarter'), quarter)
  const downloaded = await context.request.get(h.origin + href)
  assert.equal(downloaded.status(), 200)
  assert.match(await downloaded.text(), /Strategy,1,0,1,0\.0%,,0,,0,,Budget \(1\)/)
  for (const width of [1440,390]) {
   await page.setViewportSize({ width, height:900 })
   await page.evaluate(() => document.fonts.ready)
   assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'report fits ' + width + 'px')
  }
  await context.close()
 } finally {
  await browser?.close()
  await h.close()
 }
}
