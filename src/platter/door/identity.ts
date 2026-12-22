import { prepareBearerWrite, ToolRefusal, type ToolContext } from '../../modules/agent-door/index'
import { agentScopes, noDeadline, policyScope } from '../credentials'
import { hash, type Actor } from '../model'

const grant = JSON.stringify([...agentScopes.map(scope => 'agent:' + scope), policyScope])

/**
 * One native agent identity per sponsor, agent and signed consent. Everything Platter already binds to a key
 * (receipts, delivery digests, history, Stop) then binds to the Business grant too. Nobody holds a secret for it.
 * The row carries every agent right because the door decides which tools a token reaches: each call below
 * is handed only the rights its own tool needs.
 */
async function identityFor(ctx: ToolContext): Promise<string> {
 const { db, person, agent, consent } = ctx
 if (!consent) throw new ToolRefusal('not_permitted', 'Platter works for agents connected through the Business.', { next: 'Connect this agent from the Business page.' })
 const owner = await db.prepare("SELECT version FROM oa_operators WHERE id=? AND role='owner' AND status='active'").bind(person.id).first<{ version: number }>()
 if (!owner) throw new ToolRefusal('not_permitted', 'The person this agent works for is no longer the active owner of this installation.', { next: 'Report this to them and carry on with other work.' })
 const tokenHash = 'door:' + await hash(JSON.stringify([person.id, owner.version, agent.id, consent]))
 const find = () => db.prepare('SELECT id,revoked_at FROM p_agent_keys WHERE token_hash=?').bind(tokenHash).first<{ id: string; revoked_at: number | null }>()
 let key = await find()
 if (!key) {
  const id = crypto.randomUUID(), here = 'FROM p_agent_keys WHERE id=?'
  await db.batch([
   db.prepare(`INSERT INTO p_agent_keys(id,owner_id,owner_version,label,token_hash,created_at,expires_at) SELECT ?,id,version,?,?,?,? FROM oa_operators
    WHERE id=? AND version=? AND role='owner' AND status='active' ON CONFLICT(token_hash) DO NOTHING`)
    .bind(id, (agent.name.trim() || 'Business agent').slice(0, 80), tokenHash, ctx.now(), noDeadline, person.id, owner.version),
   db.prepare(`INSERT INTO p_rest_keys(key_id,scopes) SELECT id,? ${here}`).bind(grant, id),
   db.prepare(`INSERT INTO p_door_keys(key_id,agent_id,consent) SELECT id,?,? ${here}`).bind(agent.id, consent, id),
  ])
  key = await find()
 }
 if (!key || key.revoked_at !== null) throw new ToolRefusal('access_ended', 'The owner ended this agent’s access to Platter.', { next: 'Nothing here works until a person connects this agent again. Report it and carry on with other work.' })
 return key.id
}

const ended = 'business_access_ended', takenBack = 'standing_approval_withdrawn'

/** The native actor for one call, holding only the named rights. */
export async function doorActor(ctx: ToolContext, scopes: readonly string[], write = false): Promise<Actor> {
 const { standing } = ctx, actor: Actor = { id: ctx.person.id, email: ctx.person.email, role: 'agent', keyId: await identityFor(ctx), scopes, ...(standing ? { standing: standing.standing } : {}),
  // Approved for this call, or run on the lasting yes. A company rule that lets a send go on its own tells nobody.
  ...(standing || ctx.approvers.length ? { toldOfWarning: true as const } : {}) }
 if (!write) return actor
 let committed = false
 // The lasting yes this call runs on must still stand in the write that sends.
 const stands = standing ? [ctx.db.prepare(`SELECT CASE WHEN ${standing.sql} THEN 1 ELSE json_extract('[]','$[${takenBack}') END`).bind(...standing.values)] : []
 // Every native agent write goes through commit(). The Business token, and for held work the saved
 // approval, is checked inside that same transaction, so nothing lands after access ends.
 return { ...actor, async batch(statements) {
  const effect = prepareBearerWrite(ctx, 'INSERT INTO p_guard(ok) SELECT 1 WHERE')
  let results: D1Result[]
  if (ctx.approvalBatch && !committed) results = (await ctx.approvalBatch(effect, statements)).slice(1)
  else try {
   results = (await ctx.db.batch([effect, ctx.db.prepare(`SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('[]','$[${ended}') END`), ...(committed ? [] : stands), ...statements])).slice(committed ? 2 : 2 + stands.length)
  } catch (error) {
   if (String(error).includes(takenBack)) throw new ToolRefusal(takenBack, 'The owner took back the lasting yes this call ran on, or agents were stopped. Nothing was sent.')
   if (String(error).includes(ended)) throw new ToolRefusal('access_ended', 'This agent’s Business access ended before the change was saved. Nothing was changed by this step.',
    { next: 'Read the record before you try again with new access.' })
   throw error
  }
  committed = true
  return results
 } }
}
