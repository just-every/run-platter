import assert from 'node:assert/strict'

const address=n=>'synthetic-platter-'+n+String.fromCharCode(64)+'example.test'
export const roles=owner=>[
 {id:'ceo',name:'CEO',email:address(1001),role:'signer',group:1},
 {id:'cfo',name:'CFO',email:address(1002),role:'signer',group:2},
 {id:'owner',name:'Owner',email:owner,role:'countersigner',group:3},
]
export async function recipientFixture(h,title,recipients){
 const client=(await h.state()).clients.find(c=>c.email===address(1000))??await h.cmd('client.save',{name:'Synthetic Platter',email:address(1000)})
 const offer={clientId:client.id,title,scope:'Exact leadership agreement.',optionOne:'Studio',priceOne:'2500',optionTwo:'Campaign',priceTwo:'4200',depositPercent:'25'}
 const p=await h.cmd('proposal.prepare',offer)
 const saved=await h.cmd('recipient.save',{id:p.id,version:1,recipients})
 await h.cmd('proposal.approve',{id:p.id,version:saved.version,revision:saved.revision})
 const sent=await h.cmd('proposal.send',{id:p.id,version:saved.version+1})
 return {...p,...saved,offer,links:Object.fromEntries(sent.recipients.map(r=>[r.id,new URL(r.shareUrl).pathname]))}
}
export async function verifyRecipient(h,path){
 assert.equal((await h.send(path+'/action?name=code.request',{})).status,200)
 const share=await h.db.prepare('SELECT proposal_id,recipient FROM p_shares WHERE token=?').bind(path.split('/').at(-1)).first()
 const code=(await h.db.prepare("SELECT body FROM p_mail WHERE proposal_id=? AND recipient=? AND body LIKE 'Your verification code is %' ORDER BY rowid DESC LIMIT 1").bind(share.proposal_id,share.recipient).first()).body.match(/\b\d{6}\b/)[0]
 const r=await h.send(path+'/action?name=code.verify',{code});assert.equal(r.status,200,r.text)
 assert.equal((await h.send(path+'/action?name=code.verify',{code})).status,401,'a consumed mailbox code cannot create another session')
 return r.cookie
}
export const decision=(h,path,cookie,optionId='one',name='accept',fields={})=>h.send(path+'/action?name='+name,{name:'Synthetic signer',optionId,consent:true,...fields},cookie)
export async function signingOrderHttp(h){
 const sequential=await recipientFixture(h,'Sequential leadership',roles(h.auth.OWNER_EMAIL))
 const cookies=Object.fromEntries(await Promise.all(Object.entries(sequential.links).map(async([id,path])=>[id,await verifyRecipient(h,path)])))
 assert.equal((await decision(h,sequential.links.cfo,cookies.ceo)).status,401,'another recipient session cannot sign')
 assert.equal((await decision(h,sequential.links.cfo,cookies.cfo)).status,409,'CFO waits for CEO')
 assert.equal((await decision(h,sequential.links.owner,cookies.owner)).status,409,'owner waits for client signers')
 assert.equal((await decision(h,sequential.links.ceo,cookies.ceo)).status,200)
 assert.equal((await h.state()).proposals.find(r=>r.id===sequential.id).status,'sent')
 assert.match((await h.send(sequential.links.ceo,undefined,cookies.ceo)).text,/Waiting for the remaining recipients/)
 assert.equal((await decision(h,sequential.links.cfo,cookies.cfo,'two')).status,409,'different package refused')
 assert.equal((await decision(h,sequential.links.cfo,cookies.cfo)).status,200)
 assert.equal((await h.db.prepare('SELECT count(*) n FROM p_acceptances WHERE proposal_id=?').bind(sequential.id).first()).n,0,'two client signatures do not complete without countersignature')
 assert.equal((await decision(h,sequential.links.owner,cookies.owner)).status,200)
 assert.equal((await h.state()).proposals.find(r=>r.id===sequential.id).status,'accepted')
 // Once everyone has signed, nobody is told to wait, and the page names every signer.
 const complete=(await h.send(sequential.links.ceo,undefined,cookies.ceo)).text
 assert.doesNotMatch(complete,/Waiting for the remaining recipients/)
 assert.equal(complete.match(/<dt>Accepted by<\/dt><dd>(.*?)<\/dd>/)[1].split('<br>').length,3)
 const mail=(await h.db.prepare("SELECT recipient FROM p_mail WHERE proposal_id=? AND subject LIKE 'Agreement complete:%'").bind(sequential.id).all()).results
 assert.deepEqual(mail.map(r=>r.recipient).sort(),roles(h.auth.OWNER_EMAIL).map(r=>r.email).sort())
 assert.equal((await decision(h,sequential.links.owner,cookies.owner)).status,200)
 assert.equal((await h.db.prepare("SELECT count(*) n FROM p_mail WHERE proposal_id=? AND subject LIKE 'Agreement complete:%'").bind(sequential.id).first()).n,3,'replay cannot repeat completion')
 const accepted=await h.db.prepare('SELECT snapshot FROM p_acceptances WHERE proposal_id=?').bind(sequential.id).first()
 assert.deepEqual(JSON.parse(accepted.snapshot).signatures.map(s=>s.slotId),['ceo','cfo','owner'])
 // The agreement names the customer by the customer's own address, not by the first signer's.
 assert.equal(JSON.parse(accepted.snapshot).clientEmail,address(1000))
 for(const first of ['ceo','cfo']){
  const plan=roles(h.auth.OWNER_EMAIL).map(r=>r.id==='cfo'?{...r,group:1}:r)
  const p=await recipientFixture(h,'Parallel leadership '+first,plan),second=first==='ceo'?'cfo':'ceo',sessions={}
  for(const [id,path] of Object.entries(p.links))sessions[id]=await verifyRecipient(h,path)
  assert.equal((await decision(h,p.links[first],sessions[first])).status,200)
  assert.equal((await decision(h,p.links.owner,sessions.owner)).status,409)
  assert.equal((await decision(h,p.links[second],sessions[second])).status,200)
  assert.equal((await h.state()).proposals.find(r=>r.id===p.id).status,'sent')
  assert.equal((await decision(h,p.links.owner,sessions.owner)).status,200)
  assert.equal((await h.state()).proposals.find(r=>r.id===p.id).status,'accepted')
 }
 const replacement=await recipientFixture(h,'Replace an unsigned CFO',roles(h.auth.OWNER_EMAIL))
 const oldCfoCookie=await verifyRecipient(h,replacement.links.cfo)
 const configured=(await h.state()).proposals.find(r=>r.id===replacement.id)
 const beforeRefusal=await h.state()
 for(const recipient of [address(1001).toUpperCase(),h.auth.OWNER_EMAIL]){
  await h.cmd('signer.replace',{id:replacement.id,version:configured.version,recipientId:'cfo',recipient,reason:'CFO handover'},h.owner,400)
  assert.deepEqual(await h.state(),beforeRefusal,'replacement cannot merge independently assigned recipient mailboxes')
 }
 const ceoCookie=await verifyRecipient(h,replacement.links.ceo)
 assert.equal((await decision(h,replacement.links.ceo,ceoCookie)).status,200)
 const beforeReplacement=(await h.state()).proposals.find(r=>r.id===replacement.id)
 const approvals=(await h.db.prepare('SELECT * FROM p_approvals WHERE proposal_id=?').bind(replacement.id).all()).results
 const signature=(await h.db.prepare('SELECT * FROM p_recipient_signatures WHERE proposal_id=?').bind(replacement.id).all()).results
 const replaced=await h.cmd('signer.replace',{id:replacement.id,version:beforeReplacement.version,recipientId:'cfo',recipient:address(1011),reason:'New authorized CFO'})
 const newPath=new URL(replaced.shareUrl).pathname
 const afterReplacement=(await h.state()).proposals.find(r=>r.id===replacement.id)
 assert.equal(afterReplacement.revision,beforeReplacement.revision)
 assert.deepEqual((await h.db.prepare('SELECT * FROM p_approvals WHERE proposal_id=?').bind(replacement.id).all()).results,approvals)
 assert.deepEqual((await h.db.prepare('SELECT * FROM p_recipient_signatures WHERE proposal_id=?').bind(replacement.id).all()).results,signature)
 assert.equal(JSON.parse(afterReplacement.recipient_plan).find(r=>r.id==='cfo').group,2)
 assert.equal(afterReplacement.signerReplacements[0].signing_position,2)
 for(const door of ['', '/data.json','/agreement.pdf','/certificate.json','/action?name=accept']){
  const r=await h.send(replacement.links.cfo+door,door.includes('/action')?{name:'Old CFO',optionId:'one',consent:true}:undefined,oldCfoCookie)
  assert.equal(r.status,410,door);assert.ok(!r.text.includes(replacement.offer.title))
 }
 assert.equal((await decision(h,newPath,oldCfoCookie)).status,401,'replacement cannot reuse the former CFO session')
 assert.equal((await h.send(replacement.links.ceo+'/data.json',undefined,ceoCookie)).status,200)
 const ownerCookie=await verifyRecipient(h,replacement.links.owner)
 assert.equal((await decision(h,replacement.links.owner,ownerCookie)).status,409,'replacement preserves the unfinished CFO step')
 const newCfo=await verifyRecipient(h,newPath)
 assert.equal((await decision(h,newPath,newCfo)).status,200)
 const signed=(await h.state()).proposals.find(r=>r.id===replacement.id)
 await h.cmd('signer.replace',{id:replacement.id,version:signed.version,recipientId:'cfo',recipient:address(1012),reason:'Already signed'},h.owner,409)
 assert.equal((await decision(h,replacement.links.owner,ownerCookie)).status,200)
 const certificate=await h.send(newPath+'/certificate.json',undefined,newCfo)
 assert.equal(certificate.status,200,certificate.text)
 assert.deepEqual(certificate.value.signers.map(r=>[r.slotId,r.email]),[['ceo',address(1001)],['cfo',address(1011)],['owner',h.auth.OWNER_EMAIL]])
 assert.equal(certificate.value.replacements[0].reason,'New authorized CFO')
 assert.equal(certificate.value.replacements[0].signing_position,2)
 const completion=(await h.db.prepare("SELECT recipient FROM p_mail WHERE proposal_id=? AND subject LIKE 'Agreement complete:%'").bind(replacement.id).all()).results
 assert.deepEqual(completion.map(r=>r.recipient).sort(),[address(1001),address(1011),h.auth.OWNER_EMAIL].sort())

}

export async function ownershipHandoffHttp(h){
 // A verified countersignature link does not retain the former owner's authority.
 const handoff=await recipientFixture(h,'Ownership changes before countersignature',roles(h.auth.OWNER_EMAIL)),handoffSessions={}
 for(const [id,path] of Object.entries(handoff.links))handoffSessions[id]=await verifyRecipient(h,path)
 assert.equal((await decision(h,handoff.links.ceo,handoffSessions.ceo)).status,200)
 assert.equal((await decision(h,handoff.links.cfo,handoffSessions.cfo)).status,200)
 const oldOwner=(await h.state()).actor,successorEmail=address(1020)
 const handoffSource=(await h.state()).proposals.find(r=>r.id===handoff.id)
 const shared=await h.cmd('template.save',{id:handoff.id,version:handoffSource.version,name:'Shared owner assignment',shared:true,shareConsent:true})
 assert.equal((await h.send('/auth/invite',{email:successorEmail,displayName:'Successor owner',role:'admin',returnTo:'/app'},h.owner)).status,202)
 const successorAdmin=await h.signIn(successorEmail),successorId=(await h.state(successorAdmin)).actor.id
 const replacement=await h.cmd('template.save',{id:handoff.id,version:handoffSource.version,templateId:shared.id,templateVersion:shared.version,name:'Shared owner assignment revised by admin'},successorAdmin)
 const sharedSnapshot=(await h.state(successorAdmin)).templates.find(t=>t.id===shared.id).snapshot
 assert.equal(sharedSnapshot.recipient_plan.find(r=>r.id==='owner').email,oldOwner.email,'an admin replacing a shared template keeps the active owner’s assignment')
 const freshOwner=await h.signIn(oldOwner.email)
 assert.equal((await h.send('/auth/operator/role',{operatorId:successorId,role:'owner'},freshOwner)).status,200)
 const successor=await h.signIn(successorEmail)
 assert.equal((await h.send('/auth/operator/role',{operatorId:oldOwner.id,role:'admin'},successor)).status,200)
 const beforeHandoff=await h.state(successor)
 const nextDraft=await h.cmd('template.start',{id:shared.id,version:replacement.version,clientId:handoff.offer.clientId},successor)
 const nextPlan=JSON.parse((await h.state(successor)).proposals.find(r=>r.id===nextDraft.id).recipient_plan)
 assert.equal(nextPlan.find(r=>r.id==='owner').email,null,'new drafts leave a former owner’s countersigner slot unfilled')
 const retained=(await h.db.prepare('SELECT * FROM p_recipient_signatures WHERE proposal_id=? ORDER BY slot_id').bind(handoff.id).all()).results
 const denied=await decision(h,handoff.links.owner,handoffSessions.owner)
 assert.equal(denied.status,403,denied.text)
 assert.match(denied.text,/Only the current owner countersigns/)
 assert.deepEqual((await h.db.prepare('SELECT * FROM p_recipient_signatures WHERE proposal_id=? ORDER BY slot_id').bind(handoff.id).all()).results,retained)
 assert.equal((await h.db.prepare('SELECT count(*) n FROM p_acceptances WHERE proposal_id=?').bind(handoff.id).first()).n,0,'former owner cannot finish the agreement')
 const awaiting=beforeHandoff.proposals.find(r=>r.id===handoff.id)
 assert.equal(awaiting.status,'sent')
 const replacementOwner=await h.cmd('signer.replace',{id:handoff.id,version:awaiting.version,recipientId:'owner',recipient:successorEmail,reason:'Ownership handoff'},successor)
 const currentOwnerPath=new URL(replacementOwner.shareUrl).pathname
 assert.equal((await h.send(handoff.links.owner+'/data.json',undefined,handoffSessions.owner)).status,410)
 assert.equal((await decision(h,currentOwnerPath,handoffSessions.owner)).status,401,'former owner verification cannot authorize the successor')
 const currentOwnerSession=await verifyRecipient(h,currentOwnerPath)
 assert.equal((await decision(h,currentOwnerPath,currentOwnerSession)).status,200)
 assert.equal((await h.state(successor)).proposals.find(r=>r.id===handoff.id).status,'accepted')
 assert.deepEqual((await h.db.prepare('SELECT slot_id,email FROM p_recipient_signatures WHERE proposal_id=? ORDER BY slot_id').bind(handoff.id).all()).results,[{slot_id:'ceo',email:address(1001)},{slot_id:'cfo',email:address(1002)},{slot_id:'owner',email:successorEmail}])
 const handoffMail=(await h.db.prepare("SELECT recipient FROM p_mail WHERE proposal_id=? AND subject LIKE 'Agreement complete:%'").bind(handoff.id).all()).results
 assert.deepEqual(handoffMail.map(r=>r.recipient).sort(),[address(1001),address(1002),successorEmail].sort())

}
export async function recipientRolesHttp(h){
 const setup=await h.mf.dispatchFetch(h.origin+'/setup',{method:'POST',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes',redirect:'manual'});assert.equal(setup.status,303)

 const plan=[roles(h.auth.OWNER_EMAIL)[0],{id:'finance',name:'CFO approver',email:address(1003),role:'approver',group:1},{id:'viewer',name:'Viewer',email:address(1004),role:'viewer',group:1},{id:'cc',name:'CC',email:address(1005),role:'cc',group:1}]
 const p=await recipientFixture(h,'Recipient roles',plan),sessions={}
 assert.equal(new Set(Object.values(p.links)).size,4)
 const unreminded=(await h.state()).proposals.find(r=>r.id===p.id)
 await h.cmd('reminder.configure',{id:p.id,version:unreminded.version,enabled:true,consent:true,timeZone:'UTC'},h.owner,409)

 for(const [id,path] of Object.entries(p.links)){
  const invitation=await h.send(path);assert.equal(invitation.status,200);assert.ok(!invitation.text.includes(p.offer.title))
  assert.equal((await h.send(path+'/data.json')).status,401)
  sessions[id]=await verifyRecipient(h,path)
  assert.equal((await h.send(path+'/data.json',undefined,sessions[id])).status,200)
 }
 for(const [id,path] of Object.entries(p.links))for(const other of Object.keys(p.links).filter(other=>other!==id)){
  const refused=await h.send(path+'/data.json',undefined,sessions[other])
  assert.equal(refused.status,401,other+' cannot read '+id+' with a different recipient session')
  assert.ok(!refused.text.includes(p.offer.title))
 }
 const shareRow=(await h.state()).proposals.find(r=>r.id===p.id),mailBefore=(await h.db.prepare('SELECT count(*) n FROM p_mail').first()).n
 await h.cmd('recipient.share',{id:p.id,version:shareRow.version,recipientName:'Shared viewer',recipientEmail:address(1006),embedOrigin:h.origin},h.owner,400)
 for(const embedOrigin of ['https://synthetic-platter.example/path','https://*.synthetic-platter.example']){
  const before=await h.state()
  await h.cmd('recipient.share',{id:p.id,version:shareRow.version,recipientName:'Refused framing',recipientEmail:address(4004),embedOrigin,shareConsent:true},h.owner,400)
  assert.deepEqual(await h.state(),before,'an inexact framing origin creates no viewing authority')
 }
 const shared=await h.cmd('recipient.share',{id:p.id,version:shareRow.version,recipientName:'Shared viewer',recipientEmail:address(1006),embedOrigin:h.origin,shareConsent:true})
 const sharedPath=new URL(shared.shareUrl).pathname
 assert.equal((await h.db.prepare('SELECT count(*) n FROM p_mail').first()).n,mailBefore,'sharing does not send an automatic invitation')
 const embedded=await h.send(sharedPath+'?embed=1');assert.equal(embedded.status,200);assert.equal(embedded.headers.get('content-security-policy').split(';').map(directive=>directive.trim()).find(directive=>directive.startsWith('frame-ancestors ')),'frame-ancestors '+h.origin);assert.ok(!embedded.text.includes(p.offer.title))
 for(const suffix of ['/data.json','/attachments/synthetic-platter-1','/media/synthetic-platter-1'])assert.equal((await h.send(sharedPath+suffix)).status,401)
 const sharedCookie=await verifyRecipient(h,sharedPath)
 assert.ok((await h.send(sharedPath+'?embed=1',undefined,sharedCookie)).text.includes(p.offer.title))
 assert.equal((await decision(h,sharedPath,sharedCookie)).status,403)
 const sharedState=(await h.state()).proposals.find(r=>r.id===p.id)
 await h.cmd('recipient.remove',{id:p.id,version:sharedState.version,recipientId:shared.recipientId})
 assert.equal((await h.send(sharedPath+'?embed=1',undefined,sharedCookie)).status,410)
 for(const id of ['viewer','cc','finance'])assert.equal((await decision(h,p.links[id],sessions[id])).status,403,id+' cannot sign')
 assert.equal((await decision(h,p.links.ceo,sessions.ceo,'one','recipient.approve')).status,403)
 assert.equal((await decision(h,p.links.finance,sessions.finance,'one','recipient.approve')).status,200)
 const before=(await h.state()).proposals.find(r=>r.id===p.id)
 await h.cmd('recipient.remove',{id:p.id,version:before.version,recipientId:'ceo'},h.owner,409)
 await h.cmd('recipient.remove',{id:p.id,version:before.version,recipientId:'viewer'})
 for(const door of ['', '/data.json','/download.pdf?optionId=one','/action?name=accept','/payment.json','/media/synthetic-platter-1']){
  const r=await h.send(p.links.viewer+door,door.includes('/action')||door==='/payment.json'?{}:undefined,sessions.viewer)
  assert.equal(r.status,410,door);assert.ok(!r.text.includes(p.offer.title))
 }
 assert.equal((await h.send(p.links.ceo+'/data.json',undefined,sessions.ceo)).status,200)
 assert.equal((await decision(h,p.links.ceo,sessions.ceo)).status,200)
 const negotiation=await recipientFixture(h,'Revocation during negotiation',[...roles(h.auth.OWNER_EMAIL),{id:'viewer',name:'Negotiated viewer',email:address(1004),role:'viewer',group:1}])
 let negotiated=(await h.state()).proposals.find(r=>r.id===negotiation.id)
 await h.cmd('proposal.negotiate',{...negotiation.offer,id:negotiation.id,version:negotiated.version,scope:'Revised approved scope'})
 negotiated=(await h.state()).proposals.find(r=>r.id===negotiation.id)
 await h.cmd('recipient.remove',{id:negotiation.id,version:negotiated.version,recipientId:'viewer'})
 negotiated=(await h.state()).proposals.find(r=>r.id===negotiation.id)
 assert.ok(!JSON.parse(negotiated.recipient_plan).some(r=>r.id==='viewer'))
 await h.cmd('proposal.approve',{id:negotiation.id,version:negotiated.version,revision:negotiated.revision})
 negotiated=(await h.state()).proposals.find(r=>r.id===negotiation.id)
 const replacement=await h.cmd('proposal.send',{id:negotiation.id,version:negotiated.version})
 assert.deepEqual(replacement.recipients.map(r=>r.id),['ceo','cfo','owner'],'a pending revision cannot resurrect a removed viewer')
 assert.equal((await h.send(negotiation.links.viewer)).status,410)
 const memberEmail=address(4000)
 await h.send('/auth/invite',{email:memberEmail,displayName:'Unprivileged member',role:'member',returnTo:'/app'},h.owner)
 const member=await h.signIn(memberEmail)
 const beforeDenied=await h.state()
 await h.cmd('recipient.share',{id:p.id,version:beforeDenied.proposals.find(r=>r.id===p.id).version,recipientName:'Refused viewer',recipientEmail:address(4001),shareConsent:true},member,403)
 await h.cmd('recipient.save',{id:p.id,version:beforeDenied.proposals.find(r=>r.id===p.id).version,recipients:roles(h.auth.OWNER_EMAIL)},member,403)
 assert.deepEqual(await h.state(),beforeDenied,'non-owner recipient operations make no writes')
 // Give both people ordinary Send scope so the recipient authority floor is the refusal.
 await h.cmd('proposal.share',{id:p.id,collaboratorEmail:memberEmail})
 const adminEmail=address(4002)
 await h.send('/auth/invite',{email:adminEmail,displayName:'Native administrator',role:'admin',returnTo:'/app'},h.owner)
 const admin=await h.signIn(adminEmail)
 const authority=await h.cmd('proposal.prepare',{...p.offer,title:'Owner recipient authority'})
 const authorityPlan=[plan[0],plan[2]]
 const configuredAuthority=await h.cmd('recipient.save',{id:authority.id,version:1,recipients:authorityPlan})
 await h.cmd('proposal.share',{id:authority.id,collaboratorEmail:memberEmail})
 await h.cmd('proposal.approve',{id:authority.id,version:configuredAuthority.version,revision:configuredAuthority.revision})
 const key=await h.cmd('agent.create',{label:'Synthetic recipient authority'})
 const readAuthority=()=>Promise.all(['p_proposals','p_revisions','p_shares','p_mail','p_audit'].map(table=>h.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all().then(result=>result.results)))
 const refusedWithoutWrites=async action=>{const before=await readAuthority();await action();assert.deepEqual(await readAuthority(),before,'refused recipient authority changes no record, invitation or mail')}
 for(const actor of [member,admin]){
  await refusedWithoutWrites(()=>h.cmd('recipient.save',{id:authority.id,version:configuredAuthority.version+1,recipients:authorityPlan},actor,403))
  await refusedWithoutWrites(()=>h.cmd('proposal.send',{id:authority.id,version:configuredAuthority.version+1},actor,403))
 }
 const ownerInvitations=await h.cmd('proposal.send',{id:authority.id,version:configuredAuthority.version+1})
 assert.deepEqual(ownerInvitations.recipients.map(recipient=>recipient.id),['ceo','viewer'])
 const sentAuthority=(await h.state()).proposals.find(row=>row.id===authority.id)
 const actions=[
  ['recipient.share',{id:authority.id,version:sentAuthority.version,recipientName:'Refused viewer',recipientEmail:address(4003),shareConsent:true,embedOrigin:h.origin}],
  ['recipient.remove',{id:authority.id,version:sentAuthority.version,recipientId:'viewer'}],
  ['proposal.send',{id:authority.id,version:sentAuthority.version}],
 ]
 for(const [name,input] of actions){
  for(const actor of [member,admin])await refusedWithoutWrites(()=>h.cmd(name,input,actor,403))
  await refusedWithoutWrites(async()=>assert.equal((await h.send('/api/platter/agent/command',{name,input},'',{authorization:'Bearer '+key.token})).status,403,'an owner-bound drafting key has no recipient authority'))
 }
 await refusedWithoutWrites(async()=>assert.equal((await h.send('/api/platter/agent/command',{name:'recipient.save',input:{id:authority.id,version:sentAuthority.version,recipients:authorityPlan}},'',{authorization:'Bearer '+key.token})).status,403))
 await h.cmd('agent.revoke',{id:key.id})
 assert.equal((await h.send('/api/platter/agent/command',{name:'recipient.share',input:actions[0][1]},'',{authorization:'Bearer '+key.token})).status,401,'a revoked key cannot regain invitation authority')
 const viewerInvitation=new URL(ownerInvitations.recipients.find(recipient=>recipient.id==='viewer').shareUrl).pathname
 const authorityViewer=await verifyRecipient(h,viewerInvitation)
 assert.equal((await h.send(viewerInvitation+'/data.json',undefined,authorityViewer)).status,200,'refused revocation leaves the owner invitation intact')
 await h.cmd('recipient.remove',{id:authority.id,version:sentAuthority.version,recipientId:'viewer'})
 assert.equal((await h.send(viewerInvitation+'/data.json',undefined,authorityViewer)).status,410,'the owner revokes the same invitation')
 const original=(await h.state()).proposals.find(row=>row.id===authority.id)
 const duplicate=await h.cmd('proposal.duplicate',{id:authority.id,version:original.version,clientId:p.offer.clientId})
 const copiedAuthority=(await h.state()).proposals.find(row=>row.id===duplicate.id)
 assert.deepEqual(JSON.parse(copiedAuthority.recipient_plan),[{...plan[0],email:null}],'a duplicate copies the role without mailbox authority')
 assert.equal((await h.db.prepare('SELECT count(*) n FROM p_shares WHERE proposal_id=?').bind(duplicate.id).first()).n,0)
 assert.equal((await h.db.prepare('SELECT count(*) n FROM p_mail WHERE proposal_id=?').bind(duplicate.id).first()).n,0)
 await h.cmd('proposal.approve',{id:duplicate.id,version:copiedAuthority.version,revision:copiedAuthority.revision})
 await h.cmd('proposal.send',{id:duplicate.id,version:copiedAuthority.version+1},h.owner,409)
 for(const missingRole of ['signer','approver','countersigner']){
  const blank=await h.cmd('proposal.prepare',{...p.offer,title:'Unfilled '+missingRole})
  const plan=[...roles(h.auth.OWNER_EMAIL),{id:'finance',name:'Finance approval',email:address(1003),role:'approver',group:1}].map(r=>r.role===missingRole?{...r,email:null}:r)
  const configured=await h.cmd('recipient.save',{id:blank.id,version:1,recipients:plan})
  await h.cmd('proposal.approve',{id:blank.id,version:configured.version,revision:configured.revision})
  await h.cmd('proposal.send',{id:blank.id,version:configured.version+1},h.owner,409)
  assert.equal((await h.db.prepare('SELECT count(*) n FROM p_shares WHERE proposal_id=?').bind(blank.id).first()).n,0,missingRole+' slot prevents every invitation')
 }
}

export async function templateSigningRolesHttp(h){
 const postForm=(path,fields)=>h.mf.dispatchFetch(h.origin+path,{method:'POST',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields),redirect:'manual'})
 const setup=await postForm('/setup',{confirm:'yes'});assert.equal(setup.status,303)
 const client=await h.cmd('client.save',{name:'Synthetic Platter',email:address(1000)})
 const source=await h.cmd('proposal.prepare',{clientId:client.id,title:'Role slot source',scope:'Exact leadership agreement.',optionOne:'Studio',priceOne:'2500',optionTwo:'Campaign',priceTwo:'4200',depositPercent:'25'})
 const plan=roles(h.auth.OWNER_EMAIL).map(r=>r.id==='ceo'?{...r,name:'Client signer'}:r.id==='cfo'?{...r,name:'Client CFO',role:'approver'}:r)
 const pricing=(await h.state()).proposals.find(r=>r.id===source.id).internalPricing
 const cost=await h.cmd('pricing.cost',{id:source.id,version:1,lineKey:pricing.lines[0].key,unitCost:'80'})
 const configured=await h.cmd('recipient.save',{id:source.id,version:cost.version,recipients:plan})
 assert.equal((await h.state()).proposals.find(r=>r.id===source.id).internalPricing.lines[0].unitCostCents,8000,'adding recipient roles preserves private cost records')
 const document={version:1,blocks:[
  {id:'client-signature',type:'signature',title:'Client signature',text:'',recipientRole:'client'},
  {id:'client-po',type:'field',title:'Client purchase order',text:'',recipientRole:'slot',recipientId:'ceo',fieldKind:'text',required:true},
  {id:'cfo-date',type:'field',title:'CFO approval date',text:'',recipientRole:'slot',recipientId:'cfo',fieldKind:'date',required:true},
  {id:'owner-signature',type:'signature',title:'Owner signature',text:'',recipientRole:'slot',recipientId:'owner'},
 ]}
 const beforePublication=(await h.state()).templates
 let version=configured.version
 for(const extra of [
  {id:'extra-signature',type:'signature',title:'Extra signature',text:'',recipientRole:'slot',recipientId:'missing-role'},
  {id:'extra-field',type:'field',title:'Unassigned billing reference',text:'',recipientRole:'slot',recipientId:'missing-role',fieldKind:'text',required:true},
 ]){
  const unassigned=await h.cmd('proposal.document',{id:source.id,version,document:{...document,blocks:[...document.blocks,extra]}})
  version=unassigned.version
  const refused=await h.cmd('template.save',{id:source.id,version,name:'Leadership roles'},h.owner,400)
  assert.match(refused.error,new RegExp('Assign field '+extra.title+' to a required recipient slot'))
  assert.deepEqual((await h.state()).templates,beforePublication,'an unassigned field blocks template publication')
 }
 const fieldRevision=await h.cmd('proposal.document',{id:source.id,version,document})
 const proposalPage=await h.send('/app/proposal?id='+source.id,undefined,h.owner)
 assert.equal(proposalPage.status,200,proposalPage.text)
 assert.match(proposalPage.text,/To preassign the owner countersigner, enter your mailbox in that slot/)
 const published=await postForm('/app/action?name=template.save&returnTo=%2Fapp%2Fproposal',{id:source.id,version:fieldRevision.version,name:'Leadership roles'})
 assert.equal(published.status,200,await published.text())
 const template=(await h.state()).templates.find(t=>t.name==='Leadership roles')
 assert.ok(template)
 const library=await h.send('/app',undefined,h.owner)
 assert.equal(library.status,200,library.text)
 for(const label of ['Signing roles','Client signer','Client CFO','Client approver','Owner countersigner','Preassigned to','CFO approval date','Client purchase order'])assert.ok(library.text.includes(label),label)
 const start=await postForm('/app/action?name=template.start&returnTo=%2Fapp',{id:template.id,version:template.version,clientId:client.id})
 assert.equal(start.status,303,await start.text())
 const startedId=new URL(start.headers.get('location'),h.origin).searchParams.get('id')
 const readDraft=async (id=startedId)=>(await h.state()).proposals.find(r=>r.id===id)
 const original=await readDraft()
 const copied=plan.map(r=>r.role==='countersigner'?r:{...r,email:null})
 const boundDocument={...document,blocks:document.blocks.map(b=>b.recipientRole==='client'?{...b,recipientRole:'slot',recipientId:'ceo'}:b)}
 assert.deepEqual(JSON.parse(original.recipient_plan),copied)
 assert.deepEqual(original.document,boundDocument)
 const invitationCount=async()=> (await h.db.prepare('SELECT count(*) n FROM p_shares WHERE proposal_id=?').bind(startedId).first()).n
 assert.equal(await invitationCount(),0,'starting the template creates no invitations')
 const beforePreview=await h.state()
 for(const [id,own,other] of [['ceo','Client purchase order','CFO approval date'],['cfo','CFO approval date','Client purchase order']]){
  const preview=await h.send('/app/preview/client?id='+startedId+'&revision='+original.revision+'&recipientId='+id,undefined,h.owner)
  assert.equal(preview.status,200,preview.text);assert.ok(preview.text.includes(own));assert.ok(!preview.text.includes(other))
  assert.match(preview.text,/fieldset disabled/)
  assert.equal((await h.send('/app/preview/client/action?id='+startedId+'&revision='+original.revision+'&recipientId='+id,{},h.owner)).status,403)
 }
 assert.deepEqual(await h.state(),beforePreview,'recipient previews create no revision, decision, invitation, mail or tracking')
 const cfoFirst=plan.map(r=>({...r,group:r.id==='cfo'?1:r.id==='ceo'?2:r.group}))
 const changedRoles=await h.cmd('recipient.save',{id:source.id,version:fieldRevision.version,recipients:cfoFirst})
 const changedDocument={...document,blocks:document.blocks.map(b=>b.id==='client-po'?{...b,recipientId:'cfo'}:b)}
 const edited=await h.cmd('proposal.document',{id:source.id,version:changedRoles.version,document:changedDocument})
 const changedTemplate=await h.cmd('template.save',{id:source.id,version:edited.version,templateId:template.id,templateVersion:template.version,name:'Updated leadership roles'})
 const later=await h.cmd('template.start',{id:template.id,version:changedTemplate.version,clientId:client.id})
 const laterDraft=await readDraft(later.id)
 assert.deepEqual(JSON.parse(laterDraft.recipient_plan),cfoFirst.map(r=>r.role==='countersigner'?r:{...r,email:null}))
 assert.deepEqual(laterDraft.document,{...boundDocument,blocks:boundDocument.blocks.map(b=>b.id==='client-po'?{...b,recipientId:'cfo'}:b)})
 const addedSigner={id:'second-signer',name:'Second client signer',role:'signer',email:null,group:1}
 const reordered=await h.cmd('recipient.save',{id:later.id,version:laterDraft.version,recipients:[addedSigner,...JSON.parse(laterDraft.recipient_plan)]})
 const secondSignerPreview=await h.send('/app/preview/client?id='+later.id+'&revision='+reordered.revision+'&recipientId='+addedSigner.id,undefined,h.owner)
 assert.equal(secondSignerPreview.status,200,secondSignerPreview.text)
 assert.doesNotMatch(secondSignerPreview.text,/Client signature/,'reordering signers does not silently reassign the template’s signature')
 const retained=await readDraft()
 assert.deepEqual(JSON.parse(retained.recipient_plan),copied)
 assert.deepEqual(retained.document,boundDocument)
 const signerOnly=await h.cmd('recipient.save',{id:startedId,version:retained.version,recipients:[plan[0],...copied.slice(1)]})
 await h.cmd('proposal.approve',{id:startedId,version:signerOnly.version,revision:signerOnly.revision})
 const refused=await h.cmd('proposal.send',{id:startedId,version:signerOnly.version+1},h.owner,409)
 assert.match(refused.error,/Fill every required recipient slot before sending: Client CFO/)
 assert.equal(await invitationCount(),0,'the empty CFO role blocks every invitation')
 assert.equal((await h.db.prepare('SELECT count(*) n FROM p_mail WHERE proposal_id=?').bind(startedId).first()).n,0)
 const filled=await h.cmd('recipient.save',{id:startedId,version:signerOnly.version+1,recipientId:'cfo',recipientName:'Client CFO',recipientEmail:plan[1].email,recipientRole:'approver',recipientGroup:2})
 assert.deepEqual(JSON.parse((await readDraft()).recipient_plan),plan)
 await h.cmd('proposal.approve',{id:startedId,version:filled.version,revision:filled.revision})
 const invitations=await h.cmd('proposal.send',{id:startedId,version:filled.version+1})
 const paths=Object.fromEntries(invitations.recipients.map(r=>[r.id,new URL(r.shareUrl).pathname])),verified={}
 for(const [id,path] of Object.entries(paths))verified[id]=await verifyRecipient(h,path)
 const clientFields={'signature:client-signature':'Synthetic signer','field:client-po':'synthetic-platter-2001'}
 const cfoFields={'field:cfo-date':'2026-12-02'}
 const ownerFields={'signature:owner-signature':'Synthetic signer'}
 assert.equal((await decision(h,paths.cfo,verified.cfo,'one','recipient.approve',cfoFields)).status,409,'the CFO waits for the signer')
 assert.equal((await decision(h,paths.owner,verified.owner,'one','accept',ownerFields)).status,409,'the owner waits for the client')
 assert.equal((await decision(h,paths.ceo,verified.ceo)).status,400,'missing required own field refuses signing')
 assert.equal((await decision(h,paths.ceo,verified.ceo,'one','accept',{...clientFields,...cfoFields})).status,400,'a signer cannot fill another slot')
 assert.equal((await decision(h,paths.ceo,verified.ceo,'one','accept',clientFields)).status,200)
 assert.equal((await decision(h,paths.owner,verified.owner,'one','accept',ownerFields)).status,409,'the owner still waits for the CFO')
 const cfoPage=await h.send(paths.cfo,undefined,verified.cfo)
 assert.equal(cfoPage.status,200,cfoPage.text)
 assert.match(cfoPage.text,/name="field:cfo-date" type="date"/)
 assert.match(cfoPage.text,/id="platter-acceptance" method="post" action="[^"]+name=recipient\.approve/)
 assert.equal((await decision(h,paths.cfo,verified.cfo,'one','recipient.approve')).status,400,'the CFO must fill the assigned field')
 assert.equal((await decision(h,paths.cfo,verified.cfo,'one','recipient.approve',cfoFields)).status,200)
 assert.equal((await readDraft()).status,'sent','CFO approval does not complete the agreement')
 assert.equal((await decision(h,paths.owner,verified.owner,'one','accept',ownerFields)).status,200)
 const agreement=await h.send(paths.ceo+'/data.json',undefined,verified.ceo)
 assert.equal(agreement.status,200,agreement.text)
 assert.equal(agreement.value.status,'accepted')
 assert.deepEqual(agreement.value.acceptance.fieldValues,{'client-signature':'Synthetic signer','client-po':'synthetic-platter-2001','cfo-date':'2026-12-02','owner-signature':'Synthetic signer'})
 const certificate=await h.send(paths.ceo+'/certificate.json',undefined,verified.ceo)
 assert.equal(certificate.status,200,certificate.text)
 assert.deepEqual(certificate.value.signers.map(r=>[r.slotId,r.role]),[['ceo','signer'],['cfo','approver'],['owner','countersigner']])

 // Simulate a template saved before default Client fields were bound to named slots.
 const legacy=await h.cmd('template.save',{id:source.id,version:edited.version,name:'Legacy locked signing role'})
 await h.db.prepare("UPDATE p_personal_templates SET snapshot=json_set(snapshot,'$.document.blocks[0]',json(?)) WHERE id=?")
  .bind(JSON.stringify(changedDocument.blocks[0]),legacy.id).run()
 const locked=await h.cmd('template.locks',{id:legacy.id,version:legacy.version,sections:['block:client-signature']})
 const legacyDraft=await h.cmd('template.start',{id:legacy.id,version:locked.version,clientId:client.id})
 const readLegacy=await readDraft(legacyDraft.id)
 assert.deepEqual(readLegacy.document.blocks[0],boundDocument.blocks[0])
 const legacyInput={id:legacyDraft.id,version:readLegacy.version,templateId:legacy.id,templateVersion:locked.version,name:'Replaced legacy signing role'}
 await h.cmd('template.save',legacyInput)
 const reassigned=await h.cmd('proposal.document',{id:source.id,version:edited.version,document:{...changedDocument,blocks:changedDocument.blocks.map(b=>b.id==='client-signature'?{...b,recipientRole:'slot',recipientId:'cfo'}:b)}})
 await h.cmd('template.save',{...legacyInput,id:source.id,version:reassigned.version,templateVersion:locked.version+1},h.owner,403)
}
export async function recipientWithdrawalHttp(h){
 const p=await recipientFixture(h,'Partly signed withdrawal',[...roles(h.auth.OWNER_EMAIL),
  {id:'finance',name:'CFO approver',email:address(1003),role:'approver',group:1},
  {id:'viewer',name:'Viewer',email:address(1004),role:'viewer',group:1},
  {id:'cc',name:'CC',email:address(1005),role:'cc',group:1},
 ])
 const sharingRow=(await h.state()).proposals.find(r=>r.id===p.id)
 const shared=await h.cmd('recipient.share',{id:p.id,version:sharingRow.version,recipientName:'Shared viewer',recipientEmail:address(1006),embedOrigin:h.origin,shareConsent:true})
 p.links.shared=new URL(shared.shareUrl).pathname
 const sessions={}
 for(const [id,path] of Object.entries(p.links))sessions[id]=await verifyRecipient(h,path)
 const cookie=sessions.ceo
 assert.equal((await decision(h,p.links.ceo,cookie)).status,200)
 const before=(await h.db.prepare('SELECT * FROM p_recipient_signatures WHERE proposal_id=?').bind(p.id).all()).results
 const row=(await h.state()).proposals.find(r=>r.id===p.id)
 await h.cmd('proposal.withdraw',{id:p.id,version:row.version,reason:'Offer withdrawn',notice:true})
 const mail=(await h.db.prepare("SELECT recipient FROM p_mail WHERE proposal_id=? AND subject LIKE 'Proposal withdrawn:%'").bind(p.id).all()).results
 assert.deepEqual(mail.map(r=>r.recipient).sort(),[address(1001),address(1002),h.auth.OWNER_EMAIL,address(1003),address(1004),address(1005),address(1006)].sort())
 assert.deepEqual((await h.db.prepare('SELECT * FROM p_recipient_signatures WHERE proposal_id=?').bind(p.id).all()).results,before)
 assert.ok((await h.db.prepare('SELECT voided_at FROM p_void_signatures WHERE proposal_id=? AND revision=?').bind(p.id,p.revision).first()).voided_at)
 for(const [id,path] of Object.entries(p.links))for(const door of ['', '/data.json','/download.pdf?optionId=one','/agreement.pdf','/certificate.json','/certificate.pdf','/payment.json','/payment-status.json','/payment-consent.json','/action?name=accept','/action?name=recipient.approve','/action?name=code.request','/action?name=code.verify','/attachments/synthetic-platter-1','/media/synthetic-platter-1']){
  const r=await h.send(path+door,door.includes('/action')||door.includes('/payment')?{code:'123456',consent:true,optionId:'one',name:'Signer'}:undefined,sessions[id])
  assert.equal(r.status,410,id+' '+door);for(const content of [p.offer.title,p.offer.scope,p.offer.optionOne,'2500'])assert.ok(!r.text.includes(content),door+' leaks no proposal')
 }
 assert.equal((await h.db.prepare('SELECT count(*) n FROM p_acceptances WHERE proposal_id=?').bind(p.id).first()).n,0)
 const withdrawn=(await h.state()).proposals.find(r=>r.id===p.id)
 const revised=await h.cmd('proposal.negotiate',{...p.offer,id:p.id,version:withdrawn.version,scope:'Corrected leadership agreement.'})
 await h.cmd('proposal.send',{id:p.id,version:revised.version},h.owner,409)
 await h.cmd('proposal.approve',{id:p.id,version:revised.version,revision:revised.revision})
 const reissued=await h.cmd('proposal.send',{id:p.id,version:revised.version+1})
 assert.deepEqual(reissued.recipients.map(r=>r.id).sort(),Object.keys(p.links).filter(id=>id!=='shared').concat(shared.recipientId).sort())
 for(const invitation of reissued.recipients){
  const path=new URL(invitation.shareUrl).pathname
  assert.ok(!Object.values(p.links).includes(path),'reissue creates a fresh link for every recipient')
  const oldId=invitation.id===shared.recipientId?'shared':invitation.id
  assert.equal((await h.send(path+'/data.json',undefined,sessions[oldId])).status,401,'old recipient sessions confer no reissued authority')
  const fresh=await verifyRecipient(h,path)
  assert.equal((await h.send(path+'/data.json',undefined,fresh)).value.scope,'Corrected leadership agreement.')
  assert.equal((await h.send(p.links[oldId]+'/data.json',undefined,sessions[oldId])).status,410,'reissue never revives a withdrawn link')
 }
 assert.deepEqual((await h.db.prepare('SELECT * FROM p_recipient_signatures WHERE proposal_id=?').bind(p.id).all()).results,before,'reissue retains the earlier void signature')
}
export async function recipientExpiryHttp(h){
 const worker=await h.mf.getWorker(),fire=async at=>worker.scheduled({scheduledTime:new Date(at),cron:'*/15 * * * *'})
 await fire('2035-03-01T15:00:00Z')
 const p=await recipientFixture(h,'Multi signer expiry',roles(h.auth.OWNER_EMAIL))
 const sessions={};for(const [id,path] of Object.entries(p.links))sessions[id]=await verifyRecipient(h,path)
 assert.equal((await decision(h,p.links.ceo,sessions.ceo)).status,200)
 let row=(await h.state()).proposals.find(r=>r.id===p.id)
 await h.cmd('expiry.set',{id:p.id,version:row.version,mode:'days',days:14,warningDays:1})
 await fire('2035-03-14T15:00:00Z');await fire('2035-03-14T15:00:00Z')
 const mail=(await h.db.prepare("SELECT recipient,body FROM p_mail WHERE proposal_id=? AND subject LIKE 'Expiry warning:%'").bind(p.id).all()).results
 assert.deepEqual(mail.map(r=>r.recipient).sort(),[address(1002),h.auth.OWNER_EMAIL].sort())
 for(const m of mail){const id=m.recipient===address(1002)?'cfo':'owner';assert.ok(m.body.includes(p.links[id]));assert.ok(!m.body.includes(p.links.ceo))}
 await fire('2035-03-15T15:00:00Z')
 for(const [id,path] of Object.entries(p.links))sessions[id]=await verifyRecipient(h,path)
 for(const [id,path] of Object.entries(p.links))assert.match((await h.send(path,undefined,sessions[id])).text,/This proposal has expired/)
 row=(await h.state()).proposals.find(r=>r.id===p.id)
 await h.cmd('expiry.set',{id:p.id,version:row.version,mode:'date',date:'2035-03-22',warningDays:1})
 for(const [id,path] of Object.entries(p.links)){const r=await h.send(path,undefined,sessions[id]);assert.equal(r.status,200);assert.ok(!r.text.includes('This proposal has expired'))}
}
