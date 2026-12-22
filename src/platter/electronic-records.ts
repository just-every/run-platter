import { isUnpriced } from './model'
import { paymentTerms, upFront } from './payment-terms'
import { clientLocale, clientText, type ClientLocale } from './locales'
import { electronicDisclosureEnglish, electronicConsentEnglish } from './electronic-records-text'
export const electronicDisclosure = (language:ClientLocale) => electronicDisclosureEnglish.map(text=>clientText(text,language))
export const electronicConsent = (language:ClientLocale) => clientText(electronicConsentEnglish,language)
export const electronicOpenSql = "COALESCE((SELECT r.kind FROM p_electronic_requests r WHERE r.proposal_id=p.id AND r.revision=p.revision AND r.slot_id=COALESCE(s.slot_id,'client') AND r.recipient=COALESCE(s.recipient,(SELECT c.email FROM p_clients c WHERE c.id=p.client_id)) ORDER BY r.sequence DESC LIMIT 1),'resume')='resume'"
export async function electronicState(db:D1Database,row:any,share:any){
 const request=await db.prepare('SELECT kind,language,requested_at FROM p_electronic_requests WHERE proposal_id=? AND revision=? AND slot_id=? AND recipient=? ORDER BY sequence DESC LIMIT 1').bind(row.id,row.revision,share.slot_id??'client',row.clientEmail).first<any>()
 return {blocked:Boolean(request&&request.kind!=='resume'),request}
}

export function signingDecision(row:any,approver=false){
 const language=clientLocale(row)
 if(isUnpriced(row))return clientText(approver?'I approve this exact document revision.':'I agree to this document and sign this exact revision.',language)
 if(approver)return clientText('I approve this exact proposal revision and selected package.',language)
 return clientText({nothing:'I accept the scope of work, chosen option, and total price',part:'I accept the scope of work, chosen option, total price, and deposit',full:'I accept the scope of work, chosen option, and total price due on signing'}[upFront(row)],language)+(paymentTerms(row)?clientText(' and payment schedule',language):'')+clientText(' shown above.',language)
}
