import { runCompletionMail } from './platter/mail'
import { runArchives } from './platter/archiving/jobs'
import { runWebhooks } from './platter/api/webhooks'
import { purgeTracking } from './platter/tracking'
import { runSms } from './platter/sms'
import { watchDeposits } from './platter/collection-watch'
import { runNotifications } from './platter/notifications/scheduled'
import { withDemo } from './modules/demo/index.mjs'
import { platterResponse } from './platter/http'
import { agentDoorResponse } from './platter/door/index'
import { expireReplayCalls } from './modules/agent-door/index.ts'
import { runReminders } from './platter/reminders'
import { runExpiry } from './platter/expiry'
import { collectRefusedStops } from './platter/stops'
import { runDueReports } from './platter/reports/schedules'
import { seedDemo } from './demo'
import { rejectedResponse } from './base/rejected-response'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { dispatch } from './base/dispatch'
import { staticAssetResponse } from './base/static-assets'
import { deploymentHealth } from './base/deployment-health'
import { lobbyResponse } from './base/lobby'
import { setupStateResponse } from './base/setup-state'
import { authResponse, runtimeBindings, type Bindings } from './auth.server'
import { identity } from './identity'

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

export default withDemo<Bindings, ExportedHandler<Bindings>>({
  async fetch(request, env, execution) {
    const asset = await staticAssetResponse(request, env)
    if (asset) return asset
    const door = await agentDoorResponse(request, env)
    if (door) return door
    const auth = await authResponse(request, env)
    if (auth) return auth
    const platter = await platterResponse(request, env)
    if (platter) return platter
    // The installed variant: the Lobby at / and the public claim state it reads.
    // Local dev serves the saved origin's data at its own port (RER_DEV_ORIGIN).
    const state = await setupStateResponse(request, runtimeBindings(env))
    if (state) return state
    const lobby = await lobbyResponse(request, runtimeBindings(env), identity)
    if (lobby) return lobby
    return rejectedResponse(request, await dispatch(request, () => api.fetch(request, env, execution), async () => noTransform(await start.fetch(request))))
  },
  // REPORT-006 scheduled report email, built as of the trigger's own time.
  async scheduled(controller, env) {
    // A failed clean-up of the agent door fails this run, but only after every other job has had its turn.
    const doorCleanup = await expireReplayCalls({ options: { db: env.DB }, now: () => controller.scheduledTime }).then(() => null, (error: unknown) => {
      console.error('Agent door clean-up failed', error)
      return { error }
    })
    await purgeTracking(env.DB,controller.scheduledTime)
    await collectRefusedStops(env.DB)
    await runExpiry(runtimeBindings(env), controller.scheduledTime)
    // Before the texts and signed copies below, so what waited for a deposit goes out in the same run.
    await watchDeposits(runtimeBindings(env), controller.scheduledTime)
    await runReminders(runtimeBindings(env), controller.scheduledTime)
    await runSms(runtimeBindings(env))
    await runDueReports(runtimeBindings(env), controller.scheduledTime)
    await runNotifications(runtimeBindings(env))
    await runWebhooks(runtimeBindings(env),controller.scheduledTime)
    await runArchives(runtimeBindings(env))
    await runCompletionMail(runtimeBindings(env))
    if (doorCleanup) throw doorCleanup.error
  },
} satisfies ExportedHandler<Bindings>, { seed: seedDemo })
