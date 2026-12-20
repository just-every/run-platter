// Synthetic retained records for exact UTC boundaries, legacy evidence and
// repeated provider confirmations. No external account or connection exists.
export const start = Date.parse('2024-02-01T00:00:00Z')
export const end = Date.parse('2024-03-01T00:00:00Z')
export const cutoffEnd = Date.parse('2024-04-01T00:00:00Z')
export const observed = Date.parse('2099-01-01T00:00:00Z')

export async function history(h) {
 const db = h.db, owner = (await h.state()).actor.id
 const { id: client } = await h.cmd('client.save', { name: 'Private buyer', email: 'buyer@example.test' })
 const logged = cutoffEnd + 86400000
 const writes = [db.prepare('INSERT INTO p_expiry_clock VALUES(1,?)').bind(observed)]
 function offer(id, first, acceptedAt, amount, currency = 'USD', reissue = null) {
  const revision = reissue ? 2 : 1
  const options = amount === null ? [] : [{ id: 'one', label: 'Private work', cents: amount }]
  writes.push(db.prepare(`INSERT INTO p_proposals(id,client_id,title,scope,version,revision,status,deposit_bps,options,prepared_by,created_at,currency,previous_sent_revision)
   VALUES(?,?,'Private title','Private scope',1,?,?,2500,?,'Private',?,?,?)`)
   .bind(id, client, revision, acceptedAt ? 'accepted' : 'sent', JSON.stringify(options), start - 100, currency, reissue ? 1 : null))
  for (let r = 1; r <= revision; r++) {
   const snapshot = JSON.stringify({ id, revision: r, currency, options, title: 'Private title', scope: 'Private scope', deposit_bps: 2500 })
   writes.push(db.prepare("INSERT INTO p_revisions(proposal_id,revision,snapshot,prepared_by,prepared_at,currency) VALUES(?,?,?,'Private',?,?)")
    .bind(id, r, snapshot, start - 100, currency))
   const sentAt = r === 1 ? first : reissue
   if (sentAt !== null) writes.push(db.prepare("INSERT INTO p_webhook_events VALUES(?,'proposal.sent',?,?,'sent',?)")
    .bind(id + '-event-' + r, id, r, sentAt))
   if (acceptedAt && r === revision) writes.push(db.prepare(`INSERT INTO p_acceptances(proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency)
    VALUES(?,?,?,'Private signer','buyer@example.test',?,?,?,?,'Private consent',?)`)
    .bind(id, r, snapshot, amount === null ? '' : 'one', amount ?? 0, Math.round(amount / 4), acceptedAt, currency))
  }
 }
 offer('reissue', start, cutoffEnd - 1, 12525, 'USD', end)
 offer('partial', start + 1, end - 1, 7001, 'AUD')
 offer('review', start + 2, end - 1, 10000)
 offer('no-date', start + 3, end, 5000)
 offer('unpriced', start + 4, end, null)
 offer('later', start + 5, cutoffEnd, 8000)
 offer('late-receipt', start + 6, end, 6500)
 offer('open', end - 1, null, 9000)
 offer('older', start - 1, end, 8000, 'USD', start)
 offer('next', end, end + 1, 8000)
 offer('legacy', null, end, 8000)
 function receipt(id, proposal, cents, on, stripe = false) {
  writes.push(db.prepare(`INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,provider_charge,reference,received_on,recorded_by,recorded_at)
   SELECT ?,proposal_id,revision,currency,?,?,?,'Private reference',?,?,? FROM p_acceptances WHERE proposal_id=?`)
   .bind(id, cents, stripe ? 'stripe' : 'wire', stripe ? 'private-charge-' + id : null, on, owner, logged + writes.length, proposal))
 }
 function refund(payment, cents, on, provider = null, status = 'succeeded') {
  writes.push(db.prepare(`INSERT INTO p_refunds(id,payment_id,cents,reason,status,provider_refund,requested_by,requested_at,completed_at,refunded_on)
   VALUES(?,?,?,'Private reason',?,?,?,?,?,?)`)
   .bind('private-' + writes.length, payment, cents, status, provider, owner, logged + writes.length, logged + 500, on))
 }
 receipt('split-b', 'reissue', 3000, '2024-03-31')
 receipt('split-a', 'reissue', 2000, '2024-03-31')
 refund('split-a', 2000, '2024-04-01')
 refund('split-b', 3000, '2024-04-01')
 receipt('aud', 'partial', 3500, '2024-02-29')
 refund('aud', 500, '2024-03-31')
 receipt('card', 'review', 4000, '2024-02-29', true)
 refund('card', 600, '2024-03-02', 'private-repeat')
 refund('card', 600, '2024-03-03', 'private-repeat')
 refund('card', 500, null, 'private-pending', 'pending_provider')
 refund('card', 300, null, 'private-unknown')
 for (const [status, cents] of [['under_review',700], ['won',100]]) {
  writes.push(db.prepare(`INSERT INTO p_disputes(id,payment_id,cents,status,deadline,imported_by,imported_at)
   VALUES(?,'card',?,?,?,?,?)`).bind('private-' + status, cents, status, logged + 1000, owner, logged))
 }
 receipt('undated', 'no-date', 2000, null, true)
 refund('undated', 250, '2024-03-31', 'private-return')
 receipt('backdated', 'later', 2000, '2024-03-31')
 receipt('after', 'late-receipt', 2500, '2024-04-01')
 for (const id of ['older','next','legacy']) receipt('excluded-' + id, id, 8000, '2024-03-31')
 // Neither obsolete revisions nor the wrong currency belong to this acceptance.
 for (const [revision, currency] of [[1,'USD'], [2,'AUD']]) {
  writes.push(db.prepare(`INSERT INTO p_payment_records(id,proposal_id,revision,currency,cents,method,reference,received_on,recorded_by,recorded_at)
   VALUES(?,'reissue',?,?,88888,'wire','Private reference','2024-03-31',?,?)`).bind('excluded-' + currency, revision, currency, owner, logged))
 }
 await db.batch(writes)
 return owner
}
