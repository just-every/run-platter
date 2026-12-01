import { fail, need, text } from '../model'

export const vectorConnectionId = 'workspace:vector'
export const vectorTimeout = 10_000

export function vectorHeaders(devKey?: string) {
 return { accept: 'application/json', ...(devKey ? { 'x-rer-dev-key': devKey } : {}) }
}

export async function vectorDestination(input: Record<string, unknown>, token: string, local: boolean) {
 const address = text(input.origin, 'the Vector installation address', 500)
 let url: URL
 try { url = new URL(address) } catch { return fail('Enter the Vector installation origin') }
 const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
 need((url.protocol === 'https:' || local && loopback && url.protocol === 'http:')
  && (!loopback || local) && !url.username && !url.password
  && url.pathname === '/' && !url.search && !url.hash, 'Use the Vector HTTPS origin or a local loopback origin in development')
 const teamId = text(input.teamId, 'the Vector team ID', 80)
 const devKey = input.devKey ? text(input.devKey, 'the local Vector development key', 8192) : undefined
 need(!devKey || local && loopback && !/[\r\n\0]/.test(devKey), 'Use the development key only with a local Vector installation')
 const metadata = await fetch(url.origin + '/api/v1/metadata', {
  headers: { ...vectorHeaders(devKey), authorization: 'Bearer ' + token },
  redirect: 'manual', signal: AbortSignal.timeout(vectorTimeout),
 }).then(response => response.ok ? response.json() : null).catch(() => null) as {
  viewer?: { id: string; role: string }
  teams?: { id: string; archivedAt: number | null; canRead: boolean }[]
 } | null
 const viewer = metadata?.viewer
 need(viewer && typeof viewer.id === 'string' && ['owner', 'admin', 'member'].includes(viewer.role),
  'Vector could not verify a project-creating member. Check the origin, token and metadata:read scope')
 need(Array.isArray(metadata?.teams) && metadata.teams.some(team => team?.id === teamId && team.archivedAt === null && team.canRead),
  'Choose an active Vector team visible to the token issuer')
 return { instanceOrigin: url.origin, teamId, leadOperatorId: viewer.id, ...(devKey ? { devKey } : {}) }
}
