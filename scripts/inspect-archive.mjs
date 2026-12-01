import { fileRecords } from '@runeditrun/rer/modules/portability/files'
import archivePolicy from '../src/platter/archive-policy.mjs'

const [path, ...extra] = process.argv.slice(2)
if (!path || extra.length) {
  console.error('Usage: rer run --script scripts/inspect-archive.mjs ARCHIVE')
  process.exitCode = 2
} else {
  try {
    let manifest, closing
    for await (const record of fileRecords(path)) {
      if (record.kind === 'manifest') manifest = record
      if (record.kind === 'closing') closing = record
    }
    if (manifest.product !== archivePolicy.product) {
      console.error('This is a verified RER archive for a different product.')
      process.exitCode = 1
    } else {
      console.log(JSON.stringify({
        product: manifest.product,
        exportedAt: manifest.exportedAt,
        contentHash: closing.contentHash,
        schema: manifest.schema,
        tables: manifest.tables.map(({ name, count }) => ({ name, count })),
        objects: manifest.objects.length,
        payloads: manifest.payloads.length,
        excludedTables: manifest.excludedTables,
        excludedColumns: manifest.excludedColumns,
        requiredConfiguration: manifest.requiredConfiguration,
        migrations: manifest.migrations,
      }, null, 2))
    }
  } catch (error) {
    const allowed = typeof error.code === 'string' && /^[a-zA-Z0-9_]+$/.test(error.code)
    console.error(allowed ? `Could not verify archive (${error.code}).` : 'Could not verify archive.')
    process.exitCode = 1
  }
}
