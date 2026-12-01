import { rmSync } from 'node:fs'
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unstable_splitSqlQuery } from 'wrangler'

export async function applyMigrations(db, through) {
 const files = (await readdir('migrations/core'))
  .filter(file => file.endsWith('.sql') && (!through || file <= through))
  .sort()
 for (const file of files) {
  const sql = unstable_splitSqlQuery(await readFile(join('migrations/core', file), 'utf8'))
  await db.batch(sql.map(statement => db.prepare(statement)))
 }
}

// Apply the real migrations once per test process. Copy the closed database
// before any owner, session or business data is created so each test can write
// to its own independent installation.
export function d1Template(open) {
 let prepared
 return async function copyInto(destination) {
  prepared ??= (async () => {
   const root = await mkdtemp(join(tmpdir(), 'platter-d1-template-'))
   try {
    const { db, close } = await open(root)
    try {
     await applyMigrations(db)
    } finally {
     await close()
    }
    process.once('exit', () => rmSync(root, { recursive: true, force: true }))
    return join(root, 'd1')
   } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
   }
  })()
  await cp(await prepared, join(destination, 'd1'), { recursive: true })
 }
}
