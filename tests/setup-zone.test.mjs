import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { harness } from './harness.mjs'

test('setup gives a new installation the company time zone and never changes one already in use', async t => {
 const folder = await mkdtemp(join(tmpdir(), 'platter-zone-')), profile = join(folder, 'branding.json')
 t.after(() => rm(folder, { recursive: true, force: true }))
 await writeFile(profile, JSON.stringify({ ...JSON.parse(await readFile('src/branding.json', 'utf8')), timeZone: 'Australia/Brisbane' }))
 const open = async (options = {}) => {
  const h = await harness({ alias: { '#platter-branding': profile }, ...options })
  t.after(() => h.close())
  const finish = () => h.mf.dispatchFetch(h.origin + '/setup', { method: 'POST', headers: { host: new URL(h.origin).host, origin: h.origin, cookie: h.owner, 'content-type': 'application/x-www-form-urlencoded' }, body: 'confirm=yes', redirect: 'manual' })
  return { h, finish, zone: () => h.db.prepare('SELECT time_zone FROM p_installation_settings WHERE singleton=1').first('time_zone') }
 }
 const fresh = await open()
 assert.equal((await fresh.finish()).status, 303)
 assert.equal((await fresh.h.state()).timeZone, 'Australia/Brisbane')

 // The sample studio is in Chicago. The company trying it out is not.
 const sample = await open({ entry: 'tests/demo-worker.ts', auth: { RER_DEMO: '1' } })
 assert.equal((await sample.h.state()).timeZone, 'Australia/Brisbane')

 // Already in use, still on the UTC it began with, and set up again with the new version.
 const used = await open()
 await used.h.db.prepare("INSERT INTO oa_first_run(singleton,completed_by,completed_at) SELECT 1,id,1 FROM oa_operators WHERE role='owner'").run()
 assert.equal((await used.finish()).status, 303)
 assert.equal(await used.zone(), null)
 assert.equal((await used.h.state()).timeZone, 'UTC')

 const chosen = await open()
 await chosen.h.db.prepare("INSERT INTO p_installation_settings(singleton,time_zone) VALUES(1,'Europe/Lisbon')").run()
 assert.equal((await chosen.finish()).status, 303)
 assert.equal(await chosen.zone(), 'Europe/Lisbon')
})
