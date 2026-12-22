// A definite refusal is stored as status 'uncertain' with one of these reasons. People and agents see 'rejected' instead.
const refusals:Record<string,string>={
 provider_rejected:'The mail service refused this message, so it was not sent. Common causes: the company may not mail this address yet, the recipient opted out or is blocked, or the sender, plan or mail settings need attention. The mail service’s own log has the exact cause.',
 provider_rate_limited:'The mail service refused this message because a sending limit was reached, so it was not sent.',
 mail_not_supported:'The mail service in use cannot carry this message, so it was not sent.',
 mail_off:'Sending is off for this company, so nothing was sent.',
}
export const isRefused=(reason:unknown)=>typeof reason==='string'&&Object.hasOwn(refusals,reason)
export const refusalReason=(reason:unknown)=>isRefused(reason)?refusals[reason as string]:null
/** The recorded status of a p_mail row, with a refusal never shown as a possible send. */
export const mailStatusSql=(mail='m')=>`CASE WHEN ${mail}.held_reason IN (${Object.keys(refusals).map(r=>`'${r}'`).join(',')}) THEN 'rejected' ELSE ${mail}.status END`

/** Validation in the mail module happens before any provider contact, so the message certainly did not leave. */
export const notSupported=(error:unknown)=>(error as any)?.name==='MailValidationError'
/** The same message without files may still be carried. */
export const cannotCarryFiles=(error:unknown)=>notSupported(error)&&/^unsupported_provider_setting$|_too_large$/.test(String((error as any).code))

export function resultReason(result:{status:string;code?:string}|undefined){
 return result?.code==='mail_off'?'mail_off':result?.status==='rejected'?'provider_rejected':result?.status==='rate_limited'?'provider_rate_limited':null
}
