import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { finishMovein, hash, uploadMovein } from './document-movein-fixture.mjs'

const filename = 'ignition-proposals.csv'
const fixture = () => readFile(new URL('../fixtures/business/' + filename, import.meta.url))

export async function ignitionImportJourney(h) {
  const bytes = await fixture()
  const preview = async (file, cookie = h.owner) => {
    const { id } = await h.cmd('document-import.create', { sourceKind: 'ignition', label: 'Ignition proposals' }, cookie)
    await uploadMovein(h, id, file, cookie)
    return h.cmd('document-import.preview', { id }, cookie)
  }
  const first = await preview({ filename, bytes })
  const { id, fingerprint, report } = first
  assert.equal(first.canApply, true)
  assert.deepEqual([report.totalRows, report.retainedProposals], [18, 14])
  assert.deepEqual(report.diagnostics.map(issue => [issue.location.row, issue.code]), [
    [17, 'conflicting_proposal_slug'],
    [18, 'repeated_proposal_row'],
    [19, 'conflicting_proposal_slug'],
    [20, 'missing_proposal_identity'],
  ])
  assert.deepEqual((await h.state()).importedDocuments, [], 'preview writes no history')
  const accepted = first.documents.find(proposal => proposal.reference === 'PROP-1001')
  assert.deepEqual({
    title: accepted.title, state: accepted.status, client: accepted.clientName, clientId: accepted.clientId,
    created: accepted.createdAt, lastSent: accepted.lastSentAt, accepted: accepted.acceptedAt,
    start: accepted.effectiveStartDate, renewal: accepted.renewalDate, value: accepted.minimumValue,
  }, {
    title: 'FY26 compliance, "Plus"', state: 'Accepted', client: 'Café Nørd, Inc.', clientId: '48121',
    created: '2026-05-01 15:02:00', lastSent: '2026-05-01 16:20:00', accepted: '2026-05-02 09:15:00',
    start: '2026-06-01', renewal: '2027-06-01', value: '$4,200.50',
  })
  assert.equal(accepted.sourceFields['Client Partner'], 'Amélie Chen')
  const unnamed = first.documents.find(proposal => proposal.reference === 'PROP-1002')
  assert.equal(unnamed.title, 'PROP-1002')
  assert.equal(unnamed.clientName, '山田デザイン')
  assert.equal(unnamed.minimumValue, '')
  assert.equal(unnamed.acceptedAt, '')
  assert.equal(unnamed.effectiveStartDate, 'On Client Acceptance')
  assert.equal(first.documents.find(proposal => proposal.reference === 'PROP-1014').title, 'Advisory\nand compliance')

  await h.cmd('document-import.apply', { id, fingerprint: '0'.repeat(64) }, h.owner, 409)
  await h.cmd('document-import.apply', { id, fingerprint })
  await finishMovein(h, id)
  await h.cmd('document-import.apply', { id, fingerprint })
  const state = await h.state()
  assert.equal(state.importedDocuments.length, 14)
  assert.deepEqual(state.importedDocuments.find(proposal => proposal.id === accepted.id), accepted)
  assert.deepEqual(state.proposals, [])
  assert.deepEqual(state.clients, [])
  await h.cmd('document-import.reissue-preview', { id, documentId: accepted.id }, h.owner, 409)
  const journal = await h.cmd('document-import.journal', { id })
  assert.equal(journal.provenance.length, 14)
  assert.deepEqual(journal.report, report)
  const [original] = journal.originals
  assert.equal(original.sha256, hash(bytes))
  const originalPath = '/api/platter/imported-original?' + new URLSearchParams({ id, name: original.name })
  const download = await h.mf.dispatchFetch(h.origin + originalPath, { headers: { cookie: h.owner } })
  assert.equal(download.status, 200)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes)

  const replay = await preview({ filename, bytes })
  assert.equal(replay.canApply, false)
  assert.equal(replay.report.retainedProposals, 0)
  await h.cmd('document-import.apply', { id: replay.id, fingerprint: replay.fingerprint }, h.owner, 409)
  const [header, oldRow] = bytes.toString('utf8').split('\n')
  const newRow = oldRow.replace('PROP-1001', 'PROP-1101').replace(accepted.sourceFields['Proposal Slug'], 'prop_zxrg8485e7xhdj5ra2c0')
  const overlap = await preview({ filename, bytes: Buffer.from('\uFEFF' + [header, oldRow, newRow, ''].join('\r\n')) })
  assert.equal(overlap.report.retainedProposals, 1)
  assert.equal(overlap.report.diagnostics[0].code, 'proposal_already_retained')
  assert.equal(overlap.documents[0].reference, 'PROP-1101')
  await h.cmd('document-import.apply', { id: overlap.id, fingerprint: overlap.fingerprint })
  assert.equal((await h.state()).importedDocuments.length, 15)

  const { id: wrongFormat } = await h.cmd('document-import.create', { sourceKind: 'ignition' })
  await uploadMovein(h, wrongFormat, { filename, bytes: Buffer.from('Proposal Reference,Service Name\nPROP-1001,Tax Planning\n') })
  const refusal = await h.cmd('document-import.preview', { id: wrongFormat }, h.owner, 400)
  assert.match(refusal.error, /one row per proposal/)

  const email = 'separate-ignition-owner@tenant.example'
  assert.equal((await h.send('/auth/invite', { email, displayName: 'Separate studio', role: 'member', returnTo: '/app' }, h.owner)).status, 202)
  const member = await h.signIn(email)
  const memberState = await h.state(member)
  assert.deepEqual(memberState.importedDocuments, [])
  await h.cmd('document-import.journal', { id }, member, 403)
  const verifiedOwner = await h.signIn(h.auth.OWNER_EMAIL)
  assert.equal((await h.send('/auth/operator/role', { operatorId: memberState.actor.id, role: 'owner' }, verifiedOwner)).status, 200)
  const secondOwner = await h.signIn(email)
  const otherState = await h.state(secondOwner)
  assert.deepEqual(otherState.importedDocuments, [])
  assert.deepEqual(otherState.documentMoveins, [])
  await h.cmd('document-import.journal', { id }, secondOwner, 404)
  await h.cmd('document-import.undo', { id }, secondOwner, 404)
  assert.equal((await h.send(originalPath, undefined, secondOwner)).status, 404)
  const other = await preview({ filename, bytes }, secondOwner)
  assert.equal(other.report.retainedProposals, 14)
  assert.notEqual(other.documents[0].id, accepted.id)
  await h.cmd('document-import.apply', { id: other.id, fingerprint: other.fingerprint }, secondOwner)
  await finishMovein(h, other.id, secondOwner)
  assert.deepEqual((await h.state(secondOwner)).importedDocuments.map(proposal => proposal.moveinId), Array(14).fill(other.id))
  await finishMovein(h, other.id, secondOwner, true)
  assert.deepEqual((await h.state(secondOwner)).importedDocuments, [])
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS count FROM p_imported_documents').first()).count, 15)
}

export async function ignitionImportBrowser() {
  const { chromium } = await import('@playwright/test')
  const { installedApp } = await import('./site-harness.mjs')
  const app = await installedApp()
  let browser
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } })
    const claimed = await context.request.post(app.origin + '/auth/bootstrap', {
      headers: { origin: app.origin }, data: { token: app.token, displayName: 'Jordan Venue' }, maxRedirects: 0,
    })
    assert.equal(claimed.status(), 303)
    const page = await context.newPage()
    await page.goto(app.origin + '/setup')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup' }).click()
    await page.goto(app.origin + '/app/import')
    await page.getByLabel('Ignition move-in name').fill('May proposal history')
    await page.getByRole('button', { name: 'Start Ignition move-in' }).click()
    const job = page.locator('section').filter({ has: page.getByRole('heading', { name: 'May proposal history', exact: true }) })
    const bytes = await fixture()
    await job.getByLabel('Ignition Proposals CSV').setInputFiles({ name: filename, mimeType: 'text/csv', buffer: bytes })
    await job.getByRole('button', { name: 'Upload or resume files' }).click()
    await job.getByRole('button', { name: 'Preview Ignition proposals' }).click()
    assert.match(await job.innerText(), /14 of 18 rows selected/)
    assert.match(await job.innerText(), /Line 20 .* Row skipped/)
    await job.getByRole('button', { name: 'Apply reviewed Ignition proposals' }).click()
    for (let batch = 0; batch < 2; batch++) {
      await job.getByRole('button', { name: 'Continue Ignition move-in' }).click()
    }
    const history = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Retained Ignition proposals', exact: true }) })
    assert.equal(await history.getByRole('heading', { level: 3 }).count(), 14)
    assert.match(await history.innerText(), /Café Nørd, Inc\./)
    assert.equal(await history.getByRole('link', { name: 'Download original PDF' }).count(), 0)
    await job.getByRole('button', { name: 'Open Ignition journal' }).click()
    const source = await context.request.get(app.origin + await job.getByRole('link', { name: 'Download ' + filename }).getAttribute('href'))
    assert.equal(source.status(), 200)
    assert.deepEqual(await source.body(), bytes)
  } finally {
    await browser?.close()
    await app.close()
  }
}
