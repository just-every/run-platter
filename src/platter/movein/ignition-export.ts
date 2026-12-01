import { Buffer } from 'node:buffer'
import {
  applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, sha256,
  type D1ImportContext, type Diagnostic, type ImportMapping, type SourceBundle,
} from '../../modules/import-kit/src/d1/index.ts'
import { assertNoCredentials } from '../../modules/import-kit/src/provenance/identity.ts'
import { parseBusinessCsv } from './business-csv'
import { documentNamespace, type UploadedDocument } from './document-source'
import { fail } from './errors'

const requiredHeaders = [
  'Proposal Reference', 'Proposal Name', 'Proposal State', 'Client ID',
  'Client Name', 'Proposal Created At', 'Minimum Value (total)', 'Proposal Slug',
]
const clientLink = 'Client Proposal View Link'

export type IgnitionProposal = {
  id: string
  provider: 'ignition'
  disposition: 'retained-proposal-history'
  moveinId: string
  sha256: string
  sourceLine: number
  title: string
  reference: string
  status: string
  clientName: string
  clientId: string
  createdAt: string
  lastSentAt: string
  acceptedAt: string
  effectiveStartDate: string
  renewalDate: string
  minimumValue: string
  sourceFields: Record<string, string>
}

export type IgnitionReport = {
  totalRows: number
  retainedProposals: number
  originalWithheld?: boolean
  diagnostics: Diagnostic[]
}

async function ignitionProposalExport(db: D1Database, uploads: UploadedDocument[], moveinId: string, ownerId: string) {
  const [upload] = uploads
  if (uploads.length !== 1 || !/\.csv$/i.test(upload.filename)) {
    fail('invalid_ignition_export', 400, 'Upload one Ignition Proposals CSV per move-in.')
  }
  let csv: string
  try {
    csv = new TextDecoder('utf-8', { fatal: true }).decode(upload.bytes)
  } catch {
    fail('invalid_ignition_export', 400, 'Upload the original UTF-8 CSV downloaded from Ignition.')
  }
  const { headers, rows } = parseBusinessCsv(csv, ',')
  const missing = requiredHeaders.filter(header => !headers.includes(header))
  if (headers.includes('Service Name') || missing.length) {
    fail('invalid_ignition_export', 400, 'In Ignition, choose Proposals → Export → Proposals (one row per proposal).'
      + (missing.length ? ' Missing columns: ' + missing.join(', ') + '.' : ''))
  }

  const artifact = 'uploads/' + upload.sha256 + '/' + upload.filename
  const diagnostics: Diagnostic[] = []
  const note = (line: number, code: string, message: string) => {
    diagnostics.push({ severity: 'warning', code, message, location: { artifact, row: line } })
  }
  const groups = new Map<string, IgnitionProposal[]>()
  let withholdOriginal = false
  for (const { cells, line } of rows) {
    const sourceFields = Object.fromEntries(headers.map((header, index) => [header, cells[index]]))
    if (sourceFields[clientLink]?.trim()) {
      withholdOriginal = true
      note(line, 'client_proposal_link_omitted', 'Client Proposal View Link was omitted because it can grant access to the proposal in Ignition.')
    }
    delete sourceFields[clientLink]
    try {
      assertNoCredentials(sourceFields)
    } catch {
      fail('invalid_ignition_export', 400, 'Line ' + line + ' contains credential data. Download the Proposals CSV directly from Ignition.')
    }
    const slug = sourceFields['Proposal Slug'].trim()
    const reference = sourceFields['Proposal Reference'].trim()
    const status = sourceFields['Proposal State'].trim()
    if (!slug || !reference || !status) {
      note(line, 'missing_proposal_identity', 'Proposal Slug, Proposal Reference and Proposal State are required. Row skipped.')
      continue
    }
    const id = 'ignition_' + sha256(canonicalJson([ownerId, slug]))
    const value: IgnitionProposal = {
      id, provider: 'ignition', disposition: 'retained-proposal-history', moveinId,
      sha256: upload.sha256, sourceLine: line, reference, status,
      title: sourceFields['Proposal Name'].trim() || reference,
      clientName: sourceFields['Client Name'],
      clientId: sourceFields['Client ID'],
      createdAt: sourceFields['Proposal Created At'],
      lastSentAt: sourceFields['Proposal Last Sent At'] ?? '',
      acceptedAt: sourceFields['Proposal Accepted At'] ?? '',
      effectiveStartDate: sourceFields['Effective Start Date'] ?? '',
      renewalDate: sourceFields['Renewal Date'] ?? '',
      minimumValue: sourceFields['Minimum Value (total)'],
      sourceFields,
    }
    const group = groups.get(id)
    if (group) group.push(value)
    else groups.set(id, [value])
  }

  const { results } = await db.prepare(`
    SELECT d.id FROM p_imported_documents d
    JOIN p_document_moveins m ON m.id=json_extract(d.data_json,'$.moveinId')
    WHERE m.owner_id=? AND m.id<>? AND d.id IN (SELECT value FROM json_each(?))
  `).bind(ownerId, moveinId, JSON.stringify([...groups.keys()])).all<{ id: string }>()
  const retained = new Set(results.map(row => row.id))
  const documents: IgnitionProposal[] = []
  for (const [id, group] of groups) {
    const [first, ...duplicates] = group
    if (retained.has(id)) {
      for (const row of group) note(row.sourceLine, 'proposal_already_retained', 'This proposal is already in your import history. Row skipped.')
      continue
    }
    const fields = canonicalJson(first.sourceFields)
    if (duplicates.some(row => canonicalJson(row.sourceFields) !== fields)) {
      for (const row of group) note(row.sourceLine, 'conflicting_proposal_slug', 'Rows with this Proposal Slug disagree. Row skipped.')
      continue
    }
    documents.push(first)
    for (const row of duplicates) note(row.sourceLine, 'repeated_proposal_row', 'Identical proposal row already present in this file. Row skipped.')
  }

  diagnostics.sort((a, b) => a.location!.row! - b.location!.row!)
  const source: SourceBundle = {
    artifacts: [{
      name: artifact, sha256: upload.sha256, size: upload.bytes.length,
      original: withholdOriginal
        ? { status: 'unavailable', reason: 'credentials-removed' }
        : { status: 'available', base64: Buffer.from(upload.bytes).toString('base64') },
    }],
    records: documents.map(value => {
      const payload = { value }
      return {
        namespace: documentNamespace, kind: 'documents', sourceId: value.id,
        payload, payloadHash: sha256(canonicalJson(payload)), artifactHash: upload.sha256,
        location: { artifact, row: value.sourceLine },
      }
    }),
    diagnostics,
  }
  const report: IgnitionReport = {
    totalRows: rows.length, retainedProposals: documents.length, diagnostics,
    ...(withholdOriginal ? { originalWithheld: true } : {}),
  }
  return { source, documents, report, canApply: documents.length > 0 }
}

const otherActiveIgnition = `FROM p_document_moveins m LEFT JOIN ik_jobs j ON j.id=m.job_id
  WHERE m.owner_id=? AND m.id<>? AND m.source_kind='ignition' AND m.fingerprint IS NOT NULL
  AND (j.state IS NULL OR j.state NOT IN ('completed','undone'))`

type IgnitionMove = {
  id: string
  owner_id: string
  fingerprint: string | null
  job_id: string | null
  report_json: string
}

export async function reviewIgnitionImport(
  db: D1Database, move: IgnitionMove, preview: boolean, fingerprint: unknown,
  uploads: () => Promise<UploadedDocument[]>, mapping: ImportMapping, kit: D1ImportContext,
) {
  const { id, owner_id: owner } = move
  const reviewMismatch = () => fail('review_fingerprint_mismatch', 409, 'Preview the exact Ignition CSV again before applying.')
  if (move.fingerprint) {
    if (preview || fingerprint !== move.fingerprint) reviewMismatch()
    if (move.job_id) return { id, job: await applyD1ImportBatches(move.job_id, kit), report: JSON.parse(move.report_json) }
  }
  if (!preview && await db.prepare('SELECT 1 ' + otherActiveIgnition).bind(owner, id).first()) {
    fail('import_conflict', 409, 'Finish the other Ignition move-in, then preview this export again.')
  }

  const { source, ...prepared } = await ignitionProposalExport(db, await uploads(), id, owner)
  const plan = await planD1Import(source, mapping, kit)
  if (preview) return { id, kind: 'Ignition proposals', fingerprint: plan.fingerprint, ...prepared }
  if (fingerprint !== plan.fingerprint) reviewMismatch()
  if (!prepared.canApply) fail('document_import_needs_review', 409, 'There are no new Ignition proposals to retain. Review the skipped rows.')

  // Check the reviewed IDs and reserve this owner's move-in in the same transaction.
  await db.batch([
    db.prepare(`INSERT INTO ik_d1_assertions(ok) SELECT
      EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND role='owner' AND status='active')
      AND EXISTS(SELECT 1 FROM p_document_moveins WHERE id=? AND owner_id=? AND (fingerprint IS NULL OR fingerprint=?))
      AND NOT EXISTS(SELECT 1 ${otherActiveIgnition})
      AND NOT EXISTS(SELECT 1 FROM p_imported_documents WHERE id IN (SELECT value FROM json_each(?)))`)
      .bind(owner, id, owner, plan.fingerprint, owner, id, JSON.stringify(prepared.documents.map(document => document.id))),
    db.prepare('UPDATE p_document_moveins SET fingerprint=?,report_json=? WHERE id=?')
      .bind(plan.fingerprint, canonicalJson(prepared.report), id),
  ])
  const job = await createD1ImportJob(plan, { ...kit, reviewedFingerprint: plan.fingerprint, operationKey: id })
  await db.batch([
    db.prepare('UPDATE p_document_moveins SET job_id=? WHERE id=? AND fingerprint=?').bind(job.id, id, plan.fingerprint),
    db.prepare('DELETE FROM p_document_upload_chunks WHERE movein_id=?').bind(id),
  ])
  return { id, job: await applyD1ImportBatches(job.id, kit), report: prepared.report }
}
