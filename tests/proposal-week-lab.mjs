import assert from 'node:assert/strict'
import { harness } from './harness.mjs'

// One invented week at an invented agency. Lantern Row Studio, every client and
// every address are made up. The installation clock moves only through the
// Worker's own cron trigger, so the history below is written by real actions.
export const zone = 'America/Los_Angeles'
/** Studio wall time. The whole story falls in daylight time, seven hours behind UTC. */
export const clock = (day, time = '08:00') => Date.parse(`2096-${day}T${time}:00-07:00`)
export const monday = '06-04', tuesday = '06-05', wednesday = '06-06', thursday = '06-07', friday = '06-08'
const endpoint = '/api/platter/agent/mcp'

export const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])

// Eight open proposals on Monday morning, two new briefs during the week.
export const offers = {
 northgate: { client: 'Northgate Gym', email: 'dana@northgate.example', title: 'Member app refresh', scope: 'Redesign of the member app: booking, classes and account screens.', deposit: 30,
  packages: [{ id: 'one', label: 'App refresh', price: '9600.00' }], sent: ['05-08', '10:00'], days: 60 },
 pemberton: { client: 'Pemberton Homes', email: 'ruth@pemberton.example', title: 'Listing brochure', scope: 'Eight page brochure template for new listings.', deposit: 50,
  packages: [{ id: 'one', label: 'Brochure', price: '3400.00' }], sent: ['05-21', '11:00'], days: 13 },
 copperline: { client: 'Copperline Cycles', email: 'ines@copperline.example', title: 'Online shop', scope: 'Online shop for bikes, parts and workshop bookings.', deposit: 25,
  packages: [{ id: 'one', label: 'Core shop', price: '11500.00' }, { id: 'two', label: 'Shop with bookings', price: '16800.00' }], sent: ['05-29', '09:30'], days: 30 },
 alder: { client: 'Alder & Finch Bakery', email: 'tom@alderfinch.example', title: 'Brand identity', scope: 'Logo, colours, type and a six page guide. Two rounds of changes are included.', deposit: 25,
  packages: [{ id: 'one', label: 'Identity', price: '7200.00' }, { id: 'two', label: 'Identity and packaging', price: '9800.00' }], sent: ['05-30', '14:00'], days: 30 },
 rook: { client: 'Rook Coffee', email: 'sam@rookcoffee.example', title: 'Packaging design', scope: 'Bag design for four roasts.', deposit: 50,
  packages: [{ id: 'one', label: 'Four bags', price: '5250.00' }], sent: ['05-30', '15:00'], days: 30 },
 harrow: { client: 'Harrow Dental', email: 'lee@harrowdental.example', title: 'Clinic website', scope: 'Ten page clinic website with online booking.', deposit: 40,
  packages: [{ id: 'one', label: 'Website', price: '8400.00' }], sent: ['05-31', '10:00'], days: 30 },
 marlowe: { client: 'Marlowe Legal', email: 'priya@marlowe.example', title: 'Firm website', scope: 'Website, practice pages and lawyer profiles.', deposit: 40,
  packages: [{ id: 'one', label: 'Website', price: '14500.00' }], sent: ['06-01', '10:00'], days: 30 },
 quill: { client: 'Quill Books', email: 'noor@quillbooks.example', title: 'Autumn campaign', scope: 'Campaign design for the autumn list: posters, window and social posts.', deposit: 50,
  packages: [{ id: 'one', label: 'Campaign', price: '6300.00' }], drafted: ['06-01', '16:00'] },
}
export const briefs = {
 tidewater: { client: 'Tidewater Kayaks', email: 'mara@tidewater.example', title: 'Booking website', scope: 'Four page website with tour booking. Photography is not included.', deposit: 40,
  packages: [{ id: 'one', label: 'Booking website', price: '7800.00' }] },
 sable: { client: 'Sable Theatre', email: 'owen@sabletheatre.example', title: 'Season poster set', scope: 'Six posters for the new season, print ready.', deposit: 50,
  packages: [{ id: 'one', label: 'Poster set', price: '4200.00' }] },
}

export async function studio(t, { trace = () => {} } = {}) {
 const mail = []
 let unexpected = 0
 const h = await harness({
  entry: 'dist/server/index.js', assetsDirectory: 'dist/client', cf: false, origin: 'https://studio.example',
  auth: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: crypto.randomUUID(), MAIL_FROM: 'hello@lanternrow.example' },
  // The only substitute: the mail company's own address. Nothing leaves the machine.
  outboundService: async request => {
   if (request.url !== 'https://api.resend.com/emails') { unexpected++; return new Response(null, { status: 503 }) }
   mail.push(await request.json())
   return Response.json({ id: 'mail-' + mail.length })
  },
 })
 t.after(async () => { try { await h.close() } finally { assert.equal(unexpected, 0) } })
 const at = async (day, time) => {
  await (await h.mf.getWorker()).scheduled({ scheduledTime: new Date(clock(day, time)), cron: '*/15 * * * *' })
  sessions = new Map()
  trace({ time: day + ' ' + (time ?? '08:00') })
 }
 const owner = async (name, input) => {
  const value = await h.cmd(name, input)
  trace({ who: 'owner', name, input, value })
  return value
 }
 const grant = async scopes => h.cmd('agent.create', { label: 'Studio assistant', scopes, review: 'required', expiresAt: null })
 let sequence = 0, key
 const rpc = async (method, params, credential = key) => {
  const r = await h.send(endpoint, { jsonrpc: '2.0', id: ++sequence, method, params }, '',
   { authorization: 'Bearer ' + credential.token, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' })
  assert.equal(r.status, 200, r.text)
  return r.value
 }
 /** The agent. It sees only this door. A refusal comes back as { refused }. */
 const agent = async (name, input = {}) => {
  const { result, error } = await rpc('tools/call', { name, arguments: input })
  const text = error?.message ?? result.content[0].text
  const value = error || result.isError ? { refused: text } : JSON.parse(text)
  trace({ who: 'agent', name, input, value, bytes: text.length })
  return value
 }
 // The buyer opens the latest link in their mailbox and types the code sent there.
 // They stay signed in until the story moves on.
 let sessions = new Map()
 const signIn = async offer => {
  if (sessions.has(offer.email)) return sessions.get(offer.email)
  const newest = pattern => mail.findLast(m => m.to.includes(offer.email) && pattern.test(m.text)).text.match(pattern)[0]
  const path = newest(/\/p\/[a-f0-9]{64}/)
  assert.equal((await h.send(path + '/action?name=code.request', {})).status, 200)
  const { cookie } = await h.send(path + '/action?name=code.verify', { code: newest(/\b\d{6}\b/) })
  const session = { path, cookie }
  sessions.set(offer.email, session)
  return session
 }
 const buyer = async (offer, action, input) => {
  const { path, cookie } = await signIn(offer), r = await h.send(path + '/action?name=' + action, input, cookie)
  trace({ who: offer.client, name: action, input, value: r.status })
  return r.status
 }
 /** The buyer fills in the form their page shows for one item the studio asked for. */
 const supply = async (offer, item, values, file) => {
  const { path, cookie } = await signIn(offer)
  const page = (await h.send(path, undefined, cookie)).text
  const article = page.split('<article class="input-item"').find(part => part.includes(`<h3>${item}</h3>`))
  assert.ok(article, item)
  const hidden = [...article.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)]
   .map(([, tag, contents]) => [tag, Object.fromEntries([...contents.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(([, name, value]) => [name, value]))])
   .find(([, fields]) => fields.reply === 'send')
  const body = new FormData()
  for (const [name, value] of Object.entries({ ...hidden[1], ...values })) body.set(name, value)
  if (file) body.set('file', new File([file.bytes], file.name))
  const encoded = new Response(body)
  const r = await h.mf.dispatchFetch(h.origin + hidden[0].match(/action="([^"]+)"/)[1].replaceAll('&amp;', '&'), { method: 'POST', redirect: 'manual',
   body: await encoded.arrayBuffer(), headers: { origin: h.origin, cookie, 'content-type': encoded.headers.get('content-type') } })
  await r.body?.cancel()
  assert.equal(r.status, 200)
  trace({ who: offer.client, name: 'sends ' + item, input: values, value: r.status })
 }
 return { h, mail, at, owner, agent, buyer, supply, rpc, grant, use: value => { key = value } }
}
