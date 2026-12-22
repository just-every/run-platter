/** One reviewed import runs once. After it was undone, the same file is a new piece of work, not a repeat of the old job. */
export async function attemptKey(db: { prepare: D1Database['prepare'] }, destination: string, principal: string, fingerprint: string) {
 const undone = Number((await db.prepare("SELECT COUNT(*) AS n FROM ik_jobs WHERE destination=? AND principal_id=? AND fingerprint=? AND state='undone'").bind(destination, principal, fingerprint).first<{ n: number }>())?.n)
 return undone ? fingerprint + ':' + undone : fingerprint
}
