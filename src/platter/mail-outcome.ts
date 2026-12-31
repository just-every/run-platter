// A definite refusal is stored as status 'uncertain' with one of these reasons. People and agents see 'rejected' instead.
const refusals:Record<string,string>={
 provider_rejected:'The mail service refused this message, so it was not sent. It gave no reason Platter can read. The mail service’s own log has the exact cause.',
 provider_rate_limited:'The mail service refused this message because a sending limit was reached, so it was not sent.',
 mail_not_supported:'The mail service in use cannot carry this message, so it was not sent.',
 mail_off:'Sending is off for this company, so nothing was sent.',
 reopening_changed:'The invitation, expiry or signer eligibility changed before the reopening email left. Nothing was sent.',
}
// The relay's own names for a refusal, with what each one means and what to do.
const named:Record<string,{reason:string;next:string;stop?:true}>={
 'business_mail_recipient_forbidden:outside_mail_off':{reason:'The owner has not turned on mail to customers, so nothing was sent.',
  next:'Keep the message as a draft. Once the owner turns on mail to customers, a person can send it.'},
 business_mail_recipient_opted_out:{reason:'This person asked for no more mail, so nothing was sent.',next:'Never write to this person by email again.',stop:true},
 business_mail_recipient_did_not_ask:{reason:'This person said they did not ask for an earlier message, so nothing was sent.',next:'Do not write to this person by email again.',stop:true},
 // Platter's own: the person is on the list of people who are not emailed, so the mail service was never asked.
 recipient_stopped:{reason:'This person asked not to be emailed, so nothing was sent.',next:'Do not write to this person by email again unless the owner lifts that on Clients.',stop:true},
 // A mailbox a person connected asks no relay by itself, so an unanswered question holds the letter.
 relay_silent:{reason:'The company’s mail relay did not say whether this person asked for no more mail, so nothing was sent.',next:'A person sends it again in a few minutes.'},
}
const prefix='refused:'
const recipientStopped=prefix+'recipient_stopped'
export const relaySilent=prefix+'relay_silent'
/** The refusal keeps when the person said stop and where, as it stood when the message was held. */
export const heldByStop=(stop:{at:string;said_to:string})=>`${recipientStopped}:${stop.at}:${stop.said_to}`
export const heldByStopSql=(mail='m')=>`${mail}.held_reason GLOB '${recipientStopped}*'`
const refusalCode=(reason:unknown)=>typeof reason==='string'&&reason.startsWith(prefix)?reason.slice(prefix.length):null
const namedRefusal=(code:string|null)=>code===null?undefined:Object.hasOwn(named,code)?named[code]:Object.hasOwn(named,code.split(':')[0])?named[code.split(':')[0]]:undefined
export const isRefused=(reason:unknown)=>refusalCode(reason)!==null||typeof reason==='string'&&Object.hasOwn(refusals,reason)
export function refusalReason(reason:unknown){
 const code=refusalCode(reason)
 if(code===null)return isRefused(reason)?refusals[reason as string]:null
 const stop=/^recipient_stopped:(\d{4}-\d{2}-\d{2})T[\d:.]+Z:(.+)$/s.exec(code)
 if(stop)return `This person asked not to be emailed on ${stop[1]} (${stop[2]}), so nothing was sent.`
 // A code this version does not know is shown as it came.
 return namedRefusal(code)?.reason??`The mail service refused this message with ${code.replace(':',', reason ')}, so it was not sent.`
}
/** What to do about a refusal the mail service named. Null when it gave no known name. */
export const refusalNext=(reason:unknown)=>namedRefusal(refusalCode(reason))?.next??null
/** The person said stop. Nothing may ask them again by email. */
export const refusedForGood=(reason:unknown)=>namedRefusal(refusalCode(reason))?.stop===true
/** The message may go later, unchanged, once the owner turns on mail to customers. */
export const heldAsDraft=(reason:unknown)=>namedRefusal(refusalCode(reason))===named['business_mail_recipient_forbidden:outside_mail_off']
const stopped=Object.keys(named).filter(code=>named[code].stop)
export const refusedForGoodSql=(mail='m')=>`(${stopped.map(code=>`${mail}.held_reason='${prefix+code}' OR ${mail}.held_reason GLOB '${prefix+code}:*'`).join(' OR ')})`
export const refusedSql=(mail='m')=>`(${mail}.held_reason IN (${Object.keys(refusals).map(r=>`'${r}'`).join(',')}) OR ${mail}.held_reason GLOB '${prefix}*')`
/** The recorded status of a p_mail row, with a refusal never shown as a possible send. */
export const mailStatusSql=(mail='m')=>`CASE WHEN ${refusedSql(mail)} THEN 'rejected' ELSE ${mail}.status END`
/** A message that certainly did not leave: refused by the mail service, or held back before it was asked. */
export const notSentSql=(mail='m')=>`(${mail}.status<>'accepted' AND COALESCE(${refusedSql(mail)} OR ${mail}.held_reason IN ('sender_not_authorized','recipient_replaced','recipient_removed'),0))`
/** The mail service returned an email on this offer from this address, and no one has corrected the address or closed the notice. */
export const bouncedSql=(proposal:string,address:string)=>`EXISTS(SELECT 1 FROM p_bounce_notices bounced WHERE bounced.proposal_id=${proposal} AND bounced.recipient=${address} AND bounced.closed_at IS NULL)`
/**
 * A revision counts as sent, but no email with its link left and no record shows that the buyer had it anyway.
 * A revision that queued no such email, as for a text message, is not one of these.
 */
export const unreachedSql=(proposal:string,revision:string)=>{
 const links=`FROM p_mail l WHERE l.proposal_id=${proposal} AND l.proposal_revision=${revision} AND instr(l.body,'/p/')>0`
 return `(EXISTS(SELECT 1 ${links} AND ${notSentSql('l')}) AND NOT EXISTS(SELECT 1 ${links} AND NOT ${notSentSql('l')})
  ${['p_acceptances','p_recipient_signatures','p_questions','p_outcome_records'].map(table=>`AND NOT EXISTS(SELECT 1 FROM ${table} x WHERE x.proposal_id=${proposal} AND x.revision=${revision})`).join(' ')})`
}

/** Validation in the mail module happens before any provider contact, so the message certainly did not leave. */
export const notSupported=(error:unknown)=>(error as any)?.name==='MailValidationError'
/** The same message without files may still be carried. */
export const cannotCarryFiles=(error:unknown)=>notSupported(error)&&/^unsupported_provider_setting$|_too_large$/.test(String((error as any).code))

export function resultReason(result:{status:string;code?:string;refusal?:{code:string;reason:string|null}}|undefined){
 if(result?.status==='rejected'&&result.refusal)return prefix+[result.refusal.code,result.refusal.reason].filter(Boolean).join(':')
 return result?.code==='mail_off'?'mail_off':result?.status==='rejected'?'provider_rejected':result?.status==='rate_limited'?'provider_rate_limited':null
}
