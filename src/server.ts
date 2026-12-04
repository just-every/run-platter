import { runCompletionMail } from './platter/mail'
import { runArchives } from './platter/archiving/jobs'
import { runWebhooks } from './platter/api/webhooks'
import { purgeTracking } from './platter/tracking'
import { runSms } from './platter/sms'
import { runNotifications } from './platter/notifications/scheduled'
import firstRun from './first-run.json'
import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
import { applyFirstRun, companyWelcome } from './platter/first-run'
import { applyFirstProposal } from './platter/first-proposal'
import { withDemo } from '@runeditrun/rer/internal/modules/demo/index.mjs'
import { platterResponse } from './platter/http'
import { runReminders } from './platter/reminders'
import { runExpiry } from './platter/expiry'
import { runDueReports } from './platter/reports/schedules'
import { seedDemo } from './demo'
import { rejectedResponse } from './base/rejected-response'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { dispatch } from './base/dispatch'
import { staticAssetResponse } from './base/static-assets'
import { deploymentHealth } from './base/deployment-health'
import { lobbyResponse } from './base/lobby'
import { baseOwnerClaim, setupStateResponse } from './base/setup-state'
import { authResponse, runtimeBindings, type Bindings } from './auth.server'
import { identity } from './identity'
import { agentResponse } from './platter/agent/index'

const api = new Hono<{ Bindings: Bindings }>()
api.get('/health', (context) => context.json({ status: 'ok', ...deploymentHealth(context.env) }))

// Start documents keep their own cache policy and add no-transform, so no proxy
// rewrites the HTML React hydrates (Cloudflare's email address obfuscation
// honours it; src/base/hydration/README.md).
function noTransform(response: Response): Response {
  const headers = new Headers(response.headers), policy = headers.get('cache-control')
  headers.set('cache-control', policy ? `${policy}, no-transform` : 'no-transform')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const worker = {
  async fetch(request: Request, env: Bindings, execution: ExecutionContext) {
    const asset = await staticAssetResponse(request, env)
    if (asset) return asset
    const agent = await agentResponse(request, runtimeBindings(env))
    if (agent) return agent
    const auth = await authResponse(request, env)
    if (auth) return auth
    const platter = await platterResponse(request, env)
    if (platter) return platter
    // The installed variant: the Lobby at / and the public claim state it reads.
    // Local dev serves the saved origin's data at its own port (RER_DEV_ORIGIN).
    const state = await setupStateResponse(request, runtimeBindings(env))
    if (state) return state
    if (env.RER_DEMO !== '1') {
      const welcome = await companyWelcome(request, runtimeBindings(env))
      if (welcome) return welcome
    }
    const lobby = await lobbyResponse(request, runtimeBindings(env), identity)
    if (lobby) return lobby
    return rejectedResponse(request, await dispatch(request, () => api.fetch(request, env, execution), async () => noTransform(await start.fetch(request))))
  },
  // REPORT-006 scheduled report email, built as of the trigger's own time.
  async scheduled(controller: ScheduledController, env: Bindings) {
    await purgeTracking(env.DB,controller.scheduledTime)
    await runExpiry(runtimeBindings(env), controller.scheduledTime)
    await runReminders(runtimeBindings(env), controller.scheduledTime)
    await runSms(runtimeBindings(env))
    await runDueReports(runtimeBindings(env), controller.scheduledTime)
    await runNotifications(runtimeBindings(env))
    await runWebhooks(runtimeBindings(env),controller.scheduledTime)
    await runArchives(runtimeBindings(env))
    await runCompletionMail(runtimeBindings(env))
  },
} satisfies ExportedHandler<Bindings>

const content = (firstRun as { content?: FirstRunContent }).content
const initialized = withFirstRun<Bindings, typeof worker>(worker, { content, apply: applyFirstRun })
// Record private draft writes through the first-run door without adding client
// details to its content marker. There is no HTTP route for this receipt.
const firstProposal = withFirstRun<Bindings, {fetch: (request: Request, env: Bindings) => Promise<void>}>({
  async fetch() {},
}, { content: { firstProposal: true }, apply: applyFirstProposal })

let ownerClaimed = false
async function readyWorker(env: Bindings, request?: Request) {
  // Setup probes health before native bootstrap. Wait for that claim before
  // recording the first-run receipt or writing rows that reference the owner.
  if ((!content && !env.FIRST_PROPOSAL) || env.RER_DEMO === '1') return worker
  ownerClaimed ||= await baseOwnerClaim(env.DB)
  if (ownerClaimed && request && env.FIRST_PROPOSAL) await firstProposal.fetch(request, env)
  return ownerClaimed ? initialized : worker
}

export default withDemo<Bindings, ExportedHandler<Bindings>>({
  async fetch(request, env, execution) {
    const handler = await readyWorker(env, request)
    const wasClaimed = ownerClaimed
    const response = await handler.fetch(request, env, execution)
    // A fresh setup stops its temporary Worker as soon as bootstrap returns.
    // Finish the company writes on that request, after native auth claims the owner.
    if (!wasClaimed && env.RER_DEMO !== '1' && request.method === 'POST' && response.status < 400
      && ['/auth/bootstrap', '/auth/owner-claim'].includes(new URL(request.url).pathname)) {
      if (content) await applyFirstRun(env, content)
      if (env.FIRST_PROPOSAL && await baseOwnerClaim(env.DB)) await firstProposal.fetch(request, env)
    }
    return response
  },
  async scheduled(controller, env) {
    await (await readyWorker(env)).scheduled(controller, env)
  },
}, { seed: seedDemo })
