import assert from 'node:assert/strict'
import { applyBusiness } from './business-import-fixture.mjs'
import { harness } from './harness.mjs'

/** MIG-006: the owner takes the whole address book elsewhere, with everyone who is not to be emailed marked. */
export async function addressBook(t) {
 const h = await harness()
 t.after(() => h.close())
 const csv = ['company_id,company_name,contact_id,first_name,last_name,email,title,phone,billing_address,service_address,tax_exempt,notes',
  'acme,Acme,contact-1,Dana,Chen,dana@acme.example,CFO,+1 212 555 0100,,,,', 'lark,"Lark, Yoga",contact-2,Imani,Clarke,imani@lark.example,,,,,,', 'walk,Walk-in,contact-3,Sam,,,,+1 212 555 0177,,,,Rings on Fridays'].join('\n')
 await applyBusiness(h, { kind: 'contacts', format: 'platter', csv })
 await h.cmd('client.save', { name: 'Acme', email: 'Dana@acme.example' })
 await h.cmd('client.save', { name: 'Books', email: 'ellis@books.example', contactName: 'Ellis Marlow' })
 for (const email of ['imani@lark.example', 'gone@old.example']) await h.cmd('client.stop', { email, reason: 'Phone only' })
 // Erased after saying stop, then a client again: only a one-way mark of the address is left, and it still counts.
 const { id } = await h.cmd('client.save', { name: 'Reed', email: 'ira@reed.example' })
 await h.cmd('client.stop', { email: 'ira@reed.example', reason: 'By letter' })
 await h.cmd('client.erase', { id, confirmName: 'Reed' })
 await h.cmd('client.save', { name: 'Reed', email: 'ira@reed.example' })
 const answer = await h.send('/api/platter/people.csv', undefined, h.owner)
 assert.equal(answer.status, 200)
 const [header, ...rows] = answer.text.trimEnd().split('\r\n')
 assert.equal(header, 'Company,First name,Last name,Email,Phone,Title,Do not email,Reason,Notes')
 assert.deepEqual(rows.sort(), ['Acme,Dana,Chen,dana@acme.example,+1 212 555 0100,CFO,,,', '"Lark, Yoga",Imani,Clarke,imani@lark.example,,,yes,Phone only,',
  'Books,Ellis Marlow,,ellis@books.example,,,,,', ',,,gone@old.example,,,yes,Phone only,', 'Reed,,,ira@reed.example,,,yes,Asked not to be emailed,', 'Walk-in,Sam,,,+1 212 555 0177,,,,Rings on Fridays'].sort())
 assert.equal((await h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', redirect: 'manual', body: 'confirm=yes', headers: { origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' } })).status, 303)
 assert.ok((await h.send('/app/clients', undefined, h.owner)).text.includes('/api/platter/people.csv'))
 await h.send('/auth/invite', { email: 'admin@studio.example', displayName: 'Admin', role: 'admin', returnTo: '/app' }, h.owner)
 const admin = await h.signIn('admin@studio.example')
 assert.equal((await h.send('/api/platter/people.csv', undefined, admin)).status, 403)
}
