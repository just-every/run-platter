type FollowupWrite = {
 id: string
 revision: number
 action: string
 dueDate: string
 actorId: string
 at: number
 completion?: { kind: 'completed' | 'dismissed'; reason: string }
}

export function followupWrites(db: D1Database, task: FollowupWrite) {
 const {id,revision,action,dueDate,actorId,at,completion}=task
 return [
  db.prepare(`INSERT INTO p_followups(proposal_id,revision,action,due_date,closed_at,resolution,actor_id,updated_at)
   VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET
   revision=excluded.revision,action=excluded.action,due_date=excluded.due_date,closed_at=excluded.closed_at,
   resolution=excluded.resolution,actor_id=excluded.actor_id,updated_at=excluded.updated_at`)
   .bind(id,revision,action,dueDate,completion?at:null,completion?.reason??null,actorId,at),
  db.prepare('INSERT INTO p_followup_actions(id,proposal_id,revision,kind,action,due_date,actor_id,occurred_at) VALUES(?,?,?,?,?,?,?,?)')
   .bind(crypto.randomUUID(),id,revision,completion?.kind??'scheduled',completion?.reason??action,dueDate,actorId,at),
 ]
}
