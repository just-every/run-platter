import { Buffer } from 'node:buffer'
import { assertNoCredentials, CredentialError } from '../../modules/import-kit/src/provenance/credentials.ts'
import { canonicalJson, sha256, type Diagnostic, type SourceBundle } from '../../modules/import-kit/src/d1/index.ts'
import { parseBusinessCsv } from './business-csv.ts'
import { documentNamespace, type UploadedDocument } from './document-source.ts'
import { fail } from './errors.ts'
import { offerTotals } from './offer-totals'
import { qwilrChanged, qwilrOffer, type EarlierPage } from './qwilr-offer'

export const qwilrPageDisposition = 'retained-qwilr-page'
const statuses = new Set(['Draft', 'Configure', 'Live', 'Disabled', 'Accepted', 'Declined'])
// Qwilr sharing and download links can grant access through their path alone.
const accessColumns = new Set(['public/shareable url', 'collaborator url', 'pdf download url', 'audit pdf url'])

function isUtcDate(value: string) {
  const date = new Date(value)
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) && Number.isFinite(date.getTime())
    && date.toISOString().replace('.000Z', 'Z') === value
}

export async function qwilrPagesExport(files: UploadedDocument[], moveinId: string, ownerId: string,
  findEarlier: (pageIds: string[]) => Promise<Map<string, EarlierPage>>) {
  const [file] = files
  if (files.length !== 1 || !/\.csv$/i.test(file.filename)) {
    fail('invalid_qwilr_export', 400, 'Upload one Qwilr Pages CSV from Analytics → Export data.')
  }
  let csv: string
  try { csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.bytes) }
  catch { fail('invalid_qwilr_export', 400, 'Upload the original Qwilr Pages CSV in UTF-8.') }
  const { headers, rows } = parseBusinessCsv(csv, ',')
  const columns = headers.map(header => header.trim().toLowerCase())
  if (new Set(columns).size !== columns.length || ['page id', 'page name', 'status', 'created date'].some(name => !columns.includes(name))) {
    fail('invalid_qwilr_headers', 400, 'The Qwilr Pages CSV needs Page ID, Page name, Status and Created date headers. Choose Pages in Qwilr’s data export.')
  }

  const artifact = `uploads/${file.sha256}/${file.filename}`
  const issues: Diagnostic[] = []
  const warn = (row: number, code: string, message: string) =>
    issues.push({ severity: 'warning', code, message, location: { artifact, row } })
  const omittedColumns = new Set<string>()
  const pages = rows.flatMap(({ cells, line }) => {
    const sourceFields: Record<string, string> = Object.create(null)
    const fields: Record<string, string> = Object.create(null)
    headers.forEach((header, index) => {
      const column = columns[index], value = cells[index]
      if (accessColumns.has(column) && value.trim()) {
        omittedColumns.add(header)
        return
      }
      try {
        assertNoCredentials(header)
        assertNoCredentials({ [header]: value })
      } catch (error) {
        if (!(error instanceof CredentialError || error instanceof TypeError)) throw error
        omittedColumns.add('Column ' + (index + 1))
        warn(line, 'qwilr_credentials', 'Omitted a value in column ' + (index + 1) + ' that could carry access credentials.')
        return
      }
      sourceFields[header] = fields[column] = value
    })
    const pageId = fields['page id']?.trim(), title = fields['page name'], date = fields['created date'], status = fields.status
    if (!pageId || pageId.length > 200 || /[\u0000-\u001f\u007f]/.test(pageId) || !title?.trim() || !date || !isUtcDate(date) || !statuses.has(status)) {
      warn(line, 'qwilr_invalid_page', 'Skipped this row. It needs a valid Page ID, Page name, Status and UTC Created date.')
      return []
    }
    const id = 'qwilr_' + sha256(canonicalJson([ownerId, pageId]))
    return [{
      id, line, rowHash: sha256(canonicalJson(cells)),
      pageId, title, date, status,
      folder: fields.folder ?? '', currency: fields.currency ?? '', pageValue: fields['page value'] ?? '',
      manualPageValue: fields['manual page value'] ?? '', acceptanceStatus: fields['acceptance status'] ?? '',
      acceptedTotal: fields['accepted total'] ?? '', sourceFields,
    }]
  })

  const firstById = new Map<string, typeof pages[number]>()
  const conflicts = new Set<string>()
  for (const page of pages) {
    const first = firstById.get(page.id)
    if (!first) firstById.set(page.id, page)
    else if (page.rowHash !== first.rowHash) conflicts.add(page.id)
  }
  const earlier = await findEarlier([...firstById.values()].map(page => page.pageId))
  const documents = pages.flatMap(({ rowHash, line, ...page }) => {
    if (conflicts.has(page.id)) warn(line, 'qwilr_conflicting_page', 'Skipped this row. Multiple rows disagree for this Page ID.')
    else {
      const before = earlier.get(page.pageId)
      if (before && !qwilrChanged(before, page)) warn(line, 'qwilr_existing_page', 'Skipped this row. This Page ID is already in your import history and nothing about the offer changed.')
      else if (firstById.get(page.id)!.line !== line) warn(line, 'qwilr_repeated_page', 'Skipped this duplicate Page ID.')
      else {
        // The page's first row keeps its id. A later export adds a row beside it, so undo brings the earlier status back.
        const later = before ? before.later + 1 : 0, id = later ? 'qwilr_' + sha256(canonicalJson([ownerId, page.pageId, later, rowHash])) : page.id
        return [{ ...page, id, line, moveinId, provider: 'qwilr', disposition: qwilrPageDisposition,
          ...(before ? { previousStatus: before.status, later } : {}), ...qwilrOffer(page, id, later) }]
      }
    }
    return []
  })
  issues.sort((a, b) => a.location!.row! - b.location!.row!)
  const source: SourceBundle = {
    artifacts: [{
      name: artifact, sha256: file.sha256, size: file.bytes.length,
      original: omittedColumns.size ? { status: 'unavailable', reason: 'credentials-removed' }
        : { status: 'available', base64: Buffer.from(file.bytes).toString('base64') },
    }],
    diagnostics: issues,
    records: documents.map(value => {
      const payload = { value }
      return {
        namespace: documentNamespace, kind: 'documents', sourceId: value.id, payload,
        payloadHash: sha256(canonicalJson(payload)), artifactHash: file.sha256,
        location: { artifact, row: value.line },
      }
    }),
  }
  const report = { provider: 'qwilr' as const, totals: offerTotals(documents.flatMap(page => page.offer ?? [])), totalRows: rows.length, retainedPages: documents.length, changedPages: documents.filter(page => 'previousStatus' in page).length, omittedColumns: [...omittedColumns], issues }
  return { source, documents, report, canApply: documents.length > 0 }
}
