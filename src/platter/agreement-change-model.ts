/** `corrected` puts a mistaken record right. Only a person can use it, because it can raise what the client owes. */
export const kinds = ['reduced', 'cancelled', 'corrected'] as const
export type ChangeKind = typeof kinds[number]
export type AgreementChange = {
 sequence: number; kind: ChangeKind; totalCents: number; depositCents: number; amounts: number[]
 agreedOn: string; agreedBy: string; reason: string; recordedAt: number
}

const last = (columns: string, a: string) => `(SELECT ${columns} FROM p_agreement_changes ch
 WHERE ch.proposal_id=${a}.proposal_id AND ch.revision=${a}.revision ORDER BY ch.sequence DESC LIMIT 1)`
/** The change in force for one acceptance row, as JSON. Null while the signed amounts stand. Read it with changeOf. */
export const latestChange = (a: string) => last(`json_object('sequence',ch.sequence,'kind',ch.kind,'totalCents',ch.total_cents,'depositCents',ch.deposit_cents,
 'amounts',json(ch.amounts),'agreedOn',ch.agreed_on,'agreedBy',ch.agreed_by,'reason',ch.reason,'recordedAt',ch.recorded_at)`, a)
export const changeOf = (value: string | null): AgreementChange | null => value ? JSON.parse(value) : null
export const currentTotalSql = (a: string) => `COALESCE(${last('ch.total_cents', a)},${a}.total_cents)`
/** True while the client still owes the deposit exactly as signed, so a request for it may be paid or sent. */
export const depositStandsSql = (a: string) => `COALESCE(${last('ch.deposit_cents', a)},${a}.deposit_cents)=${a}.deposit_cents`
export const depositOff = 'The price changed after signing, so the signed deposit is not what the client owes. Bill the current amount in the accounting tool instead.'
/** Where a price change on a signed offer belongs. */
export const signedNext = 'This offer is signed and stays as it is. If the client agreed to a lower price or the job was cancelled, record that with platter.agreements.change, or ask the owner, an administrator or billing to record it under Payments and refunds. For more work, ask the owner about a change order.'
/** An online payment request that can still take money. */
export const openRequestSql = (i: string) => `${i}.status NOT IN ('succeeded','canceled','unavailable')`
export const depositChanged = 'The price changed after signing, so this deposit is no longer owed as signed. Contact the firm.'

/**
 * Move the agreed amounts to a new total. Less comes off the named amount first, then the last ones, so work billed first
 * stays as agreed. A correction upwards restores the first amounts first, never above what was signed.
 */
export function spread(signed: number[], now: number[], total: number, first?: number) {
 const next = [...now]
 let left = now.reduce((sum, cents) => sum + cents, 0) - total
 const order = next.map((_, index) => index)
 if (left > 0) order.reverse()
 for (const index of first === undefined ? order : [first, ...order]) {
  const moved = left > 0 ? Math.min(left, next[index]) : Math.max(left, next[index] - signed[index])
  next[index] -= moved
  left -= moved
 }
 return next
}
