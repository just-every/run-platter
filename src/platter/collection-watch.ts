import type { Bindings } from '../auth.server'
import { openRequestSql } from './agreement-change-model'
import { recordAudit } from './audit'
import { readCollectionIntent } from './collection'
import { recordCollectionOutcome } from './collection-outcome'
import { providerCredential, type ProviderCredential } from './connections'
import { mismatchedSql } from './deposit-mismatch'
import { need } from './model'
import { boundedBytes } from './question-replies'

const notices = ['payment_intent.processing', 'payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.canceled']
const minute = 60000, day = 1440 * minute

async function signedByStripe(body: Uint8Array, header: string, secret: string) {
 const parts = header.split(',').map(part => part.trim().split('=', 2)), at = parts.find(([name]) => name === 't')?.[1] ?? ''
 if (!/^\d{1,12}$/.test(at) || Math.abs(Date.now() - Number(at) * 1000) > 5 * minute) return false
 const prefix = new TextEncoder().encode(at + '.'), signed = new Uint8Array(prefix.length + body.length)
 signed.set(prefix)
 signed.set(body, prefix.length)
 const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
 // Stripe signs with both secrets while one is being replaced.
 for (const [name, value] of parts) if (name === 'v1' && /^[a-f0-9]{64}$/.test(value ?? '')
  && await crypto.subtle.verify('HMAC', key, Uint8Array.from(value.match(/../g)!, byte => parseInt(byte, 16)), signed)) return true
 return false
}

/** The buyer is not here, so the change is recorded as Platter's own. */
async function record(env: Bindings, credential: ProviderCredential, saved: any, intent: any) {
 const status = await recordCollectionOutcome(env, credential, saved, intent)
 if (status !== saved.status) await recordAudit(env.DB, { id: 'scheduler', role: 'owner' }, 'payment.status', saved.proposal_id)
}

/**
 * Stripe says a payment moved. The notice only says where to look: what is recorded is what Stripe answers now, so a
 * notice that is late, repeated or out of order changes nothing. Any refusal here makes Stripe send it again.
 */
export async function stripeNotice(request: Request, env: Bindings) {
 need(request.method === 'POST', 'Use POST', 405)
 const credential = await providerCredential(env, 'workspace:stripe'), { webhookSecret, accountId } = credential.secret
 need(webhookSecret, 'Stripe notices need the webhook signing secret in Settings', 503)
 const body = await boundedBytes(request)
 need(await signedByStripe(body, request.headers.get('stripe-signature') ?? '', webhookSecret), 'Invalid webhook signature', 401)
 let event: any
 try { event = JSON.parse(new TextDecoder().decode(body)) } catch { need(false, 'Invalid notice', 400) }
 const id = event?.data?.object?.id
 // The account may take other payments. Only a deposit requested here is looked up.
 const saved = notices.includes(event?.type) && typeof id === 'string'
  ? await env.DB.prepare('SELECT * FROM p_collection_intents WHERE provider_intent=? AND account_id=?').bind(id, accountId).first<any>() : null
 if (saved) await record(env, credential, saved, await readCollectionIntent(env, credential, saved))
 return Response.json({ received: true }, { headers: { 'cache-control': 'no-store' } })
}

/**
 * Ask Stripe about deposits a buyer sent that have no outcome yet, in case no notice comes or none is set up. About
 * hourly while the bank works and for three days after the buyer authorized, then daily.
 */
export async function watchDeposits(env: Bindings, at: number) {
 const db = env.DB
 const { results } = await db.prepare(`SELECT i.* FROM p_collection_intents i
  JOIN p_connections c ON c.id='workspace:stripe' AND c.account_id=i.account_id AND c.status='connected' AND c.broken_at IS NULL
  WHERE i.provider_intent IS NOT NULL AND ${openRequestSql('i')} AND (i.status='processing' OR i.authorized_at IS NOT NULL OR ${mismatchedSql('i')})
   AND i.updated_at<=?-CASE WHEN i.status='processing' OR i.authorized_at>? THEN ? ELSE ? END
  ORDER BY i.updated_at LIMIT 10`).bind(at, at - 3 * day, 50 * minute, day).all<any>()
 if (!results.length) return
 const failed = (saved: any, error: unknown) => console.error('Deposit status not confirmed', saved.id, error instanceof Error ? error.message : '')
 let credential: ProviderCredential
 try { credential = await providerCredential(env, 'workspace:stripe') } catch (error) { return failed(results[0], error) }
 // Mark the look first, so one that keeps failing goes to the back and never holds up the others.
 await db.batch(results.map(saved => db.prepare('UPDATE p_collection_intents SET updated_at=? WHERE id=? AND updated_at=?').bind(at, saved.id, saved.updated_at)))
 const answers = await Promise.allSettled(results.map(saved => readCollectionIntent(env, credential, saved)))
 for (const [index, answer] of answers.entries()) {
  if (answer.status === 'rejected') { failed(results[index], answer.reason); continue }
  try { await record(env, credential, results[index], answer.value) } catch (error) { failed(results[index], error) }
 }
}
