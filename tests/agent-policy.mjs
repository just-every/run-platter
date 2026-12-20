import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMigrations } from './d1-template.mjs'
import { harness } from './harness.mjs'

const built = { entry:'dist/server/index.js', assetsDirectory:'dist/client', outboundService:()=>assert.fail('Unexpected outbound request') }
const readWrite = ['proposals.read','proposals.write']
const input = { title:'Studio', scope:'Studio shoot', optionOne:'Day', priceOne:'2400', optionTwo:'Week', priceTwo:'4200', depositPercent:25 }
const rest = '/api/platter/v1', agent = '/api/platter/agent'
function doors(h) {
 const issue = async (path,scopes,options={},status=200) => {
  const body = {label:'Synthetic',scopes,...options}
  const r = await h.send(path===rest?rest+'/keys':'/api/platter/command',path===rest?body:{name:'agent.create',input:body},h.owner)
  assert.equal(r.status,status)
  return r.value
 }
 const request = async (key,path,body,status=200) => {
  const r = await h.send(path,body,'',{authorization:'Bearer '+key.token})
  assert.equal(r.status,status,path)
  return r.value
 }
 const command = (key,name,input,status)=>request(key,agent+'/command',{name,input},status)
 const tool = async (key,name,args={},error) => {
  const {result} = await request(key,agent+'/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})
  const text = result.content[0].text
  if(error){assert.equal(result.isError,true);assert.match(text,error);return}
  assert.ok(!result.isError,name)
  return JSON.parse(text)
 }
 return {issue,request,command,tool}
}

export async function credentialLifetime(t) {
 const h = await harness(built)
 t.after(()=>h.close())
 const {issue,request,command,tool} = doors(h)
 const {id:clientId} = await h.cmd('client.save',{name:'Studio',email:'studio@example.test'})
 const template = {templateId:'starter:agency',templateVersion:1,clientId}
 const now = Date.now(), day = 86400000, expiresAt = now+32*day
 const tick = async at=>(await h.mf.getWorker()).scheduled({scheduledTime:new Date(at),cron:'*/15 * * * *'})
 const pair = async options=>[await issue(agent,readWrite,options),await issue(rest,readWrite,options)]
 const durable = await pair({review:'policy'}), timed = await pair({expiresAt})
 assert.deepEqual([...durable,...timed].map(k=>k.expiresAt),[null,null,expiresAt,expiresAt])
 const other=await harness(built)
 t.after(()=>other.close())
 await doors(other).request(durable[0],agent+'/context',undefined,401)
 await doors(other).request(durable[1],rest+'/proposals',undefined,401)
 const readers=await Promise.all([agent,rest].map(door=>issue(door,['proposals.read'],{expiresAt:null})))
 for(const door of [agent,rest]){
  for(const bad of [0,now,'tomorrow',expiresAt+0.5])await issue(door,readWrite,{expiresAt:bad},400)
  await issue(door,['proposals.write','approve'],{},400)
  await issue(door,[],{},400)
 }
 const exercise = async ([a,r],status=200)=>{
  await request(a,agent+'/context',undefined,status)
  await command(a,'proposal.prepare',template,status)
  const mcp=(name,args)=>request(a,agent+'/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},status)
  const made=await mcp('prepare_from_template',template)
  if(status===200){
   const {id}=JSON.parse(made.result.content[0].text)
   assert.equal((await tool(a,'read_proposal',{id})).prepared_by,'agent:'+a.id)
  }else await mcp('search_proposals',{})
  await request(r,rest+'/proposals',undefined,status)
  await request(r,rest+'/proposals',template,status)
 }
 await tick(now+31*day)
 await request(readers[0],agent+'/context')
 await request(readers[1],rest+'/proposals')
 await command(readers[0],'proposal.prepare',template,403)
 await request(readers[1],rest+'/proposals',template,403)
 await tool(readers[0],'prepare_from_template',template,/403/)
 await exercise(durable)
 await tick(expiresAt-1)
 await exercise(timed)
 await tick(expiresAt)
 await exercise(timed,401)
 await tick(now)
 await exercise(timed,401)
 await exercise(durable)
 await request(durable[1],agent+'/context',undefined,403)
 await request(durable[0],rest+'/proposals',undefined,401)
 const rows=(await h.state()).proposals
 assert.equal(rows.length,9)
 assert.ok(rows.every(p=>p.approval.required&&!p.approval.complete))
 await h.cmd('approval.policy',{version:0,required:false,defaultRole:'owner'})
 for(const p of (await h.state()).proposals)assert.equal(p.approval.required,timed.some(k=>'agent:'+k.id===p.prepared_by))
 const page=await tool(durable[0],'search_proposals',{limit:1})
 assert.equal(page.nextOffset,1)
 assert.notEqual((await tool(durable[0],'search_proposals',{limit:1,offset:page.nextOffset})).proposals[0].id,page.proposals[0].id)
 await h.cmd('agent.revoke',{id:durable[0].id})
 assert.equal((await h.send(rest+'/keys/'+durable[1].id+'/revoke',{},h.owner)).status,200)
 await exercise(durable,401)
 const replacement=await pair({expiresAt:null})
 await request(replacement[0],agent+'/context')
 await request(replacement[1],rest+'/proposals')
 await command(replacement[0],'agent.stop',{confirm:true},403)
 await h.cmd('agent.stop',{confirm:true})
 await exercise(replacement,401)
 assert.equal((await h.state()).proposals.length,9)
}

export async function bookingPolicy(t) {
 const root=await mkdtemp(join(tmpdir(),'platter-policy-'))
 let h=await harness({...built,root,unclaimed:true})
 t.after(async()=>{await h.close();await rm(root,{recursive:true,force:true})})
 await applyMigrations(h.db)
 await h.close()
 h=await harness({...built,root})
 let {issue,request,command,tool}=doors(h)
 await h.cmd('approval.policy',{version:0,required:false,defaultRole:'owner'})
 const pair={installationId:'studio_1',bookingId:'booking_5'}
 const writer=await issue(rest,['proposals.write'],{bookingInstallationId:pair.installationId,review:'policy'})
 const agentKey=await issue(agent,[...readWrite,'catalog.read','clients.write','discovery.write','requests.write'],{review:'policy'})
 const finance=await issue(agent,['settlements.read'])
 await tool(finance,'read_proposal',{id:'unknown'},/403/)
 const {result}=await request(finance,agent+'/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'})
 assert.deepEqual(result.tools.map(t=>t.name),['read_settlements'])
 const client=await tool(agentKey,'create_client',{name:'Studio',email:'studio@example.test'})
 await h.cmd('catalog.save',{sku:'DAY',name:'Day',unit:'day',unitPrice:'2400',unitCost:'900'})
 const catalog=await tool(agentKey,'read_catalog')
 const lookup=await issue(rest,['clients.read','catalog.read','templates.read'])
 assert.deepEqual(await request(lookup,rest+'/catalog'),catalog)
 assert.deepEqual(await request(lookup,rest+'/clients'),[{id:client.id,name:'Studio'}])
 assert.equal((await request(lookup,rest+'/starters'))[0].id,'starter:agency')
 await request(writer,rest+'/clients',undefined,403)
 assert.equal(catalog.items[0].unitCents,240000)
 assert.doesNotMatch(JSON.stringify(catalog),/cost|90000/i)
 assert.deepEqual((await tool(agentKey,'search_proposals',pair)).proposals,[])
 const {id}=await tool(agentKey,'prepare_from_notes',{discoveryClientId:client.id,discoveryTitle:'Studio',discoveryDeposit:25,discoveryNotes:'[01:02] DAY'})
 const link={...pair,action:'link',revision:1,version:1,originVersion:0}, path=rest+'/proposals/'+id+'/origin'
 const linked=await request(writer,path,link)
 assert.deepEqual((await tool(agentKey,'search_proposals',pair)).proposals,[{id,originVersion:1}])
 const draft=await tool(agentKey,'read_proposal',{id})
 assert.deepEqual([draft.approval.required,draft.approval.complete,draft.approved_by,draft.prepared_by],[false,true,null,'agent:'+agentKey.id])
 const revision={...input,id,version:1,clientId:client.id}
 await command(agentKey,'proposal.revise',{...revision,clientId:'other'},403)
 await command(agentKey,'proposal.revise',{...revision,recipientPlan:[{role:'signer'}]},403)
 for(const name of ['agent.create','proposal.approve','proposal.send','proposal.accept','signer.replace','payment.record','payment.refund','approval.policy'])await command(agentKey,name,{id},403)
 await tool(agentKey,'read_settlements',{id},/403/)
 await request(finance,agent+'/context',undefined,403)
 await h.cmd('approval.rule',{version:1,position:0,name:'Price review',condition:{kind:'totalOver',currency:'USD',cents:100000},approvers:['role:owner']})
 const revised=await tool(agentKey,'revise_proposal',revision)
 assert.equal(revised.revision,2)
 const queued=await tool(agentKey,'request_send',{id,revision:2})
 await h.close()
 h=await harness({...built,root,owner:h.owner,auth:h.auth,origin:h.origin})
 ;({issue,request,command,tool}=doors(h))
 assert.deepEqual(await request(writer,path,link),linked)
 assert.deepEqual(await tool(agentKey,'request_send',{id,revision:2}),queued)
 await command(agentKey,'proposal.revise',revision,409)
 const held=await tool(agentKey,'read_proposal',{id})
 assert.equal(held.approval.complete,false)
 assert.equal(held.approval.steps[0].canApprove,false)
 assert.equal(held.approval.steps[0].name,'Price review')
 await h.cmd('proposal.approve',revised)
 const approved=await tool(agentKey,'read_proposal',{id})
 assert.equal(approved.approved_by,h.auth.OWNER_EMAIL)
 assert.equal(approved.prepared_by,'agent:'+agentKey.id)
 // Pre-existing acceptance fixture at the exact approved revision. No invitation or signer session.
 await h.db.batch([
  h.db.prepare(`INSERT INTO p_acceptances(proposal_id,revision,snapshot,name,email,option_id,total_cents,deposit_cents,accepted_at,consent,currency)
   SELECT proposal_id,revision,snapshot,'Synthetic signer','studio@example.test','one',240000,60000,?,'fixture',currency FROM p_revisions WHERE proposal_id=? AND revision=2`).bind(Date.now(),id),
  h.db.prepare("UPDATE p_proposals SET status='accepted',version=version+1 WHERE id=? AND status='approved'").bind(id),
 ])
 const receipt={id,requestId:crypto.randomUUID(),method:'wire',amount:'600',receivedOn:'2026-12-01',reference:'Synthetic',consent:true}
 await command(agentKey,'payment.record',receipt,403)
 await h.cmd('payment.record',receipt)
 const accepted=await tool(agentKey,'read_proposal',{id}), evidence=await tool(finance,'read_settlements',{id})
 assert.equal(accepted.acceptance.name,undefined)
 assert.equal(accepted.acceptance.email,undefined)
 const [agreement]=evidence.agreements
 assert.deepEqual([agreement.revision,agreement.totalCents,agreement.netReceivedCents,agreement.outstandingCents],[2,240000,60000,180000])
 assert.deepEqual(agreement.origin,accepted.origin)
 assert.equal(agreement.origin.current.actorId,'agent:'+writer.id)
 assert.doesNotMatch(JSON.stringify(evidence),/signer|studio@example|Synthetic/)
 const reader=await issue(rest,['proposals.read','agreements.read','payments.read','analytics.read'])
 for(const route of ['proposals','agreements','payments','analytics'])assert.equal((await request(reader,rest+'/'+route)).length,1)
 const team=await h.cmd('team.create',{name:'Private'}),folder=await h.cmd('folder.save',{kind:'proposal',name:'Private',teams:[team.id],shareConsent:true})
 const templates=await h.cmd('folder.save',{kind:'template',name:'Campaigns',teams:[team.id],shareConsent:true})
 const saved=await h.cmd('template.save',{id,version:accepted.version,name:'Studio campaign',shared:true,folderId:templates.id,shareConsent:true})
 const start={templateId:saved.id,templateVersion:saved.version,clientId:client.id}
 const listed=async()=> (await tool(agentKey,'search_templates')).templates.some(t=>t.id===saved.id)
 assert.equal(await listed(),false)
 assert.deepEqual(await request(lookup,rest+'/templates'),[])
 await tool(agentKey,'prepare_from_template',start,/403/)
 await request(writer,rest+'/proposals',start,403)
 await h.cmd('proposal.folder',{id,version:accepted.version,folderId:folder.id,shareConsent:true})
 for(const route of ['proposals','agreements','payments','analytics'])assert.deepEqual(await request(reader,rest+'/'+route),[])
 await request(reader,path,undefined,403)
 await request(writer,path,link,403)
 await tool(finance,'read_settlements',{id},/404/)
 assert.deepEqual((await tool(agentKey,'search_proposals',pair)).proposals,[])
 await h.cmd('team.member',{teamId:team.id,operatorId:(await h.state()).actor.id})
 assert.equal(await listed(),true)
 assert.equal((await request(lookup,rest+'/templates'))[0].id,saved.id)
 assert.equal((await tool(finance,'read_settlements',{id})).agreements[0].outstandingCents,180000)
 assert.equal((await request(reader,rest+'/proposals'))[0].id,id)
 const fromTemplate=await tool(agentKey,'prepare_from_template',start)
 assert.equal((await tool(agentKey,'read_proposal',{id:fromTemplate.id})).client_id,client.id)
 assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM p_mail').first()).n,0)
}
