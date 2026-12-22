import type { Bindings } from '../auth.server'
import { recordAudit } from './audit'
import { currentTime } from './expiry-time'
import { browserLocale, clientLocale, clientLocales, clientText, type ClientLocale } from './locales'
import { isRefused, refusalNext, refusalReason, refusedForGood } from './mail-outcome'
import { need, secret } from './model'
import { clientCommand, clientContext } from './signing'
import { privateLinkPage, privateLinkUnavailable } from './ui/private-link'

// Where a mail service cannot carry the signed PDFs, the same mail carries this private link instead.
const days=30, prefix='/p/copy/'
/** Graph's sendMail request holds about 4 MB after encoding. */
export const graphFileBytes=3_000_000

const parts=['The signed agreement PDF and certificate of completion for revision ',' are attached.'] as const
const attachedText=(revision:number,locale:ClientLocale)=>clientText(parts[0],locale)+revision+clientText(parts[1],locale)
const carriesLink=(origin:string,body:string)=>body.includes(origin+prefix)||body.includes(origin+'/app/proposal?id=')

async function currentShare(env:Bindings,copy:any){
 return env.DB.prepare(`SELECT s.token FROM p_shares s JOIN p_proposals p ON p.id=s.proposal_id AND p.revision=s.revision AND p.status='accepted'
  WHERE s.proposal_id=? AND s.revision=? AND s.slot_id=?`).bind(copy.proposal_id,copy.revision,copy.party==='client'?'client':String(copy.party).replace(/^recipient:/,'')).first<{token:string}>()
}

/** The link form of a queued signed copy, saved before the provider is contacted. */
export async function signedCopyLinkBody(env:Bindings,row:any){
 const copy=await env.DB.prepare('SELECT * FROM p_completion_mail WHERE mail_id=?').bind(row.id).first<any>()
 need(copy,'This is not a signed copy',409)
 const locale=clientLocales.find(l=>row.body===attachedText(copy.revision,l))??'en', t=(text:string)=>clientText(text,locale)
 let body:string
 if(copy.party==='firm')body='The signed agreement PDF and certificate of completion for revision '+copy.revision+' are ready. Sign in to download them:\n'+env.AUTH_ORIGIN+'/app/proposal?id='+encodeURIComponent(copy.proposal_id)
 else{
  need(await currentShare(env,copy),'This recipient has no current invitation',409)
  const expires=await currentTime(env.DB)+days*86400000
  body=t('Your signed agreement and certificate of completion are ready. Open this private link and verify your email to download them:')+'\n'+env.AUTH_ORIGIN+prefix+row.id+'-'+expires+'-'+secret()+'\n'+t('The link is only for you. It works until ')+new Date(expires).toISOString().slice(0,10)+'.'
 }
 const saved=await env.DB.prepare("UPDATE p_mail SET body=? WHERE id=? AND status='sending'").bind(body,row.id).run()
 need(saved.meta.changes,'This mail is no longer being sent',409)
 return body
}

/** What the delivery record says about one signed copy. It never returns the link. */
export function signedCopyFacts(origin:string,row:{party:string|null;body:string;status:string;held_reason:string|null;provider:string|null}){
 if(!row.party)return {purpose:null,form:null,reason:refusalReason(row.held_reason),
  next:isRefused(row.held_reason)?refusalNext(row.held_reason)??'Not sent. A person checks the recipient and the mail settings before sending again.':null}
 const link=carriesLink(origin,row.body)
 // Earlier versions tried to attach files on the relay. Its adapter always stopped that before any contact.
 const never=row.status==='uncertain'&&!row.held_reason&&row.provider==='rer'&&!link
 const status=never||isRefused(row.held_reason)?'rejected':row.status
 return {purpose:'signed_copy' as const,to:row.party==='firm'?'firm':row.party==='client'?'buyer':'signer '+row.party.replace(/^recipient:/,''),form:['pending','sending'].includes(row.status)&&!link?null:link?'link' as const:'attached' as const,
  ...(never?{status}:{}),
  reason:never?refusalReason('mail_not_supported'):refusalReason(row.held_reason),
  next:status==='rejected'?row.party==='firm'
    ?'Not sent. The owner downloads the signed agreement from the proposal.'
    :'Not sent.'+(refusedForGood(row.held_reason)?' Do not write to this person by email again.':'')+' A person downloads the signed agreement from the proposal and gets it to the buyer another way. Platter does not send it again.'+(row.held_reason==='mail_off'?'':' The buyer’s invitation also offers it once they verify their mailbox.')
   :['uncertain','bounced','failed','complained'].includes(status)?'Do not assume the signed copy arrived. A person checks with the recipient, who can also download it from their invitation.':null}
}

/** /p/copy/<mail>-<expiry>-<secret>: says nothing about the agreement until the recipient proves their mailbox. */
export async function signedCopyResponse(env:Bindings,request:Request,url:URL,input:()=>Promise<Record<string,unknown>>):Promise<Response>{
 const match=url.pathname.match(/^\/p\/copy\/(([a-f0-9]{32})-(\d{13})-([a-f0-9]{64}))(\/action)?$/)
 const visitor=browserLocale(request.headers.get('accept-language')), missing=()=>privateLinkUnavailable(visitor)
 if(!match||request.method!==(match[5]?'POST':'GET'))return missing()
 const copy=await env.DB.prepare('SELECT c.*,m.recipient AS mailed_to,m.body FROM p_completion_mail c JOIN p_mail m ON m.id=c.mail_id WHERE c.mail_id=?').bind(match[2]).first<any>()
 if(!copy||copy.party==='firm'||!copy.body.split('\n').includes(env.AUTH_ORIGIN+prefix+match[1])||Number(match[3])<=await currentTime(env.DB))return missing()
 const share=await currentShare(env,copy)
 if(!share)return missing()
 const context=await clientContext(env,share.token,request)
 if(context.row.clientEmail.toLowerCase()!==copy.mailed_to.toLowerCase())return missing()
 const locale=clientLocale(context.row), page=(feedback?:{message?:string;error?:string},status=200)=>privateLinkPage(prefix+match[1],locale,feedback,status)
 if(!match[5])return page()
 const name=url.searchParams.get('name')??''
 if(!['code.request','code.verify'].includes(name))return missing()
 try{
  const result:any=await clientCommand(env,context,name,await input())
  await recordAudit(env.DB,{id:'unidentified',role:'invitation'},name,context.row.id)
  if(!result.cookie)return page({message:result.message})
  // The verified invitation already offers the exact retained files under the usual buyer rules.
  return new Response(null,{status:303,headers:{location:'/p/'+share.token,'set-cookie':result.cookie,'cache-control':'no-store','referrer-policy':'no-referrer'}})
 }catch(error){
  const status=Number((error as any)?.status)||500
  if(status>=500)throw error
  return page({error:(error as Error).message},status)
 }
}
