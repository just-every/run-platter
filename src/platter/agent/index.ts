import surface from '../../../agent-surface.json'
import { createAgentDoor, CORE_CAPABILITIES, operatorAuthPeople, type Trust } from '../../base/modules/agent-door/index.ts'
import { createBusinessSettings } from '../../base/modules/business-settings/index.ts'
import { authConfig, operatorAuth, type Bindings } from '../../auth.server'
import { identity } from '../../identity'
import { principal } from '../credentials'
import { tools } from './tools'

const scope = 'proposals:read'
const exposedPaths = new Set([
  '/mcp', '/agents', '/api/rer/agent-policy', '/api/rer/agent-decisions',
  '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp',
])

function trust(env: Bindings): Trust | null {
  const { RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: publicKeys, RER_OWNER_CLAIM_APP_ORIGIN: appOrigin } = env
  if (!issuer && !installationId && !publicKeys && !appOrigin) return null
  if (!issuer || !installationId || !publicKeys) throw new Error('Incomplete agent door trust')
  return { issuer, installationId, publicKeys: JSON.parse(publicKeys), appOrigin: appOrigin ?? env.AUTH_ORIGIN }
}

function people(env: Bindings) {
  const native = operatorAuthPeople({
    db: env.DB,
    allowList: authConfig(env).allowList,
    session: request => operatorAuth(env).getSession(request),
  })
  async function admitted(person: Awaited<ReturnType<typeof native.person>>) {
    if (!person?.active || !['owner', 'admin', 'member'].includes(person.role)) return null
    const pending = await env.DB.prepare("SELECT 1 FROM p_member_invitations WHERE email=? AND status='pending'").bind(person.email).first()
    return pending ? null : person
  }
  return {
    ...native,
    person: async (id: string) => admitted(await native.person(id)),
    sponsor: async (claims: { sub: string }) => admitted(await native.sponsor(claims)),
    session: async (request: Request) => admitted(await native.session(request)),
  }
}

export async function agentResponse(request: Request, env: Bindings) {
  const { pathname } = new URL(request.url)
  if (pathname === '/api/rer/business-settings') {
    return createBusinessSettings({
      db: env.DB, trust: env.RER_BUSINESS_TRUST, business: { settings: 1, values: ['display_name'] },
      team: operatorAuth(env).businessTeam,
    }).handle(request)
  }
  if (!exposedPaths.has(pathname) && !pathname.startsWith('/agents/')) return null
  const door = createAgentDoor({
    seed: surface.seed, name: identity.deployment, specialist: surface.specialist,
    db: env.DB, origin: env.AUTH_ORIGIN, trust: trust(env),
    capabilities: CORE_CAPABILITIES, people: people(env), tools,
    async localCredentials(request) {
      const actor = await principal(request, env, true)
      if (!actor.keyId) return null
      const key = await env.DB.prepare('SELECT label FROM p_agent_keys WHERE id=?').bind(actor.keyId).first<{ label: string }>()
      if (!key) return null
      return { sponsor: { id: actor.id }, agent: { id: actor.keyId, name: key.label }, scopes: [scope], clientId: 'platter-key:' + actor.keyId }
    },
    async currentScopes(actor) {
      if (actor.source !== 'local') return actor.scopes
      const key = await env.DB.prepare(`SELECT 1 FROM p_agent_keys k JOIN oa_operators o ON o.id=k.owner_id
        WHERE k.id=? AND k.owner_id=? AND k.revoked_at IS NULL AND k.expires_at>?
          AND o.status='active' AND o.role='owner' AND o.version=k.owner_version
          AND NOT EXISTS(SELECT 1 FROM p_rest_keys WHERE key_id=k.id)`)
        .bind(actor.agent.id, actor.person.id, Date.now()).first()
      return key ? [scope] : []
    },
  })
  return door.handle(request)
}
