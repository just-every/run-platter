import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const count = (input, carried) => ({ in: input, carried, reportedNotCarried: input - carried })

export function pandaDocDoor(origin, cookie) {
 const url = new URL('/api/platter/pandadoc-movein', origin)
 if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
  throw Error('Use HTTPS or a loopback Platter origin')
 }
 return async (operation, input) => {
  const response = await fetch(url, {
   method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
   headers: { 'content-type': 'application/json', cookie, origin: url.origin },
   body: JSON.stringify({ operation, input })
  })
  if (!response.ok) {
   const problem = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
   const code = typeof problem?.code==='string' && /^[a-z][a-z0-9_]{0,64}$/.test(problem.code) ? ' ('+problem.code+')' : ''
   throw Error(`${operation} failed with HTTP ${response.status}${code}. Review the source and the Platter import journal.`)
  }
  return response.json()
 }
}

export async function loadPandaDocFiles({ documents = [], report, contacts, members, catalog, choices, omitUrlImages }) {
 const files = await Promise.all([...documents, ...(report ? [report] : [])].map(async path => {
  const bytes = await readFile(path)
  return { filename: basename(path), bytes, sha256: sha256(bytes), size: bytes.length }
 }))
 const [contactsJson, membersJson, catalogCsv, selected] = await Promise.all([
  ...[contacts, members, catalog].map(path => path ? readFile(path, 'utf8') : undefined),
  choices ? readFile(choices, 'utf8').then(JSON.parse) : {}
 ])
 return { files, selected,
  ...(contacts || members ? {people:{contacts:contactsJson, members:membersJson}} : {}),
  ...(catalog ? {catalog:{csv:catalogCsv, omitUnfetchedImages:Boolean(omitUrlImages)}} : {})
 }
}

async function finish(first, next, stage) {
 let result = await first()
 for (let i = 0; result.job?.state !== 'completed'; i++) {
  if (i >= 500 || !['queued', 'applying'].includes(result.job?.state)) {
   throw Error(`${stage} halted at ${result.job?.state ?? 'unknown'} (${result.job?.id ?? 'unknown job'})`)
  }
  result = await next()
 }
 return result.job
}

async function reviewDocuments(call, source, stage) {
 const manifest = source.files.map(({filename, sha256, size}) => ({filename, sha256, size}))
  .sort((a, b) => a.sha256.localeCompare(b.sha256) || a.filename.localeCompare(b.filename))
 if (new Set(manifest.map(file => file.sha256)).size !== manifest.length) {
  throw Error('Identical input files were listed more than once. Supply one copy of each file.')
 }
 const { id } = await call('documents.create', { replayKey: sha256(JSON.stringify(manifest)), label: 'PandaDoc document move-in' })
 const current = await call('documents.status', { id })
 let documents = current
 let documentInput
 if (!current.fingerprint) {
  for (const { bytes, ...file } of source.files) {
   const upload = await call('documents.upload-start', { id, ...file })
   for (let position = upload.received; position < bytes.length;) {
    const chunk = bytes.subarray(position, position + 48_000)
    const progress = await call('documents.upload-chunk', { id, sha256: file.sha256, position, base64: chunk.toString('base64') })
    if (progress.received <= position) throw Error('Upload failed to advance')
    position = progress.received
   }
   if (!upload.complete) await call('documents.upload-finish', { id, sha256: file.sha256 })
  }
  stage('uploaded')
  const choices = { ...source.selected }
  documents = await call('documents.preview', { id, choices })
  for (const row of documents.report.rows) {
   if ((row.requiresChoice || row.candidates.length > 1) && !Object.hasOwn(choices, row.id)) choices[row.id] = 'unmapped'
  }
  if (Object.keys(choices).length !== Object.keys(source.selected).length) documents = await call('documents.preview', { id, choices })
  documentInput = { id, fingerprint: documents.fingerprint, choices }
 } else {
  for (const [row, value] of Object.entries(source.selected)) {
   if (value !== current.choices[row]) throw Error('This file set already has different reviewed matches')
  }
  documentInput = { id, fingerprint: current.fingerprint, choices: current.choices }
 }
 return { id, current, documents, documentInput }
}

export async function moveInPandaDoc(call, source, { apply = false, log = () => {} } = {}) {
 const start = performance.now(), timeline = {}
 const stage = name => { timeline[name] = Math.round(performance.now() - start); log(name, timeline[name]) }
 if (!source.files.length && !source.people && !source.catalog) throw Error('Supply at least one PandaDoc export')
 const move = source.files.length ? await reviewDocuments(call, source, stage) : undefined
 const people = source.people && await call('people.preview', source.people)
 const catalog = source.catalog && await call('catalog.preview', source.catalog)
 stage('previewed')
 const imageFindings = (catalog?.catalog ?? []).flatMap(row =>
  row.images.map((image, index) => ({
   entity:'catalogImages', id:row.id+':image:'+(index+1), urlHash:sha256(image.url),
   reason:'external_image_bytes_not_in_csv'
  })))
 const counts = {
  ...move?.documents.report.counts, ...people?.counts,
  ...(catalog ? {catalog:count(catalog.report.sourceRows, catalog.canApply ? catalog.report.catalog : 0),
   catalogImages:count(imageFindings.length, 0)} : {})
 }
 const findings = [...(move?.documents.report.findings ?? []), ...(people?.findings ?? []), ...imageFindings]
 if (catalog) {
  if (!catalog.canApply) for (const row of catalog.catalog) findings.push({
   entity:'catalog', id:row.id, reason:'batch_blocked_by_catalog_diagnostics'
  })
 }
 const canApply = move?.documents.canApply !== false && catalog?.canApply !== false
 if (!canApply) {
  const existing = move?.documents.existing ?? []
  for (const id of existing) findings.push({entity:'pdfs', id, reason:'already_retained_in_another_move_in'})
  // A blocked run writes nothing, even for other stages with a valid plan.
  for (const [entity, values] of Object.entries(counts)) {
   const held = values.carried - (entity==='pdfs' ? existing.length : 0)
   if (held) findings.push({entity, quantity:held, reason:'batch_blocked_before_apply'})
   counts[entity] = count(values.in, 0)
  }
 } else if (apply) {
  if (move) {
   if (move.current.job?.state !== 'completed') {
    await finish(() => call('documents.apply', move.documentInput),
     () => call('documents.continue', {id:move.id}), 'Document move-in')
   }
   stage('documentsComplete')
  }
  if (people) {
   if (!people.alreadyApplied) await call('people.apply', { ...source.people, fingerprint: people.fingerprint })
   stage('peopleComplete')
  }
  if (catalog) {
   const input = { ...source.catalog, fingerprint: catalog.fingerprint }
   await finish(() => call('catalog.apply', input), () => call('catalog.apply', input), 'Catalog move-in')
   stage('catalogComplete')
  }
 }
 const catalogDiagnostics = (catalog?.diagnostics ?? []).filter(d => d.severity === 'error')
  .map(d => ({ reason: d.code, row: d.location?.row, id: d.sourceId }))
 return { id:move?.id, mode:!canApply ? 'blocked' : apply ? 'applied' : 'preview', canApply, counts, findings,
  catalogDiagnostics, notes:move?.documents.report.notes ?? [], timeline }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
 try {
  const { values: args } = parseArgs({ options: {
   origin: { type: 'string' }, 'cookie-file': { type: 'string' },
   documents: { type: 'string', multiple: true }, report: { type: 'string' },
   contacts: { type: 'string' }, members: { type: 'string' }, catalog: { type: 'string' },
   choices: { type: 'string' }, apply: { type: 'boolean' }, 'omit-url-images': { type: 'boolean' }
  } })
  for (const key of ['origin','cookie-file']) {
   if (!args[key]) throw Error(`Supply --${key}`)
  }
  if ((await stat(args['cookie-file'])).mode & 0o077) throw Error('The owner session file must be private (mode 0600)')
  const cookie = (await readFile(args['cookie-file'], 'utf8')).trim()
  const source = await loadPandaDocFiles({ ...args, omitUrlImages: args['omit-url-images'] })
  const receipt = await moveInPandaDoc(pandaDocDoor(args.origin, cookie), source, {
   apply: args.apply, log: (stage, ms) => process.stderr.write(`${stage} ${ms} ms\n`)
  })
  process.stdout.write(JSON.stringify(receipt, null, 2) + '\n')
  if (!receipt.canApply) process.exitCode = 2
 } catch (error) {
  process.stderr.write(error.message + '\n')
  process.exitCode = 1
 }
}
