import { team } from './stops'

/** What the managed relay is told a message is for. It delivers both of these also to people who want no other mail.
 * `auth` is a code this person just asked for: only codes and notices to the team have no sender.
 * `transactional` is the person's own signed agreement. An offer, an answer, a reminder, a request for items or money
 * says nothing, so it respects the relay's own opt-out. */
export async function mailPurpose(db: D1Database, mail: { id: string; recipient: string; sender_id: string | null }): Promise<{ kind?: 'auth' | 'transactional' }> {
 const kind = await db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM p_completion_mail WHERE mail_id=?) THEN 'transactional' WHEN ? IS NULL AND NOT ${team('?')} THEN 'auth' END AS kind`)
  .bind(mail.id, mail.sender_id, mail.recipient).first<'auth' | 'transactional' | null>('kind')
 return kind ? { kind } : {}
}
