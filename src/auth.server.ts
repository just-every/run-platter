import { memberAuthOptions, memberAuthHandler } from './platter/member-invitations'
import { withAuthAudit } from './platter/auth-audit'
import { rejectedResponse } from './base/rejected-response'
import { createDependencies } from '@runeditrun/rer/internal/modules/dependencies/index.mjs'
import { createIdpOwnerClaimHandler, createOwnerClaimHandler } from '@runeditrun/rer/internal/modules/owner-claim/index.mjs'
import { firstRunResponse } from './base/setup'
import { fontDocumentResponse } from './base/font-response'
import { createOperatorAuth, createSignInHandler, type AuthConfig } from '@runeditrun/rer/internal/modules/operator-auth/index.mjs'
import { createOwnerMailProofHandler } from '@runeditrun/rer/modules/operator-auth'
import { mailOff, operatorMail } from './mail.server.mjs'
import branding from '#platter-branding'
import { deviceHandoff, lockedWorkspace } from './platter/hosted-session'

// The edition's declared theme (public/rer-theme.css), as Base frames link it.
const theme = { href: '/rer-theme.css', productName: branding.name, accentColor: branding.primaryColor }

export interface Bindings {
 DB: D1Database
 /** Built browser files; hosted deploys run the Worker first (staticAssetResponse). */
 ASSETS?: Fetcher
 RER_DEPLOY_SOURCE?: string
 RER_DEPLOY_FINGERPRINT?: string
 RER_DEPLOY_VERSION?: string
 RER_VERSION?: { id: string }
 IDENTITY_PROVIDER?: string
 AUTH_ORIGIN: string
 FIRST_PROPOSAL?: string
 AUTH_LOCAL?: string
 RER_DEV_ORIGIN?: string
 /** Local runtimes only: the checkout's key gate and dev identity switch. Deploy refuses both. */
 RER_MODELS_SERVICE?: string
 RER_MODELS_KEY?: string
 RER_DEMO?: string
 /** A signed owner claim (a hosted demo's front) when its keys are configured. */
 RER_OWNER_CLAIM_ISSUER?: string
 RER_OWNER_CLAIM_INSTALLATION_ID?: string
 RER_OWNER_CLAIM_PUBLIC_KEYS?: string
 RER_OWNER_CLAIM_APP_ORIGIN?: string
 RER_BUSINESS_TRUST?: string
 RER_DEV_KEY?: string
 RER_DEV_IDENTITY?: string
 RER_INSTALLATION_ID?: string
 RER_MANAGEMENT_ORIGIN?: string
 OWNER_EMAIL: string
 SESSION_SECRET: string
 INSTALLATION_KEY?: string
 INSTALLATION_KEY_PREVIOUS?: string
 SETUP_TOKEN?: string
 MAIL_PROVIDER?: 'none' | 'development' | 'resend' | 'sendgrid' | 'cloudflare' | 'rer'
 MAIL_FROM?: string
 MAIL_RELAY_URL?: string
 MAIL_API_KEY?: string
 QUESTION_REPLY_DOMAIN?: string
 MAIL_WEBHOOK_KEY?: string
 GOOGLE_DRIVE_CLIENT_ID?: string
 GOOGLE_DRIVE_CLIENT_SECRET?: string
 GOOGLE_MAIL_CLIENT_ID?: string
 GOOGLE_MAIL_CLIENT_SECRET?: string
 MICROSOFT_MAIL_CLIENT_ID?: string
 MICROSOFT_MAIL_CLIENT_SECRET?: string
 TWILIO_ACCOUNT_SID?: string
 SMS_PROVIDER?: string
 TWILIO_AUTH_TOKEN?: string
 TWILIO_FROM?: string
 MAIL_ACCOUNT_ID?: string
}

export const runtimeBindings = (env: Bindings): Bindings => env.RER_DEV_ORIGIN && env.AUTH_LOCAL === 'true' ? { ...env, AUTH_ORIGIN: env.RER_DEV_ORIGIN } : env
export const authConfig = (env: Bindings): AuthConfig => ({ dependencies: true, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true', OWNER_EMAIL: env.OWNER_EMAIL, SESSION_SECRET: env.SESSION_SECRET, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS, SETUP_TOKEN: env.SETUP_TOKEN, MAIL_FROM: env.MAIL_FROM, branding: { productName: branding.name, accentColor: branding.primaryColor, signInPath: '/signin', theme: theme.href } })
const authMailSender = (env: Bindings) => mailOff(env) ? undefined : operatorMail(env)
const ownerMail = createOwnerMailProofHandler((env: Bindings) => ({
 db: env.DB, config: authConfig(env), mailSender: authMailSender(env), mailProofDeployment: env,
}))
export function operatorAuth(env: Bindings) {
 return createOperatorAuth({ ...memberAuthOptions(env), db: env.DB, config: authConfig(env), mailSender: authMailSender(env), clientIp: request => request.headers.get('CF-Connecting-IP') ?? '' })
}

async function handleAuthResponse(request: Request, original: Bindings): Promise<Response | null> {
 const env = runtimeBindings(original), url = new URL(request.url)
 if (url.pathname.startsWith('/.well-known/rer-') || url.pathname.startsWith('/auth/dependencies/')) {
  const linked = await createDependencies({ db: env.DB, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS, origin: env.AUTH_ORIGIN, name: branding.name, provider: env.IDENTITY_PROVIDER, local: env.AUTH_LOCAL === 'true', auth: operatorAuth(env), claimOwner: token => createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:()=>request.headers.get('CF-Connecting-IP')??''})(new Request(env.AUTH_ORIGIN+'/auth/owner-claim',{method:'POST',headers:{Host:new URL(env.AUTH_ORIGIN).host,Origin:env.AUTH_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({token})})) }).handle(request)
  if (linked) return linked
 }
 if (url.pathname === '/auth/owner-claim' && env.RER_OWNER_CLAIM_PUBLIC_KEYS) {
  // A missing part fails closed.
  const signed = await createOwnerClaimHandler({ db: env.DB, authConfig: authConfig(env), clientIp: req => req.headers.get('CF-Connecting-IP') ?? '', issuer: env.RER_OWNER_CLAIM_ISSUER ?? '', installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID ?? '', appOrigin: env.AUTH_ORIGIN, expectedEmail: env.OWNER_EMAIL, publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS) })(request)
  if (signed) return signed
 }
 if (url.pathname === '/auth/owner-claim') return createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:req=>req.headers.get('CF-Connecting-IP')??''})(request)
 // The shared server-rendered sign-in page: plain forms that work before any script.
 if (url.pathname === '/signin') {
  const page = await createSignInHandler(operatorAuth(env), {
   defaultReturnTo: '/setup',
  })(request)
  if (page) return fontDocumentResponse(page)
 }
 const proof = await ownerMail(request, env)
 if (proof) return proof
 if (url.pathname.startsWith('/auth/')) return fontDocumentResponse(await memberAuthHandler(request,env,operatorAuth(env)))
 if (url.pathname === '/setup' || url.pathname === '/app' || url.pathname.startsWith('/app/')) {
  const setup = await firstRunResponse(request, env, operatorAuth(env), { theme })
  if (setup) return setup
 }
 return null
}

export async function authResponse(request: Request, original: Bindings): Promise<Response | null> {
 const env=runtimeBindings(original), path=new URL(request.url).pathname
 if((path==='/setup'||(path.startsWith('/auth/')&&!['/auth/magic-link','/auth/confirm','/auth/owner-signin','/auth/signout'].includes(path)&&!/^\/auth\/oidc\/[a-z][a-z0-9-]{0,31}\/(start|callback|logout)$/.test(path)))
  &&await deviceHandoff(env,request))return rejectedResponse(request,lockedWorkspace(request))
 const response = await withAuthAudit(request, original, () => handleAuthResponse(request, original))
 return response ? rejectedResponse(request, response) : null
}
