// The recorded revision is audit history. An opt-out applies to the same
// mailbox on the proposal even after the sender issues a new revision.
export const reminderOptOutSql = 'SELECT 1 FROM p_reminder_optouts WHERE proposal_id=? AND recipient=?'

export async function reminderOptedOut(db:D1Database,proposalId:string,recipient:string){
 return Boolean(await db.prepare(reminderOptOutSql).bind(proposalId,recipient).first())
}
