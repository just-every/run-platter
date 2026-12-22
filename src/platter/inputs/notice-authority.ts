import type { Bindings } from '../../auth.server'
import { need } from '../model'
import { stopped } from '../stops'

/** A reminder can wait in the outbox. Check at the transport that the buyer still has this page and still accepts reminders. */
export async function inputNoticeAuthority(env: Bindings, mail: { id: string; proposal_id: string; recipient: string; body: string }) {
 if (!await env.DB.prepare('SELECT 1 FROM p_input_notices WHERE mail_id=?').bind(mail.id).first()) return
 const shares = (await env.DB.prepare(`SELECT s.token,p.revision FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id JOIN p_clients c ON c.id=p.client_id
  WHERE p.id=? AND s.revision=p.revision AND p.status IN ('sent','accepted') AND lower(COALESCE(s.recipient,c.email))=lower(?)`)
  .bind(mail.proposal_id, mail.recipient).all<{ token: string; revision: number }>()).results
 const share = shares.find(row => mail.body.includes('/p/' + row.token))
 need(share, 'This reminder links to an invitation that is no longer open', 403)
 need(!await env.DB.prepare('SELECT 1 FROM p_reminder_optouts WHERE proposal_id=? AND revision=? AND recipient=?')
  .bind(mail.proposal_id, share.revision, mail.recipient).first(), 'The buyer stopped email reminders', 403)
 need(!await stopped(env.DB, mail.recipient), 'This person asked not to be emailed', 403)
}
