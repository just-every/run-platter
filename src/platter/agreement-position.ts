import type { ChangeKind } from './agreement-change-model'
import { changedSplit, isCompanyTax, type TaxSplit } from './company-tax'
import { groupRows } from './proposal-rows'
import { agreementEvidence, agreementStatement, settlement } from './reports/recorded-revenue'

/** `tax` is the VAT or GST inside the new total. It is absent where a changed amount mixes two rates. */
export type RecordedChange = { kind: ChangeKind; previousCents: number; totalCents: number; tax?: { name: string; netCents: number; taxCents: number }; agreedOn: string; agreedBy: string }

const history = `SELECT ch.proposal_id AS id,ch.kind,ch.previous_cents AS previousCents,ch.total_cents AS totalCents,ch.agreed_on AS agreedOn,ch.agreed_by AS agreedBy,ch.reason,
 ch.amounts,a.snapshot,a.deposit_cents AS depositCents,a.total_cents AS signedCents
 FROM p_agreement_changes ch JOIN p_proposals p ON p.id=ch.proposal_id AND p.revision=ch.revision JOIN p_acceptances a ON a.proposal_id=ch.proposal_id AND a.revision=ch.revision`

/** The signed split of every amount, carried to what is owed on it now. */
function taxNow({ snapshot, depositCents, signedCents, amounts }: any) {
 const frozen = JSON.parse(snapshot), tax = frozen.selection?.tax, now: number[] = JSON.parse(amounts)
 if (!isCompanyTax(tax) || tax.charge === 'none') return
 const own = tax as any, signed: [number, TaxSplit | undefined][] = frozen.paymentSchedule?.rows.map((row: any) => [row.amountCents, row.tax]) ?? [[depositCents, own.deposit], [signedCents - depositCents, own.balance]]
 let netCents = 0, taxCents = 0
 for (const [index, [cents, split]] of signed.entries()) {
  if (!cents) continue
  const changed = split && changedSplit(split, cents, now[index])
  if (!changed) return
  netCents += changed.netCents; taxCents += changed.taxCents
 }
 return { name: tax.name, netCents, taxCents }
}
const recorded = (row: any): RecordedChange => {
 const { kind, previousCents, totalCents, agreedOn, agreedBy } = row, tax = taxNow(row)
 return { kind, previousCents, totalCents, ...(tax ? { tax } : {}), agreedOn, agreedBy }
}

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
  changes: changes.results.map(recorded) }
}

/** Every recorded change on these agreements, for the firm. */
export async function agreementChanges(db: D1Database, ids: string[]): Promise<(id: string) => (RecordedChange & { reason: string })[]> {
 const { results } = await db.prepare(history + ' WHERE ch.proposal_id IN (SELECT value FROM json_each(?)) ORDER BY ch.proposal_id,ch.sequence').bind(JSON.stringify(ids)).all<any>()
 const rowsFor = groupRows(results, 'id')
 return id => rowsFor(id).map((row: any) => ({ ...recorded(row), reason: row.reason }))
}
