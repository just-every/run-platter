import assert from 'node:assert/strict'
import { lab, today } from './followup-agent-lab.mjs'
import { receiptInput } from './payment-allocation-fixture.mjs'
import { decision, recipientFixture, verifyRecipient } from './recipients-http.mjs'

const couple = [1001, 1002].map((n, i) => ({ id: 'home' + i, name: 'Home owner ' + i, email: 'synthetic-platter-' + n + '@example.test', role: 'signer', group: 1 }))

/** PAY-007: the page of a signed agreement says what is still open, also when two people signed it. */
export async function agreedMoneyPage(t) {
 const { h, issue, read } = await lab(t), key = await issue(['proposals.read', 'settlements.read'])
 await h.db.prepare("INSERT OR IGNORE INTO oa_first_run (singleton,completed_by,completed_at) SELECT 1,id,0 FROM oa_operators WHERE role='owner' LIMIT 1").run()
 const { id, links } = await recipientFixture(h, 'Garden room for two', couple)
 const page = async () => {
  const { text } = await h.send('/app/proposal?id=' + id, undefined, h.owner)
  return text.match(/<div data-agreed-money>.*?<\/div>/s)?.[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replaceAll(' USD', '')
 }
 for (const path of Object.values(links)) {
  assert.equal(await page(), undefined, 'nothing is agreed before everyone has signed')
  const signed = await decision(h, path, await verifyRecipient(h, path))
  assert.equal(signed.status, 200, signed.text)
 }
 const open = async () => (await read({ id }, 'platter.billing.read', key)).obligations.map(o => o.remainingCents)
 assert.match(await page(), /Deposit \$625\.00: \$625\.00 still open , (was )?due .* Balance \$1,875\.00: \$1,875\.00 still open , no agreed date .*\$0\.00 recorded here in all/)

 // The client pays too little, then the rest.
 await h.cmd('payment.record', { ...receiptInput(id, 'wire', '600'), revision: 2, receivedOn: today })
 assert.deepEqual(await open(), [2500, 187500])
 assert.match(await page(), /Deposit \$625\.00: \$25\.00 still open .*\$600\.00 recorded here in all/)
 await h.cmd('payment.record', { ...receiptInput(id, 'wire', '25'), revision: 2, receivedOn: today })
 assert.deepEqual(await open(), [0, 187500])
 assert.match(await page(), /Deposit \$625\.00: covered .*\$625\.00 recorded here in all/)
}
