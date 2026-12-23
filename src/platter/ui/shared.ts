import { ui, renderingLocale } from '../locales'
import { depositCents } from '../payment-terms'
import { moneyText } from '../currency'
import { packageTaxNote, packageTotal } from '../taxes'
export type Feedback = { message?: string; error?: string; result?: any; status?: number; field?: string; command?: string; input?: Record<string, unknown> }
export const escape = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
// Amounts without an explicit currency read in the page's currency: the workspace's on staff pages
// (renderApp), the proposal's on the client page (renderClient). An explicit currency is always labelled.
let pageCurrency = 'USD'
export function inCurrency<T>(code: string | undefined, render: () => T): T {
  const previous = pageCurrency
  pageCurrency = code || 'USD'
  try { return render() } finally { pageCurrency = previous }
}
export const currencyCode = (): string => pageCurrency
export const money = (cents: number, currency?: string): string => escape(moneyText(cents, currency || pageCurrency, Boolean(currency)))
// Times read in the installation's time zone while a page renders (renderApp and renderClient set it).
let zone = 'UTC'
export function inZone<T>(name: string | undefined, render: () => T): T {
  const previous = zone
  zone = name || 'UTC'
  try { return render() } finally { zone = previous }
}
export const date = (value: unknown): string => {
  if (!value) return '—'
  const parsed = new Date(typeof value==='number'?value:String(value))
  return Number.isNaN(parsed.getTime()) ? escape(value) : escape(parsed.toLocaleString(({en:'en-US',es:'es-ES',fr:'fr-FR',de:'de-DE',pt:'pt-BR'}[renderingLocale()]), { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }))
}
export const hidden = (name: string, value: unknown): string => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`
export const field = (label: string, name: string, value: unknown = '', extra = ''): string => `<label>${escape(label)}<input name="${escape(name)}" value="${escape(value)}" ${extra}></label>`
export const area = (label: string, name: string, value: unknown = '', extra = ''): string => `<label>${escape(label)}<textarea name="${escape(name)}"${/\baria-label=/.test(extra)?'':` aria-label="${escape(label)}"`}${/\brows=/.test(extra) ? '' : ' rows="5"'} ${extra}>${escape(value)}</textarea></label>`
export const action = (command: string, returnTo: string): string => `/app/action?name=${encodeURIComponent(command)}&amp;returnTo=${encodeURIComponent(returnTo)}`
export const form = (command: string, returnTo: string, contents: string, draft?: string): string => `<form method="post" action="${action(command, returnTo)}"${draft ? ` data-draft="${escape(draft)}"` : ''}>${contents}</form>`
export const panel = (title: string, contents: string, kind = ''): string => `<section class="panel${kind ? ' ' + kind : ''}"><h2>${escape(title)}</h2>${contents}</section>`
export const empty = (text: string): string => `<div class="empty-state"><img src="/brand/empty.svg" width="120" height="60" alt=""><p class="muted">${escape(text)}</p></div>`
export const proposalPath = (id: unknown): string => `/app/proposal?id=${encodeURIComponent(String(id))}`
export const ownerOnly = (): string => panel('Owner access required', '<p>Your account can prepare proposals. Ask the owner to manage clients, imports, or agent access.</p>')
const safeLink = (value: unknown): string | null => {
  const href = String(value ?? '')
  return /^\/(?!\/)/.test(href) || /^https?:\/\//i.test(href) ? href : null
}
export function notices(feedback?: Feedback, focus = false): string {
  if (!feedback) return ''
  const focusTarget = focus ? ' tabindex="-1" autofocus' : ''
  const result = feedback.result
  let html = feedback.error ? ui`<div class="notice error" role="alert"${focusTarget}><strong>Could not complete this action</strong><p>${escape(feedback.error)}</p></div>` : ''
  const handoff = result?.inviteUrl && result.delivery === 'failed'
  if (feedback.message && !handoff) html += ui`<p class="notice" role="status"${feedback.error ? '' : focusTarget}>${escape(feedback.message)}</p>`
  const share = safeLink(result?.shareUrl)
  if (share) html += `<div class="notice"><p>${ui('Client proposal link')}</p><a class="wrap" href="${escape(share)}">${escape(share)}</a>${result.notMailed ? `<p>${escape(result.notMailed)}</p>` : ''}</div>`
  if (result?.clientCode) html += `<div class="notice" role="status"><strong>Code for the client: <code>${escape(result.clientCode)}</code></strong><p>This code is shown once. Tell it to the client yourself, for example by phone. It works once at the client link for revision ${escape(result.revision)}, until ${date(result.expiresAt)}.</p></div>`
  if (handoff) {
    html += `<div class="notice" data-member-handoff><p class="wrap" role="status">${escape(feedback.message)}</p><label>Invitation link<input readonly autocomplete="off" value="${escape(result.inviteUrl)}"></label><p>Expires ${date(result.expiresAt)}</p></div>`
  }
  const token = result && (result.token || result.apiKey || result.key)
  if (typeof token === 'string') html += ui`<div class="notice" role="status"><strong>Copy your agent key now</strong><p>This key is shown once. Store it securely.</p><code class="wrap">${escape(token)}</code></div>`
  return html
}
export const statusPill = (value: unknown): string => `<span class="status status-${escape(String(value).toLowerCase().replace(/[^a-z]+/g, '-'))}">${escape(value)}</span>`
/** The VAT or GST inside a package price, or nothing for every other offer. */
export const taxNote = (option: any, currency?: string): string => { const note = packageTaxNote(option, cents => moneyText(cents, currency || pageCurrency, Boolean(currency)), ui); return note && `<span class="muted">${escape(note)}</span>` }
/** What is left after the deposit. A price with a repeating fee in it holds every payment of its term, so the label says so. */
export const balanceLabel = (option: any): string => (option?.tables ?? []).some((table: any) => table.lines?.some((line: any) => line.recurrence)) ? 'Balance after the deposit, with every payment of the repeating fees' : 'Balance after the deposit'
/** What one option asks for on signing, or nothing. */
const upFrontNote = (cents: number, total: number, currency?: string): string => cents ? `<span class="muted">${ui(cents === total ? 'Full price due on signing: ' : 'Deposit ')}${money(cents, currency)}</span>` : ''
export const optionPair =(options: any[], depositBps: number, chosen?: string, currency?: string,terms?:any): string => `<div class="option-pair">${options.map(option => ui`<div class="offer-option${option.id === chosen ? ' chosen' : ''}"><strong>${escape(option.label)}</strong><span class="option-price">${money(packageTotal(option),currency)}</span>${taxNote(option,currency)}${upFrontNote(depositCents(packageTotal(option),depositBps,terms),packageTotal(option),currency)}</div>`).join('')}</div>`
