import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import { fontHead } from '../base/font-head'
import { admitted, baseOwnerClaim } from '../base/setup-state'
import { themeFrame } from '../base/theme-frame'
import { identity } from '../identity'
import { validZone } from './reports/zone'
import { escape } from './ui/shared'

const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : ''
export const companyContent = 'Company setup'

function serviceSections(value: unknown) {
 const sections = new Map<string, { id: string; title: string; content: string }>()
 if (!Array.isArray(value)) return []
 for (const offer of value) {
  const title = text(offer?.name, 160), key = title.toLowerCase()
  if (title && !sections.has(key)) {
   sections.set(key, { id: crypto.randomUUID(), title, content: text(offer.description, 10000) || title })
  }
 }
 return [...sections.values()]
}

// The native bootstrap owns the account. The installer only finishes the separate
// app setup and fills empty content/settings. A single D1 transaction both records
// those writes and makes retries or simultaneous Worker starts safe.
export async function applyFirstRun({ DB: db }: { DB: D1Database }, content: FirstRunContent) {
 const owner = await db.prepare(`SELECT o.id FROM oa_bootstrap b JOIN oa_operators o ON o.id=b.claim_id
  WHERE b.singleton=1 AND o.role='owner' AND o.status='active'`).first<{ id: string }>()
 if (!owner) return
 const pending = 'NOT EXISTS (SELECT 1 FROM p_company_profile WHERE singleton=1)'
 const about = text(content.about, 500), services = serviceSections(content.offers)
 const sections = about ? [{ id: crypto.randomUUID(), title: 'About the company', content: about }, ...services] : services
 const email = text(content.email, 254), website = text(content.website, 300), zone = text(content.timeZone, 100)
 const at = Date.now()
 await db.batch([
  db.prepare(`INSERT INTO oa_first_run(singleton,completed_by,completed_at)
   SELECT 1,?,? WHERE ${pending} ON CONFLICT(singleton) DO NOTHING`).bind(owner.id, at),
  db.prepare(`INSERT INTO p_library_items(id,title,kind,content,updated_by,updated_at,tags)
   SELECT json_extract(value,'$.id'),json_extract(value,'$.title'),'section',json_extract(value,'$.content'),?,?,?
   FROM json_each(?) WHERE ${pending} AND NOT EXISTS (SELECT 1 FROM p_library_items)`)
   .bind(owner.id, at, JSON.stringify([companyContent]), JSON.stringify(sections)),
  ...(zone && validZone(zone) ? [db.prepare(`INSERT INTO p_installation_settings(singleton,time_zone)
   SELECT 1,? WHERE ${pending} ON CONFLICT(singleton) DO NOTHING`).bind(zone)] : []),
  db.prepare(`INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at)
   SELECT ?,'installer','installer','first_run.applied','installation',? WHERE ${pending}`).bind(crypto.randomUUID(), at),
  db.prepare(`INSERT INTO p_company_profile(singleton,about,services,email,website)
   SELECT 1,?,?,?,? WHERE ${pending}`).bind(about, JSON.stringify(services.map(service => service.title)), email, website),
 ])
}

interface Profile { about: string; services: string; email: string; website: string }

export async function companyWelcome(request: Request, env: { DB: D1Database; AUTH_ORIGIN: string }) {
 const { pathname } = new URL(request.url)
 if (pathname !== '/' || !['GET', 'HEAD'].includes(request.method) || !admitted(request, env.AUTH_ORIGIN)) return null
 const profile = await env.DB.prepare('SELECT about,services,email,website FROM p_company_profile WHERE singleton=1').first<Profile>()
 if (!profile || !await baseOwnerClaim(env.DB)) return null
 const { about, email, website } = profile
 const services: string[] = JSON.parse(profile.services)
 const frame = await themeFrame({ href: identity.theme, accentColor: identity.accentColor })
 const emailLink = /^[^\s@?&#]+@[^\s@?&#]+\.[^\s@?&#]+$/.test(email)
  ? '<a href="mailto:' + encodeURIComponent(email).replace('%40', '@') + '">' + escape(email) + '</a>' : ''
 const websiteLink = /^https?:\/\//i.test(website) ? '<a href="' + escape(website) + '">Company website</a>' : ''
 const contact = [emailLink, websiteLink].filter(Boolean)
 const body = '<!doctype html><html lang="en"' + frame.htmlClass + '><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escape(identity.deployment) + '</title>'
  + fontHead + frame.head + '</head><body><main><h1>' + escape(identity.deployment) + '</h1>'
  + (about ? '<p>' + escape(about) + '</p>' : '')
  + (services.length ? '<h2>Services</h2><ul>' + services.map(service => '<li>' + escape(service) + '</li>').join('') + '</ul>' : '')
  + '<h2>Proposals</h2><p>To review or accept a proposal, open the private link in your invitation email.</p>'
  + (contact.length ? '<p>To request a proposal or a fresh link, contact us.</p><p>' + contact.join(' · ') + '</p>' : '')
  + '<p><a href="/signin?returnTo=%2Fapp">Staff sign in</a></p></main></body></html>'
 return new Response(request.method === 'HEAD' ? null : body, { headers: {
  'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
  'content-type': 'text/html; charset=utf-8', 'x-rer-document': 'lobby',
  'content-security-policy': `default-src 'none'; ${frame.policy}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
 } })
}
