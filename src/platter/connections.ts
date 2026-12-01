import { vectorDestination } from './handoff/vector'
import { verifyZoho } from './crm/zoho-http'
import { xeroOrganization } from './accounting/xero'
import type { Bindings } from '../auth.server'
import { administrators, senders } from './permissions'
import { commit, email, fail, need, text, type Actor } from './model'
const mailboxRoles=[...senders,'billing']
const isMailbox=(provider:string)=>provider==='gmail'||provider==='microsoft'
const connectionId=(provider:string,a:Actor)=>isMailbox(provider)?'mailbox:'+provider+':'+a.id:'workspace:'+provider
async function encryptionKey(env:Bindings){
 need(env.SESSION_SECRET?.length>=32,'Installation credential encryption is unavailable',503)
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('platter-provider-credentials-v1\0'+env.SESSION_SECRET))
 return crypto.subtle.importKey('raw',digest,'AES-GCM',false,['encrypt','decrypt'])
}
export async function sealCredential(env:Bindings,id:string,value:unknown){
 const iv=crypto.getRandomValues(new Uint8Array(12)),data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(id)},await encryptionKey(env),new TextEncoder().encode(JSON.stringify(value)))
 const encoded=(v:Uint8Array)=>btoa(Array.from(v,b=>String.fromCharCode(b)).join(''))
 return JSON.stringify({iv:encoded(iv),data:encoded(new Uint8Array(data))})
}
export async function openCredential(env:Bindings,id:string,sealed:string){
 const envelope=JSON.parse(sealed),bytes=(v:string)=>Uint8Array.from(atob(v),c=>c.charCodeAt(0))
 const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(envelope.iv),additionalData:new TextEncoder().encode(id)},await encryptionKey(env),bytes(envelope.data))
 return JSON.parse(new TextDecoder().decode(plaintext))
}
export async function providerCredential(env:Bindings,id:string):Promise<{connection:any;secret:any}>{
 const row=await env.DB.prepare("SELECT c.*,s.sealed FROM p_connections c JOIN p_connection_secrets s ON s.connection_id=c.id WHERE c.id=? AND c.status='connected' AND c.broken_at IS NULL").bind(id).first<any>()
 need(row,'Connect this provider again before using it',409)
 try{
  const secret=await openCredential(env,id,row.sealed)
  need(secret.accountId===row.account_id&&secret.provider===row.provider,'Provider credential binding changed',409)
  const credential={connection:row,secret}
  return row.provider==='google_drive'&&secret.oauth?await (await import('./drive-oauth')).refreshDrive(env,credential):credential
 }catch(error){if(error instanceof Error&&'status' in error)throw error;return fail('Connect this provider again before using it',409)}
}
// A provider response belongs to the credential version used for that request.
// A delayed refusal must never break a replacement connection.
export async function markConnectionBroken(env:Bindings,id:string,version:number,sealed?:string){
 await env.DB.prepare("UPDATE p_connections SET broken_at=? WHERE id=? AND version=? AND status='connected' AND broken_at IS NULL AND (? IS NULL OR EXISTS(SELECT 1 FROM p_connection_secrets s WHERE s.connection_id=p_connections.id AND s.sealed=?))").bind(Date.now(),id,version,sealed??null,sealed??null).run()
}
export type ProviderCredential = Awaited<ReturnType<typeof providerCredential>>
export class ProviderCredentialRejected extends Error { status=409 }
// Resource permissions and transient failures do not establish credential loss.
export async function credentialRefused(response:Response,provider?:string){
 if(response.status===401)return true
 if(response.status===403&&/\berror=(?:"insufficient_scope"|insufficient_scope\b)/i.test(response.headers.get('www-authenticate')??''))return true
 if(response.status!==403&&!(provider==='slack'&&response.ok))return false
 try{
  const raw=await response.clone().text();if(raw.length>262144)return false
  const value=JSON.parse(raw),error=value?.error
  if(provider==='slack'&&value?.ok===false)return ['invalid_auth','not_authed','token_revoked','token_expired','account_inactive','missing_scope'].includes(error)
  if(provider==='hubspot'&&value?.category==='MISSING_SCOPES')return true
  return error?.errors?.some((item:any)=>item.reason==='insufficientPermissions')===true||error?.details?.some((item:any)=>item.reason==='ACCESS_TOKEN_SCOPE_INSUFFICIENT')===true
 }catch{return false}
}
export async function currentConnection(env:Bindings,credential:ProviderCredential){
 const {id,version,sealed}=credential.connection
 need(await env.DB.prepare("SELECT 1 FROM p_connections c JOIN p_connection_secrets s ON s.connection_id=c.id WHERE c.id=? AND c.version=? AND c.status='connected' AND c.broken_at IS NULL AND (? IS NULL OR s.sealed=?)").bind(id,version,sealed??null,sealed??null).first(),'The provider connection changed. Review this operation before trying again.',409)
}
export async function rejectCredential(env:Bindings,credential:ProviderCredential){
 const {id,version,sealed}=credential.connection
 await markConnectionBroken(env,id,version,sealed)
 // A replacement connection must not inherit an old request's failure or work.
 need(await env.DB.prepare("SELECT 1 FROM p_connections c JOIN p_connection_secrets s ON s.connection_id=c.id WHERE c.id=? AND c.version=? AND c.status='connected' AND (? IS NULL OR s.sealed=?)").bind(id,version,sealed??null,sealed??null).first(),'The provider connection changed. Review this operation before trying again.',409)
 throw new ProviderCredentialRejected('The provider rejected this credential or its access scope. Reconnect in Settings; affected work stays held for review.')
}
export async function providerFetch(env:Bindings,credential:ProviderCredential,url:string,init:RequestInit={},recordResponse?:(response:Response)=>Promise<void>){
 await currentConnection(env,credential)
 const headers=new Headers(init.headers);headers.set('authorization','Bearer '+credential.secret.token)
 let response:Response
 try{response=await fetch(url,{...init,headers,redirect:'manual',signal:init.signal??AbortSignal.timeout(30000)})}
 catch{return fail('The provider request outcome is uncertain. Review the held operation before any further write.',409)}
 if(await credentialRefused(response,credential.connection.provider))await rejectCredential(env,credential)
 // An in-flight write can succeed during disconnect. Its receipt still belongs to the original request.
 await recordResponse?.(response)
 await currentConnection(env,credential)
 return response
}
export async function connectedJson(env:Bindings,credential:ProviderCredential,url:string){
 const response=await providerFetch(env,credential,url,{headers:{accept:'application/json'}})
 need(response.ok,'The provider refused this request. Review the held operation before any further write.',409)
 const raw=await response.text();need(raw.length<=262144,'The provider response was too large',409)
 try{const value=JSON.parse(raw);need(value&&typeof value==='object','The provider response was invalid',409);return value}
 catch{return fail('The provider response was invalid. Review the held operation before any further write.',409)}
}
export async function providerJson(url:string,token:string){
 try{
  const response=await fetch(url,{headers:{authorization:'Bearer '+token,accept:'application/json'},redirect:'manual'})
  need(response.ok,'The provider refused the connection check',400)
  const body=await response.text();need(body.length<=262144,'The provider response was too large',400)
  const value=JSON.parse(body);need(value&&typeof value==='object','The provider response was invalid',400);return value
 }catch{fail('The provider connection check failed. Confirm the token and account, then try again.',400)}
}
export async function connectionState(env:Bindings,a:Actor){
 if(!mailboxRoles.includes(a.role))return []
 const rows=(await env.DB.prepare("SELECT c.*,EXISTS(SELECT 1 FROM p_connection_secrets s WHERE s.connection_id=c.id) AS has_secret FROM p_connections c WHERE c.operator_id=? OR (c.operator_id IS NULL AND ?=1) ORDER BY c.provider,c.id").bind(a.id,administrators.includes(a.role)?1:0).all<any>()).results
 return rows.map(r=>({id:r.id,provider:r.provider,operatorId:r.operator_id,accountId:r.account_id,mailboxEmail:r.mailbox_email,status:r.status==='connected'&&!r.has_secret?'needs_reconnection':r.broken_at?'broken':r.status,version:r.version,connectedAt:r.connected_at}))
}
export async function connectionCommand(env:Bindings,a:Actor,name:string,p:Record<string,unknown>){
 const provider=String(p.provider??'');need(['xero','stripe','quickbooks','gmail','microsoft','hubspot','pipedrive','zoho','salesforce','google_drive','slack','teams','vector'].includes(provider),'Choose a supported provider')
 need((isMailbox(provider)?mailboxRoles:administrators).includes(a.role),isMailbox(provider)?'Your role cannot connect a mailbox':'Only owner and admins connect workspace providers',403)
 need(p.operatorId===undefined||p.operatorId===a.id,'Connect only your own mailbox',403)
 const db=env.DB,id=connectionId(provider,a)
 need(p.id===undefined||p.id===id,'This connection belongs to another scope',403)
 const old=await db.prepare('SELECT * FROM p_connections WHERE id=?').bind(id).first<any>()
 need(Number(p.version)===(old?.version??0),'Connection changed. Reload.',409)
 const guard:{sql:string;values:any[]}={sql:'COALESCE((SELECT version FROM p_connections WHERE id=?),0)=?',values:[id,old?.version??0]}
 if(name==='provider.disconnect'){
  need(old,'Connection not found',404)
  await commit(db,a,[db.prepare("UPDATE p_connections SET status='disconnected',broken_at=NULL,version=version+1 WHERE id=?").bind(id),db.prepare('DELETE FROM p_connection_secrets WHERE connection_id=?').bind(id),...(provider==='google_drive'?[db.prepare('DELETE FROM p_drive_oauth')]:[])],false,guard)
  return {id,status:'disconnected'}
 }
 need(name==='provider.connect','Unknown provider action',404)
 need(p.consent===true||p.consent==='yes','Confirm permission to connect this account')
 const token=text(p.token,'a provider token',8192);need(!/[\r\n\0]/.test(token),'Use a single-line provider token')
 let accountId:string,mailboxEmail:string|null=null,webhookSecret:string|undefined,instanceOrigin:string|undefined,vector:Awaited<ReturnType<typeof vectorDestination>>|undefined
 if(provider==='vector'){
  vector=await vectorDestination(p,token,env.AUTH_LOCAL==='true')
  accountId=vector.instanceOrigin+' · '+vector.teamId
 }else if(provider==='stripe'){
  webhookSecret=p.webhookSecret?text(p.webhookSecret,'the Stripe webhook signing secret',8192):undefined
  if(p.publishableKey!==undefined&&p.publishableKey!=='')need(typeof p.publishableKey==='string'&&p.publishableKey.length>0&&p.publishableKey.length<=8192&&!/[\r\n\0]/.test(p.publishableKey),'Use the Stripe publishable key')
  const result=await providerJson('https://api.stripe.com/v1/account',token);accountId=text(result.id,'the verified provider account',200)
 }else if(provider==='xero'){
  const selected=text(p.organizationId,'the selected Xero organization',200)
  accountId=await xeroOrganization(token,selected)
  const locked=await db.prepare('SELECT account_id FROM p_xero_jobs LIMIT 1').first<any>()
  need(!locked||locked.account_id===accountId,'The Xero organization is locked after the first retained request',409)
  guard.sql+=" AND NOT EXISTS(SELECT 1 FROM p_xero_jobs WHERE account_id!=?)";guard.values.push(accountId)
 }else if(provider==='quickbooks'){
  const realm=text(p.realmId,'the QuickBooks company id',100),result=await providerJson('https://quickbooks.api.intuit.com/v3/company/'+encodeURIComponent(realm)+'/companyinfo/'+encodeURIComponent(realm),token)
  need(result.CompanyInfo&&typeof result.CompanyInfo.CompanyName==='string','QuickBooks did not confirm this company');accountId=realm
 }else if(provider==='hubspot'){
  const result=await providerJson('https://api.hubapi.com/account-info/v3/details',token),value=result.portalId
  need((typeof value==='string'&&value.length>0)||(typeof value==='number'&&Number.isSafeInteger(value)&&value>0),'HubSpot did not confirm the portal');accountId=text(String(value),'the verified HubSpot portal',200)
 }else if(provider==='pipedrive'){
  const selected=text(p.tenantId,'the selected Pipedrive company id',100)
  const result=await providerJson('https://api.pipedrive.com/v1/users/me',token)
  need(result.success===true&&result.data?.active_flag===true&&String(result.data.company_id)===selected,'Pipedrive did not confirm the selected company',409)
  accountId=selected
 }else if(provider==='zoho'){
  const selected=text(p.tenantId,'the selected Zoho organization id',100)
  await verifyZoho(token,selected);accountId=selected
 }else if(provider==='salesforce'){
  const result=await providerJson('https://login.salesforce.com/services/oauth2/userinfo',token);accountId=text(result.organization_id,'the verified Salesforce organization',200);need(typeof result.user_id==='string'&&result.user_id.length>0,'Salesforce did not confirm the authorized user')
  if(result.urls?.rest){const url=new URL(result.urls.rest);need(url.protocol==='https:'&&/\.(?:salesforce|force)\.com$/.test(url.hostname)&&!url.username&&!url.password,'Salesforce returned an invalid instance');instanceOrigin=url.origin}
 }else if(provider==='google_drive'){
  const result=await providerJson('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,permissionId)',token);accountId=text(result.user?.permissionId,'the verified Drive account',200);need(typeof result.user?.emailAddress==='string','Drive did not confirm the account')
 }else if(provider==='teams'){
  const result=await providerJson('https://graph.microsoft.com/v1.0/me?$select=id',token);accountId=text(result.id,'the verified Teams user',200)
 }else if(provider==='slack'){
  const result=await providerJson('https://slack.com/api/auth.test',token);need(result.ok===true,'Slack refused this connection');accountId=text(result.team_id,'the verified Slack workspace',200)
 }else{
  const result=await providerJson(provider==='gmail'?'https://openidconnect.googleapis.com/v1/userinfo':'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName',token)
  if(provider==='gmail')need(result.email_verified===true,'Verify the provider mailbox first',403)
  mailboxEmail=email(provider==='gmail'?result.email:result.mail)
  need(mailboxEmail===a.email.toLowerCase(),'Connect the mailbox matching your sign-in address',403)
  accountId=text(provider==='gmail'?result.sub:result.id,'the verified mailbox account',200)
 }
 if(mailboxEmail){
  const sql="NOT EXISTS(SELECT 1 FROM oa_operators WHERE lower(email)=? AND id!=? AND status='active') AND NOT EXISTS(SELECT 1 FROM p_connections WHERE lower(mailbox_email)=? AND operator_id!=? AND status='connected')",values=[mailboxEmail,a.id,mailboxEmail,a.id]
  need(await db.prepare('SELECT 1 WHERE '+sql).bind(...values).first(),'This mailbox is already bound to another member',403)
  guard.sql+=' AND '+sql;guard.values.push(...values)
 }
 const sealed=await sealCredential(env,id,{provider,token,accountId,...vector,...(instanceOrigin?{instanceOrigin}:{}),...(webhookSecret?{webhookSecret}:{}),...(provider==='stripe'&&p.publishableKey?{publishableKey:p.publishableKey}:{})}),at=Date.now()
 await commit(db,a,[db.prepare("INSERT INTO p_connections(id,provider,operator_id,account_id,mailbox_email,status,connected_by,connected_at) VALUES(?,?,?,?,?,'connected',?,?) ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id,mailbox_email=excluded.mailbox_email,status='connected',broken_at=NULL,version=p_connections.version+1,connected_by=excluded.connected_by,connected_at=excluded.connected_at").bind(id,provider,isMailbox(provider)?a.id:null,accountId,mailboxEmail,a.id,at),db.prepare('INSERT INTO p_connection_secrets(connection_id,sealed) VALUES(?,?) ON CONFLICT(connection_id) DO UPDATE SET sealed=excluded.sealed').bind(id,sealed)],false,guard)
 return {id,status:'connected'}
}
