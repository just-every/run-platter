import { clientLocale, clientLocales, clientText, inClientLocale, ui } from '../locales'
import type { Bindings } from '../../auth.server'
import { email, hash, need, text } from '../model'
import { currentTime } from '../expiry-time'
import { queueMail, dispatchMail } from '../mail'
import { trackingSettings, purgeTracking } from '../tracking'
import { document } from '../ui/shell'
import { escape, field, hidden, panel } from '../ui/shared'

/** Mailbox possession identifies a stakeholder; it never inherits the original recipient's signing authority. */
export async function stakeholderResponse(env:Bindings,c:any,p:Record<string,unknown>){
 const language=clientLocale(c.row),t=(value:string)=>clientText(value,language),page=(title:string,body:()=>string)=>inClientLocale(language,()=>document(ui(title),body(),{client:true}))
 const db=env.DB,at=await currentTime(db)
 await purgeTracking(db,at)
 need((await trackingSettings(db)).enabled,'Stakeholder identification is off',403)
 need(c.row.status==='sent'&&!c.expiry.expired,'This offer is no longer open',409)
 if(p.code===undefined){
  need(p.consent==='yes'||p.consent===true,'Consent to mailbox verification')
  const address=email(p.email),name=text(p.name,'your name',200)
  need(address!==c.row.clientEmail,'Use the invitation email verification for the named recipient')
  // One code a minute to a mailbox, and ten a day for the whole offer, whichever mailboxes are named and in whichever language each signer reads it.
  const title='Verify your stakeholder mailbox',subject=t(title),subjects=JSON.stringify(clientLocales.map(locale=>clientText(title,locale))),open=`NOT EXISTS(SELECT 1 FROM p_tracking_challenges WHERE proposal_id=? AND email=? AND created_at>?)
   AND (SELECT COUNT(*) FROM p_mail WHERE proposal_id=? AND subject IN (SELECT value FROM json_each(?)) AND created_at>?)<10`,limit=[c.row.id,address,at-60000,c.row.id,subjects,Date.now()-86400000]
  const wait='Wait before requesting another verification code'
  need(await db.prepare('SELECT 1 WHERE '+open).bind(...limit).first(),wait,429)
  const id=crypto.randomUUID(),bytes=new Uint32Array(1);do crypto.getRandomValues(bytes);while(bytes[0]>=4294000000);const code=String(bytes[0]%1000000).padStart(6,'0')
  try{await db.batch([db.prepare(`INSERT INTO p_guard(ok) VALUES((${open}))`).bind(...limit),db.prepare('DELETE FROM p_tracking_challenges WHERE proposal_id=? AND email=? AND expires_at<=?').bind(c.row.id,address,at),db.prepare('INSERT INTO p_tracking_challenges(id,proposal_id,revision,name,email,code_hash,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)').bind(id,c.row.id,c.row.revision,name,address,await hash(env.SESSION_SECRET+':'+id+':'+code),at,at+600000),queueMail(env,c.row.id,address,subject,t('Your verification code is ')+code+t('. It expires in 10 minutes.')+t(' Identifying yourself shares your name and email with the proposal owner; it does not approve or sign the proposal.')),db.prepare('DELETE FROM p_guard')])}
  catch(e){need(!String(e).includes('CHECK constraint'),wait,429);throw e}
  await dispatchMail(env,c.row.id)
  return page('Verify your stakeholder mailbox',()=>panel(ui('Check your email'),ui`<p>A code was sent to ${escape(address)}. Verifying shares your name and email with the proposal owner.</p><form method="post" action="/p/${encodeURIComponent(c.token)}/stakeholder">${hidden('challengeId',id)}${field(ui('Stakeholder verification code'),'code','','required inputmode="numeric" autocomplete="one-time-code"')}<button>Verify stakeholder mailbox</button></form>`))
 }
 const challenge=await db.prepare('SELECT * FROM p_tracking_challenges WHERE id=? AND proposal_id=? AND revision=?').bind(text(p.challengeId,'a verification challenge'),c.row.id,c.row.revision).first<any>()
 need(challenge&&challenge.expires_at>at&&challenge.attempts<5,'Code expired or reached its attempt limit',401)
 const code=text(p.code,'the six-digit code',6);need(/^\d{6}$/.test(code),'Enter the six-digit code')
 const claimed=await db.prepare('UPDATE p_tracking_challenges SET attempts=attempts+1 WHERE id=? AND attempts=? AND expires_at>?').bind(challenge.id,challenge.attempts,at).run()
 need(claimed.meta.changes&&await hash(env.SESSION_SECRET+':'+challenge.id+':'+code)===challenge.code_hash,'Incorrect verification code',401)
 await db.batch([db.prepare("INSERT INTO p_tracking_stakeholders(id,proposal_id,revision,name,email,verified_at) VALUES(?,?,?,?,?,?) ON CONFLICT(proposal_id,revision,email) DO UPDATE SET name=excluded.name,verified_at=excluded.verified_at").bind(crypto.randomUUID(),c.row.id,c.row.revision,challenge.name,challenge.email,at),db.prepare('DELETE FROM p_tracking_challenges WHERE id=?').bind(challenge.id)])
 return page('Mailbox verified',()=>panel(ui('Stakeholder identified'),ui('<p>Your name and verified email are available to the proposal owner. This did not sign or approve the proposal and does not grant the invited recipient’s authority.</p>')))
}
