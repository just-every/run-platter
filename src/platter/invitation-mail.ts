import { clientLocale, clientText } from './locales'
import { companyName } from './firm-name'
import { resendReplyAvailable } from './question-reply-mail'
import type { Bindings } from '../auth.server'
import { mailOff } from '../mail.server.mjs'
import { proposalMail, queueMail } from './mail'
import { isRefused, refusalNext, refusalReason } from './mail-outcome'
import { need, text, type Actor } from './model'
import {smsTransportConfigured} from './sms'
import { recipientPlan } from './recipients'

export function smsOnlyDelivery(env:Bindings,input:Record<string,unknown>,offer:any){
 need(input.delivery===undefined||['email','sms','by_hand'].includes(String(input.delivery)),'Choose email, text or by hand')
 if(input.delivery!=='sms')return false
 need(!recipientPlan(offer).length,'Text-only preparation currently requires one invitation recipient',409)
 need(smsTransportConfigured(env),'Configure Twilio before preparing a text-only invitation',409)
 need(!input.mailRepliesConsent||input.mailRepliesConsent==='no','Email reply consent requires an email invitation',400)
 return true
}

/** A person makes the client link and passes it on themselves, for a client who asked not to be emailed. No email is written. */
export function byHandDelivery(actor:Actor,input:Record<string,unknown>,offer:any){
 if(input.delivery!=='by_hand')return false
 need(actor.role!=='agent','A person passes the client link on by hand',403)
 need(!recipientPlan(offer).length,'Passing the link on by hand needs an offer with one recipient',409)
 return true
}

/** Said with a new client link when its email certainly did not leave, so nobody waits for the client to get it. */
export async function linkNotMailed(env:Bindings,id:string,shareUrl:string,byHand=false){
 if(byHand)return {notMailed:'No email was sent. Pass this link on to the client yourself, for example on paper or in a message, or use In-person signing or a signed copy on this proposal page. If they ask for a code at the link, that code goes by email.'}
 const held=await env.DB.prepare('SELECT held_reason FROM p_mail WHERE proposal_id=? AND instr(body,?)>0 ORDER BY rowid DESC LIMIT 1').bind(id,shareUrl).first<string>('held_reason')
 if(!isRefused(held))return {}
 return {notMailed:held==='mail_off'||mailOff(env)
  ?'No email was sent, because email is off for this company. Pass this link on to the client yourself. They can read the offer there, but not accept it by the link alone. In-person signing on this proposal page needs no email.'
  :'No email was sent. '+refusalReason(held)+' '+(refusalNext(held)??'Check the recipient and the mail settings before sending again.')}
}

/** Queue transport and retain link-free invitation text in the caller's atomic send. */
export async function invitationMail(
 env: Bindings, actor: Actor, input: Record<string, unknown>,
 offer: { id: string; title: string; revision: number; client_locale?: string },
 recipient: string, shareUrl: string, at: number, unmailed: false|'sms'|'by_hand'=false, mailId=crypto.randomUUID(),
): Promise<D1PreparedStatement[]> {
 if(unmailed)return [env.DB.prepare('INSERT INTO p_audit(id,actor_id,actor_role,action,subject,occurred_at) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),actor.id,actor.role,unmailed==='sms'?'sms.invitation.prepare':'invitation.by-hand',offer.id,at)]
 let subject: string, message: string, body: string
 if (input.localizedDefaults === 'yes' || input.mailSubject === undefined && input.mailMessage === undefined) {
  const defaults = proposalMail(offer.title, shareUrl, clientLocale(offer), await companyName(env))
  subject = defaults[0]
  body = defaults[1]
  message = body.slice(0, -(shareUrl.length + 1))
 } else {
  need(typeof input.mailSubject === 'string' && !/[\r\n]/.test(input.mailSubject), 'The email subject must be a single line')
  subject = text(input.mailSubject, 'an email subject', 200)
  message = text(input.mailMessage, 'an email message', 10000)
  const missing = (subject + '\n' + message).match(/\{([^{}]+)\}/)
  need(!missing, 'Fill the variable before sending: ' + (missing?.[1] ?? ''))
  body = message + '\n\n' + shareUrl
 }
 const replies=input.mailRepliesConsent===true||input.mailRepliesConsent==='yes'
 need(!replies||resendReplyAvailable(env),'Email replies are not configured',409)
 if(replies)body+='\n\n'+clientText("You may reply once from this invited address to add a plain-text message to the proposal. The full reply, including quoted text, is visible to the firm’s proposal collaborators. Remove private reply addresses and attachments before sending. This email is a record only, never an approval, signature or proposal state change. The From address is a claim, not proven client identity. Automatic replies and bulk mail are discarded. Only one reply is recorded per invitation; the owner receives one in-app notice if the limit is reached. A fresh invitation replaces this reply address.",clientLocale(offer))
 return [
  queueMail(env, offer.id, recipient, subject, body, actor.id, null, mailId, true, replies),
  env.DB.prepare('INSERT INTO p_invitation_messages(id,proposal_id,revision,recipient,subject,message,queued_at,actor_id) VALUES(?,?,?,?,?,?,?,?)')
   .bind(crypto.randomUUID(), offer.id, offer.revision, recipient, subject, message, at, actor.keyId ? 'agent:'+actor.keyId : actor.id),
 ]
}
