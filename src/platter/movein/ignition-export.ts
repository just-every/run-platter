import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type Diagnostic, type SourceBundle } from '../../modules/import-kit/src/d1/index.ts'
import { assertNoCredentials } from '../../modules/import-kit/src/provenance/identity.ts'
import { parseBusinessCsv } from './business-csv'
import { documentNamespace, type UploadedDocument } from './document-source'
import { fail } from './errors'

const requiredHeaders = [
  'Proposal Reference', 'Proposal Name', 'Proposal State', 'Client ID',
  'Client Name', 'Proposal Created At', 'Minimum Value (total)', 'Proposal Slug',
]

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
  diagnostics: Diagnostic[]
}

export async function ignitionProposalExport(db: D1Database, uploads: UploadedDocument[], moveinId: string, ownerId: string) {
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
  for (const { cells, line } of rows) {
    const sourceFields = Object.fromEntries(headers.map((header, index) => [header, cells[index]]))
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
      original: { status: 'available', base64: Buffer.from(upload.bytes).toString('base64') },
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
  const report: IgnitionReport = { totalRows: rows.length, retainedProposals: documents.length, diagnostics }
  return { source, documents, report, canApply: documents.length > 0 }
}
