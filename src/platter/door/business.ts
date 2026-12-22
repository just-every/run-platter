import type { Bindings } from '../../auth.server'
import type { Trust } from '../../modules/agent-door/types'
import { createBusinessSettings } from '../../modules/business-settings/index'

/** Who may sign for the Business this installation belongs to. Set only when it is installed or paired. */
export function businessTrust(env: Bindings): Trust | null {
 const { RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installationId, RER_OWNER_CLAIM_PUBLIC_KEYS: keys } = env
 return issuer && installationId && keys ? { issuer, installationId, appOrigin: env.AUTH_ORIGIN, publicKeys: JSON.parse(keys) } : null
}

/** The values here match `business` in rer-setup.json. */
export function businessSettings(env: Bindings) {
 const trust = businessTrust(env)
 return createBusinessSettings({
  db: env.DB, business: { settings: 1, values: ['display_name', 'timezone'] },
  trust: trust && { v: 1, issuer: trust.issuer, subject: trust.installationId, audience: env.AUTH_ORIGIN, email: env.OWNER_EMAIL, keys: trust.publicKeys },
 })
}
