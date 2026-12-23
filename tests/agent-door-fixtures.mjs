import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'

// Fresh records for one conformance phase. Every one is made the way a business makes it: the owner prepares,
// approves and sends in their own session, and the buyer verifies their mailbox, asks, uploads and signs.
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x31])
const unescape = value => value.replaceAll('&amp;', '&').replaceAll('&quot;', '"')

// Days from today, as a date.
const day = days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

let finish
export default async function prepare({ request, origin, cookie, database }) {
 const send = (path, body, session = cookie, headers = {}) => request(new URL(path, origin).href, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual', body,
  headers: { origin, ...(session ? { cookie: session } : {}), ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}), ...headers } })
 const post = async (path, body, ...rest) => {
  const response = await send(path, JSON.stringify(body), ...rest), text = await response.text()
  assert.equal(response.status, 200, path)
  return { value: text.startsWith('{') ? JSON.parse(text) : text, cookie: response.headers.get('set-cookie')?.split(';')[0] }
 }
 const command = async (name, input) => {
  const { value } = await post('/api/platter/command', { name, input })
  return value.result ?? value
 }
 const key = await command('agent.create', { label: 'Conformance records', scopes: ['proposals.read', 'inputs.manage', 'settlements.read', 'payments.record'] })
 const tool = async (name, args) => {
  const { value } = await post('/api/platter/agent/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, '', { authorization: 'Bearer ' + key.token, 'mcp-protocol-version': '2025-06-18' })
  assert.ok(value.result && !value.result.isError, name + ': ' + JSON.stringify(value))
  return JSON.parse(value.result.content[0].text)
 }
 // The queue lists every open question, so the last phase’s are finished before new ones are asked.
 await finish?.()
 const client = await command('client.save', { name: 'Harbour Bakery', email: `buyer-${crypto.randomUUID()}@example.test` })
 await command('catalog.save', { sku: 'SIGN-' + client.id.slice(0, 8), name: 'Shop sign', unit: 'each', unitPrice: '800.00', unitCost: '300.00' })
 const work = { clientId: client.id, scope: 'Logo and signage.', terms: 'Payment within 14 days.', depositPercent: 25, packages: [{ id: 'one', label: 'Brand refresh', price: '2400.00' }] }
 const approved = async title => {
  const draft = await command('proposal.prepare', { ...work, title })
  await command('proposal.approve', draft)
  return { id: draft.id, revision: 1, version: 2 }
 }
 const buyer = async offer => {
  const { shareUrl } = await command('proposal.send', { id: offer.id, version: offer.version }), path = new URL(shareUrl).pathname
  await post(path + '/action?name=code.request', {}, '')
  const mail = await (await database('DB')).prepare("SELECT body FROM p_mail WHERE proposal_id=? AND body LIKE 'Your verification code is %' ORDER BY created_at DESC LIMIT 1").bind(offer.id).first('body')
  const { cookie: session } = await post(path + '/action?name=code.verify', { code: mail.match(/\b\d{6}\b/)[0] }, '')
  const act = (name, input) => post(path + '/action?name=' + name, input, session)
  return { act, async sign() {
   await act('accept', { name: 'Avery Buyer', optionId: 'one', consent: true })
   return (await (await send(path + '/data.json', undefined, session)).json()).acceptance.acceptedAt
  }, async upload(name) {
   const page = await (await send(path, undefined, session)).text(), article = page.split('<article class="input-item"').find(part => part.includes(`<h3>${name}</h3>`))
   const [, tag, contents] = [...article.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].find(form => form[2].includes('value="send"'))
   const body = new FormData()
   for (const [, field, value] of contents.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) body.set(field, unescape(value))
   body.set('rights', 'yes')
   body.set('file', new File([png], 'logo.png', { type: 'image/png' }))
   const encoded = new Response(body)
   const response = await send(unescape(tag.match(/action="([^"]+)"/)[1]), new Uint8Array(await encoded.arrayBuffer()), session, { 'content-type': encoded.headers.get('content-type') })
   assert.ok(response.status < 400, 'The buyer sends the file')
  } }
 }
 const offer = await approved('Window lettering'), agreement = await approved('Shop signage'), paid = await approved('Menu design'), asked = await approved('Brand refresh')
 await tool('platter.inputs.request', { id: asked.id, dueOn: day(20), items: [{ name: 'Logo', kind: 'file', required: true }, { name: 'Old brochure', kind: 'file', required: true }, { name: 'Slogan', kind: 'fact', required: false }] })
 const ask = async (record, input) => (await record.act('question.create', { revision: 1, ...input }))
 const [reader, signer, payer, sender] = [await buyer(offer), await buyer(agreement), await buyer(paid), await buyer(asked)]
 await ask(reader, { section: 'scope', text: 'Is window lettering included?' })
 const acceptedAt = await signer.sign()
 await ask(signer, { section: 'pricing', acceptedAt, text: 'Can the balance wait until fitting?' })
 await payer.sign()
 await sender.upload('Logo')
 // One sent offer to suggest a price on, and one whose approved revision replaces what the buyer has.
 const sent = async title => {
  const at = await approved(title)
  await command('proposal.send', { id: at.id, version: at.version })
  return { id: at.id, revision: 1, version: at.version + 1 }
 }
 const haggle = await sent('Van livery'), replaced = await sent('Exhibition stand'), changing = await sent('Door sign')
 await command('proposal.negotiate', { ...work, title: 'Exhibition stand', scope: 'Logo only.', id: replaced.id, version: replaced.version })
 await command('proposal.approve', { id: replaced.id, revision: 2, version: replaced.version + 1 })
 await command('proposal.negotiate', { ...work, title: 'Door sign', scope: 'Door only.', id: changing.id, version: changing.version })
 const items = (await tool('platter.inputs.read', { id: asked.id })).items, item = name => items.find(entry => entry.name === name)
 // Three PDFs exported from the old product: one looked at, one brought over and one kept.
 const exported = async (title, apply) => {
  const pdf = await PDFDocument.create()
  pdf.setTitle(title); pdf.addPage()
  const bytes = Buffer.from(await pdf.save()), sha256 = createHash('sha256').update(bytes).digest('hex'), { id } = await command('document-import.create', { kind: 'pandadoc-documents', label: title })
  await command('document-import.upload-start', { id, sha256, filename: title + '.pdf', size: bytes.length })
  await command('document-import.upload-chunk', { id, sha256, position: 0, base64: bytes.toString('base64') })
  await command('document-import.upload-finish', { id, sha256 })
  const { fingerprint } = await command('document-import.preview', { id })
  if (apply) assert.equal((await command('document-import.apply', { id, fingerprint })).job.state, 'completed')
  return { id, sha256, fingerprint, title }
 }
 const [reviewed, applied, kept] = [await exported('Reviewed ' + client.id), await exported('Applied ' + client.id, true), await exported('Kept ' + client.id, true)]
 const contacts = Buffer.from(`email;first_name;last_name;company;phone;title;street_address;city;postal_code;country;state\nmove-${client.id}@example.test;Zoë;Pereira;;;;;;;;\n`)
 finish = async () => {
  await command('proposal.withdraw', { id: offer.id, version: offer.version + 1, reason: 'Finished' })
  await tool('platter.payments.record', { id: agreement.id, revision: 1, currency: 'USD', paymentId: agreement.id, amountCents: 240000, method: 'wire', reference: agreement.id, receivedOn: day(0) })
 }
 const bill = { reference: `${paid.id}/1/USD/deposit`, status: 'issued', currency: 'USD', total_cents: 60000, balance_cents: 60000, as_of: 1,
  invoice: { id: crypto.randomUUID(), number: 'INV-1', issue_date: day(-1), due_date: day(20) }, payments: [], refunds: [], credits: [] }
 return { values: {
  client: { id: client.id, next: `next-${client.id}@example.test`, notes: '[04:12] Requirement: SIGN-' + client.id.slice(0, 8) }, draft: await approved('Loyalty cards'), send: await approved('Delivery van'), haggle, changing: { id: changing.id, revision: 2, version: changing.version + 1 }, revised: { id: replaced.id, revision: 2, version: replaced.version + 2 }, agreement: { id: agreement.id, revision: 1, version: agreement.version + 2 }, paid: { id: paid.id },
  asked: { id: asked.id, logo: item('Logo').itemId, answer: item('Logo').answers.at(-1).answerId, brochure: item('Old brochure').itemId, slogan: item('Slogan').itemId },
  movein: { upload: { size: contacts.length, sha256: createHash('sha256').update(contacts).digest('hex'), base64: contacts.toString('base64') }, reviewed: reviewed.id, fingerprint: reviewed.fingerprint, applied: applied.id, title: kept.title, file: kept.sha256, stop: `stop-${client.id}@example.test` },
  payment: { id: crypto.randomUUID(), returned: crypto.randomUUID(), changed: crypto.randomUUID(), issued: [bill],
   billed: [{ ...bill, balance_cents: 50000, as_of: 2, payments: [{ id: crypto.randomUUID(), payment: crypto.randomUUID(), method: 'bank_transfer', reference: 'BT-1', received_on: day(-1), amount_cents: 10000 }] }] }, today: day(0), yesterday: day(-1), due: day(20), later: day(30),
 } }
}
