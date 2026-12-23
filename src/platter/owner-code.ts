import type { Bindings } from '../auth.server'
import { mailOff } from '../mail.server.mjs'
import { currentTime, expiryFor, expiryOpenSql } from './expiry'
import { commit, exact, hash, need, type Actor } from './model'
import { fromPublicForm } from './no-mail'
import { permitted } from './permissions'
import { recipientPlan } from './recipients'
import { ownerCode, signerMethod } from './signer-methods'
import { sixDigitCode } from './signing'

const day = 86400000

/** Only while email is off: a one-time code for this exact offer, shown once to the owner, who passes it on. */
export async function ownerCodeCommand(env: Bindings, a: Actor, p: Record<string, unknown>) {
 need(a.role === 'owner', 'Only the owner makes an acceptance code', 403)
 need(mailOff(env), 'Email is on, so the client gets a code by email. No code was made.', 409)
 const db = env.DB, row = await permitted(db, a, p.id, 'send')
 exact(row, p)
 need(row.status === 'sent', 'Send the offer first. A code belongs to an offer that is open for acceptance.', 409)
 need(!(await expiryFor(db, row)).expired, 'This offer has expired. Extend it, then make a code for it.', 409)
 need(!recipientPlan(row).length && !await fromPublicForm(db, row.id), 'Each signer of this offer needs their own emailed code, so it cannot be accepted with a code from you', 409)
 need(await signerMethod(db, row.id, row.revision) !== 'SMS code', 'This offer asks for a text code. The client requests it at the link.', 409)
 need(!await db.prepare('SELECT 1 FROM p_negotiations WHERE proposal_id=?').bind(row.id).first(), 'A changed offer is waiting. Send it first, then make a code for it.', 409)
 const share = await db.prepare('SELECT token,revision,code_generation FROM p_shares WHERE proposal_id=?').bind(row.id).first<{ token: string; revision: number; code_generation: number }>()
 need(share && share.revision === row.revision, 'This offer has no current client link. Send a fresh one.', 409)
 need(share.code_generation < 10, 'Ten codes were made for this link. Send a fresh client link, then make a code.', 409)
 const at = await currentTime(db), code = sixDigitCode(), generation = share.code_generation + 1, expiresAt = at + day
 await commit(db, a, [
  // The same row holds one code at a time. A new one also closes what an earlier one opened.
  db.prepare('UPDATE p_shares SET code_hash=?,code_expires=?,code_attempts=0,code_generation=?,code_sent_at=NULL,code_method=?,code_scope=NULL,session_hash=NULL,session_expires=NULL WHERE token=?')
   .bind(await hash(`${env.SESSION_SECRET}:${share.token}:${generation}:${code}`), expiresAt, generation, ownerCode, share.token),
  db.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(), a.id, a.role, 'signer.owner-code', row.id, at),
 ], false, { sql: `EXISTS(SELECT 1 FROM p_proposals p JOIN p_shares s ON s.proposal_id=p.id AND s.revision=p.revision WHERE p.id=? AND p.version=? AND p.status='sent' AND ${expiryOpenSql('p')} AND s.token=? AND s.code_generation=?)
  AND NOT EXISTS(SELECT 1 FROM p_negotiations WHERE proposal_id=?)`, values: [row.id, row.version, at, share.token, share.code_generation, row.id] })
 return { id: row.id, revision: row.revision, clientCode: code, expiresAt }
}
