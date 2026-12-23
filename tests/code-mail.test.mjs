import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { build } from 'esbuild'
import { harness } from './harness.mjs'

const locales = ['en', 'es', 'fr', 'de', 'pt']

/** The wording module as it ships for one application name. */
async function wording(name) {
 const branding = { name: 'branding', setup: context => {
  context.onResolve({ filter: /^#platter-branding$/ }, () => ({ path: 'branding', namespace: 'branding' }))
  context.onLoad({ filter: /.*/, namespace: 'branding' }, () => ({ contents: JSON.stringify({ name }), loader: 'json' }))
 } }
 const result = await build({ entryPoints: ['src/platter/code-mail.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', plugins: [branding] })
 return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'))
}

test('a code names the company in every language, no product where the company has no name, and is cleared once used', async () => {
 const named = await wording('Harbour Studio')
 assert.deepEqual(locales.map(locale => named.codeMail('123456', 'Sign', locale)[0]), [
  'Your Harbour Studio verification code', 'Su código de verificación de Harbour Studio', 'Votre code de vérification Harbour Studio',
  'Ihr Bestätigungscode von Harbour Studio', 'Seu código de verificação de Harbour Studio'])
 assert.equal(named.codeText('123456', 'en'), 'Your Harbour Studio verification code is 123456. It expires in 10 minutes. Reply STOP to stop. HELP for help.')
 for (const locale of locales) assert.match(named.codeText('123456', locale), /Harbour Studio.* 123456\./)
 // Setup's untouched name is the product's, which a client has never heard of.
 for (const name of ['Platter', '', '  ']) {
  const plain = await wording(name)
  assert.deepEqual(locales.map(locale => plain.codeMail('123456', 'Sign', locale)[0]),
   ['Your verification code', 'Su código de verificación', 'Votre code de vérification', 'Ihr Bestätigungscode', 'Seu código de verificação'])
  for (const locale of locales) assert.doesNotMatch(plain.codeMail('123456', 'Sign', locale).join(' ') + plain.codeText('123456', locale), /Platter/)
  assert.equal(plain.codeText('123456', 'en'), 'Your verification code is 123456. It expires in 10 minutes. Reply STOP to stop. HELP for help.')
 }

 // A used code is cleared whether it was mailed under the company name or under the earlier subject.
 const profile = './examples/northwind-freight/branding.json', { name } = JSON.parse(await readFile(profile, 'utf8'))
 const h = await harness({ alias: { '#platter-branding': profile } })
 try {
  const client = await h.cmd('client.save', { name: 'Lake Erie Components', email: 'shipping@example.test' })
  for (const subject of [`Your ${name} verification code`, 'Your Platter verification code']) {
   const { id } = await h.cmd('proposal.prepare', { clientId: client.id, title: 'Weekly run', scope: 'One lane.', terms: 'Net 14.', depositPercent: 25, packages: [{ id: 'one', label: 'Lane', price: '600' }] })
   await h.cmd('proposal.approve', { id, version: 1, revision: 1 })
   const path = new URL((await h.cmd('proposal.send', { id, version: 2 })).shareUrl).pathname
   assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
   const sent = await h.db.prepare("SELECT id,subject,body FROM p_mail WHERE proposal_id=? AND body LIKE 'Your verification code is %'").bind(id).first()
   assert.equal(sent.subject, `Your ${name} verification code`)
   // A code still waiting when the installation is upgraded sits under the earlier subject.
   await h.db.prepare('UPDATE p_mail SET subject=? WHERE id=?').bind(subject, sent.id).run()
   assert.equal((await h.send(path + '/action?name=code.verify', { code: sent.body.match(/\b\d{6}\b/)[0] })).status, 200)
   assert.equal(await h.db.prepare('SELECT body FROM p_mail WHERE id=?').bind(sent.id).first('body'), 'Verification code consumed')
  }
 } finally { await h.close() }
})
