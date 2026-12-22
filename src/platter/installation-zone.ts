// The firm's own time zone. Its own module because the public site reaches it through tax, and must not reach mail.
export const installationZone = async (db: D1Database) => (await db.prepare('SELECT time_zone FROM p_installation_settings WHERE singleton=1').first<any>())?.time_zone ?? 'UTC'
