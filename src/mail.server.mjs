import { createMailSender } from '@runeditrun/rer/internal/modules/mail/index.mjs'

// MAIL_PROVIDER=none: a Business without a mail service. Every send is refused with mail_off and no provider is contacted;
// the owner signs in with `rer signin` instead of an emailed link.
const disabledSender = Object.freeze({
 async send() {
  return { status: 'rejected', provider: 'none', providerMessageId: null, code: 'mail_off' }
 },
})
export const mailOff = env => env.MAIL_PROVIDER === 'none' && env.RER_DEMO !== '1' && env.AUTH_LOCAL !== 'true'

// The relay names why it refused as {error:{code,reason}} or flat {error|code, reason}. Only those two tokens are
// kept, because an error body may hold private data. A slow or odd body never changes the refusal itself.
const token = value => typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : null
async function refusalIn(body) {
 const reader = body?.getReader()
 if (!reader) return null
 let timer
 try {
  const late = new Promise(resolve => { timer = setTimeout(() => resolve({ done: true, late: true }), 2000) })
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
   const part = await Promise.race([reader.read(), late])
   if (part.late) return null
   if (part.done) break
   text += decoder.decode(part.value, { stream: true })
   if (text.length > 4096) return null
  }
  const value = JSON.parse(text), error = typeof value?.error === 'object' && value.error || value
  const code = token(error?.code) ?? token(value?.error)
  return code && { code, reason: token(error?.reason) ?? token(error?.details?.reason) ?? token(value?.reason) }
 } catch { return null } finally { clearTimeout(timer); reader.cancel().catch(() => {}) }
}
/** Seconds a Retry-After header asks for, as a number or a date. Null when it says neither. */
function secondsAsked(header) {
 const seconds = /^\d+$/.test(header ?? '') ? Number(header) : (Date.parse(header ?? '') - Date.now()) / 1000
 return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : null
}
/** The pinned mail module drops the body and headers of a refusal. This keeps the relay's own code, or how long it asks to wait, beside its result. */
async function sendByRelay(config, message) {
 let refused, wait = null
 const result = await createMailSender(config, { fetch: async (url, init) => {
  const response = await fetch(url, init)
  if (response.status === 429) wait = secondsAsked(response.headers.get('retry-after'))
  if (response.status !== 403) return response
  refused = response.body
  return new Response(null, { status: 403 })
 } }).send(message)
 const refusal = refused && result.status === 'rejected' ? await refusalIn(refused) : null
 return refusal ? { ...result, refusal } : result.status === 'rate_limited' && wait !== null ? { ...result, retryAfter: wait } : result
}

export function operatorMail(env) {
 if (env.RER_DEMO === '1' || env.AUTH_LOCAL === 'true') {
  return createMailSender({ provider: 'development', mode: 'development' })
 }
 if (env.MAIL_PROVIDER === 'none') return disabledSender
 if (!env.MAIL_PROVIDER || env.MAIL_PROVIDER === 'development') return undefined
 return {
  async send(input) {
   // The relay takes subjects of up to 200 characters. A prefix on a long title would otherwise stop the mail.
   const message = env.MAIL_PROVIDER === 'rer' && input.subject?.length > 200 ? { ...input, subject: input.subject.slice(0, 199).trimEnd() + '…' } : input
   if (env.MAIL_PROVIDER === 'rer') return sendByRelay({ provider: 'rer', mode: 'production', apiKey: env.MAIL_API_KEY, relayUrl: env.MAIL_RELAY_URL }, message)
   return createMailSender({ provider: env.MAIL_PROVIDER, mode: 'production', apiKey: env.MAIL_API_KEY, ...(env.MAIL_PROVIDER === 'cloudflare' ? { accountId: env.MAIL_ACCOUNT_ID } : {}) }).send(message)
  },
 }
}

/** @typedef {{filename:string,contentType:string,content:Uint8Array,disposition:'attachment'}} MailAttachment */
const base64 = bytes => btoa(Array.from(bytes, c => String.fromCharCode(c)).join(''))
const wrapped = bytes => base64(bytes).match(/.{1,76}/g)?.join('\r\n') ?? ''

/** Compose the mailbox payload from the same retained bytes as installation mail. */
export function mailboxMime(from, to, subject, text, replyTo, attachments) {
 const boundary = 'platter-' + crypto.randomUUID()
 const headers = ['From: '+from, 'To: '+to, 'Subject: =?UTF-8?B?'+base64(new TextEncoder().encode(subject))+'?=', 'MIME-Version: 1.0', ...(replyTo ? ['Reply-To: '+replyTo] : [])]
 const body = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrapped(new TextEncoder().encode(text))]
 if (!attachments?.length) return [...headers, ...body].join('\r\n')
 return [...headers, 'Content-Type: multipart/mixed; boundary="'+boundary+'"', '', '--'+boundary, ...body,
  ...attachments.flatMap(a => ['--'+boundary, 'Content-Type: '+a.contentType, 'Content-Disposition: attachment; filename="'+a.filename+'"', 'Content-Transfer-Encoding: base64', '', wrapped(a.content)]), '--'+boundary+'--', ''].join('\r\n')
}
