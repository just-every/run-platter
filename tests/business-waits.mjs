import assert from 'node:assert/strict'
import { businessLab, autonomous, once, package_, selling } from './business-lab.mjs'

const minute = 60_000, hour = 60 * minute, day = 24 * hour
const rules = [autonomous, { id: 'offers', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'P30D' }]

/** A held send on the built Worker with the clock moved: how long it waits, what still runs it and what ends it. */
export async function waitingApprovals(t) {
 const { h, origin, mail, context, settings, policy, agent, respond, renew, later, signIn, sign, now } = await businessLab(t, { worker: 'tests/business-clock-worker.mjs' })
 await settings()
 await policy(rules)
 assert.equal((await h.send('/.well-known/oauth-protected-resource/mcp')).value.bearer_max_lifetime_seconds, 86400)

 let owner = h.owner, elapsed = 0, buyers = 0
 const seller = agent({ scopes: selling })
 // The same agent after it signed in again: the Business gives every new sign-in its own consent.
 const back = () => agent({ scopes: selling, id: seller.id })
 const hold = async (who = seller) => {
  const email = `buyer${++buyers}@buyer.example`
  const { id: clientId } = await who.call('platter.clients.create', { name: 'Buyer ' + buyers, email, ...once() })
  const draft = await who.call('platter.drafts.prepare', { clientId, title: 'Offer ' + buyers, scope: 'New site', depositPercent: 25, packages: package_, ...once() })
  await h.cmd('proposal.approve', draft, owner)
  const offer = { id: draft.id, revision: 1, version: 2 }, { digest } = await who.call('platter.deliveries.inspect', offer)
  const submission = { ...offer, digest, ...once() }, waiting = await who.answer('platter.proposals.send', submission)
  assert.ok(waiting.pending, waiting.text)
  return { submission, pending: waiting.pending, mailed: () => mail.filter(message => message.to.includes(email)).length }
 }
 const yes = async item => { const { result } = await respond(item.pending.id, 'approve'); return result.state === 'executed' ? 'executed' : result.code }
 const ends = async (item, code) => assert.deepEqual([await yes(item), item.mailed()], [code, 0])
 // Before the yes a repeat is the same request. After it, one mail and one receipt, however often either side asks again.
 const runsOnce = async item => {
  assert.equal((await back().answer('platter.proposals.send', item.submission)).pending?.id, item.pending.id)
  assert.deepEqual([await yes(item), await yes(item)], ['executed', 'executed'])
  const first = await back().call('platter.proposals.send', item.submission), second = await back().call('platter.proposals.send', item.submission)
  assert.deepEqual([first.submission, second.mailId, item.mailed()], ['accepted', first.mailId, 1])
 }
 const at = async time => { await later(time - elapsed); elapsed = time; await renew(); owner = await signIn() }

 const token = { jti: crypto.randomUUID(), exp: now() + 300 }
 const keyed = agent({ scopes: selling, claims: token }), consented = agent({ scopes: selling }), removed = agent({ scopes: selling })
 const items = {}
 for (const [name, who] of [['minutes'], ['hours'], ['weeks'], ['late'], ['declined'], ['forbidden'], ['keyed', keyed], ['consented', consented], ['removed', removed]]) items[name] = await hold(who)
 assert.equal(Math.round((Date.parse(items.minutes.pending.expires_at) - Date.now()) / day), 30)

 // A shorter wait the company chose still wins.
 await policy([...rules, { id: 'contacts', class: 'standard', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
 const short = await seller.answer('platter.clients.create', { name: 'Kit Shaw', email: 'kit@buyer.example', ...once() })
 assert.equal(Math.round((Date.parse(short.pending.expires_at) - Date.now()) / hour), 1)
 await policy(rules)

 assert.equal((await respond(items.declined.pending.id, 'reject')).result.state, 'rejected')
 assert.notEqual(await yes(items.declined), 'executed')
 assert.equal((await back().answer('platter.proposals.send', items.declined.submission)).code, 'approval_rejected')
 assert.equal(items.declined.mailed(), 0)

 // Six minutes on, every key that asked has expired. Each yes is decided on what stands now.
 await at(6 * minute)
 await runsOnce(items.minutes)
 const retired = await h.send('/api/rer/agent-access/revoke', { revocation: await sign('rer-agent-access-revocation+jwt', { iss: context.signer.issuer, aud: origin,
  installation_id: context.signer.installationId, business: context.business, token_id: token.jti, token_exp: token.exp, iat: now(), exp: now() + 300 }) })
 assert.equal(retired.status, 200, retired.text)
 await ends(items.keyed, 'approval_authority_lost')
 await policy([autonomous, { id: 'offers', class: 'commitment', do: 'blocked' }])
 await ends(items.forbidden, 'policy_blocked')
 // Later policies keep a withdrawal, so each of these adds to the last.
 await policy(rules, { revoked: { agents: [], consents: [consented.consent] } })
 await ends(items.consented, 'approval_authority_lost')
 await policy(rules, { revoked: { agents: [removed.id], consents: [consented.consent] } })
 await ends(items.removed, 'approval_authority_lost')

 await at(25 * hour)
 assert.equal((await respond(short.pending.id, 'approve')).result.code, 'approval_expired')
 await runsOnce(items.hours)
 await at(29 * day)
 await runsOnce(items.weeks)
 await at(31 * day)
 await ends(items.late, 'approval_expired')
 assert.equal((await back().answer('platter.proposals.send', items.late.submission)).code, 'approval_expired')

 // Stop agent access, then unpairing the Business, each with a request waiting.
 const stopped = await hold(back())
 await h.cmd('agent.stop', { confirm: 'yes' }, owner)
 // Stop revokes the native key the send would run under, which the yes meets before anything is dispatched.
 await ends(stopped, 'execution_failed')
 const unpaired = await hold(agent({ scopes: selling }))
 assert.ok((await h.send('/auth/step-up', { action: 'business:stop', returnTo: '/auth/settings/identity' }, owner)).status < 300)
 const link = new URL(mail.at(-1).text.match(/https:\/\/\S+/)[0])
 await h.send('/auth/confirm', { token: link.searchParams.get('token') ?? link.hash.replace(/^#(token=)?/, '') }, owner)
 assert.equal((await h.send('/auth/settings/business', {}, owner)).status, 200)
 await ends(unpaired, 'sponsor_unavailable')
}
