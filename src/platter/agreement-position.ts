import type { ChangeKind } from './agreement-change-model'
import { groupRows } from './proposal-rows'
import { agreementEvidence, agreementStatement, settlement } from './reports/recorded-revenue'

export type RecordedChange = { kind: ChangeKind; previousCents: number; totalCents: number; agreedOn: string; agreedBy: string }

const history = `SELECT ch.proposal_id AS id,ch.kind,ch.previous_cents AS previousCents,ch.total_cents AS totalCents,ch.agreed_on AS agreedOn,ch.agreed_by AS agreedBy,ch.reason
 FROM p_agreement_changes ch JOIN p_proposals p ON p.id=ch.proposal_id AND p.revision=ch.revision`

/** One signed agreement as the client should see it now. Undefined when it is not signed or has no price. The reason stays with the firm. */
export async function agreementPosition(db: D1Database, id: string) {
 const [money, changes] = await db.batch([
  agreementStatement(db, { sql: '1=1', values: [] }, id),
  db.prepare(history + ' WHERE ch.proposal_id=? ORDER BY ch.sequence').bind(id),
 ])
 const agreement = agreementEvidence(money).get(id)
 if (!agreement) return
 const { totalCents, currency, outstandingCents, overpaidCents, creditedCents = 0 } = settlement(agreement), currentTotalCents = agreement.change?.totalCents ?? totalCents
 // A credit is not money received, so it is never shown as paid.
 return { currency, signedTotalCents: totalCents, currentTotalCents, paidCents: currentTotalCents - creditedCents - outstandingCents + overpaidCents, ...(creditedCents ? { creditedCents } : {}), remainingCents: outstandingCents, owedBackCents: overpaidCents,
  changes: (changes.results as RecordedChange[]).map(({ kind, previousCents, totalCents, agreedOn, agreedBy }) => ({ kind, previousCents, totalCents, agreedOn, agreedBy })) }
}

/** Every recorded change on these agreements, for the firm. */
export async function agreementChanges(db: D1Database, ids: string[]): Promise<(id: string) => (RecordedChange & { reason: string })[]> {
 const { results } = await db.prepare(history + ' WHERE ch.proposal_id IN (SELECT value FROM json_each(?)) ORDER BY ch.proposal_id,ch.sequence').bind(JSON.stringify(ids)).all<any>()
 const rowsFor = groupRows(results, 'id')
 return id => rowsFor(id).map(({ id: _agreement, ...change }: any) => change)
}
