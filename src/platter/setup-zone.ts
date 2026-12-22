import branding from '#platter-branding'
import { baseFirstRun } from '../base/setup-state'

/** The company's time zone, which setup saves beside its name. */
export const setupZone = (branding as { timeZone?: string }).timeZone

/** A new installation starts in the company's time zone. One that finished first run, or already has a zone, keeps its own. */
export async function withSetupZone(request: Request, db: D1Database, firstRun: () => Promise<Response | null>): Promise<Response | null> {
 const finishing = Boolean(setupZone) && request.method === 'POST' && new URL(request.url).pathname === '/setup' && !await baseFirstRun(db)
 const response = await firstRun()
 if (finishing && await baseFirstRun(db)) await db.prepare('INSERT INTO p_installation_settings(singleton,time_zone) VALUES(1,?) ON CONFLICT(singleton) DO NOTHING').bind(setupZone).run()
 return response
}
