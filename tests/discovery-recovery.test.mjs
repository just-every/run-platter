import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyMigrations } from './d1-template.mjs'
import { harness } from './harness.mjs'

const built = {entry:'dist/server/index.js',assetsDirectory:'dist/client',cf:false,outboundService:()=>assert.fail('Unexpected network')}
const path = '/api/platter/agent/mcp'
const rpc = (args,name='prepare_from_notes') => ({jsonrpc:'2.0',id:crypto.randomUUID(),method:'tools/call',params:{name,arguments:args}})
const headers = key => ({authorization:'Bearer '+key.token,'content-type':'application/json','mcp-protocol-version':'2025-06-18'})
const lookup = ({operationKey}) => ({operationKey,recoverOnly:true})
const value = result => JSON.parse(result.content[0].text)

test('Built Worker MCP recovers a discovery receipt only within its current grant', {timeout:120000}, async t => {
 const root = await mkdtemp(join(tmpdir(),'platter-recovery-'))
 let h = await harness({...built,root,unclaimed:true})
 t.after(async()=>{await h.close();await rm(root,{recursive:true,force:true})})
 await applyMigrations(h.db)
 await h.close()
 h = await harness({...built,root})
 const restart = async (build=built) => {
  await h.close()
  h = await harness({...build,root,auth:h.auth,owner:h.owner,origin:h.origin})
 }
 const issue = (options={},owner=h.owner) => h.cmd('agent.create',{label:'Fixture',scopes:['discovery.write'],...options},owner)
 const count = table => h.db.prepare('SELECT COUNT(*) AS n FROM '+table).first('n')
 const totals = () => Promise.all(['p_proposals','p_revisions','p_internal_costs','p_discovery_operations'].map(count))
 const call = async (key,args,error,name,status=200) => {
  const response = await h.send(path,rpc(args,name),'',headers(key))
  assert.equal(response.status,status)
  assert.doesNotMatch(response.text,/PRIVATE-MARKER|90000/)
  if(status!==200)return
  const {result}=response.value
  if(error){
   assert.equal(result.isError,true)
   assert.match(result.content[0].text,error)
   assert.equal(result._meta,undefined)
  }else assert.ok(result && !result.isError,name)
  return result
 }
 await h.cmd('approval.policy',{version:0,required:false,defaultRole:'owner'})
 const key = await issue({scopes:['discovery.write','proposals.read','proposals.write','requests.write']})
 const {id:clientId} = await h.cmd('client.save',{name:'Studio',email:'studio@example.test'})
 const other = await h.cmd('client.save',{name:'Workshop',email:'shop@example.test'})
 const item={sku:'DAY',name:'Day',unit:'day',unitPrice:'2400',unitCost:'900'}
 const catalog=await h.cmd('catalog.save',item)
 const input = {operationKey:crypto.randomUUID(),discoveryClientId:clientId,discoveryTitle:'Studio',discoveryDeposit:25,
  discoveryNotes:'[01:02] DAY\n[02:03] PRIVATE-MARKER'}
 const listed = await h.send(path,{jsonrpc:'2.0',id:1,method:'tools/list'},'',headers(key))
 const schema = listed.value.result.tools.find(t=>t.name==='prepare_from_notes').inputSchema
 const oversized='a'.repeat(schema.properties.operationKey.maxLength+1)
 assert.equal(schema.properties.recoverOnly.type,'boolean')
 await call(key,lookup(input),/404/)
 for(const args of [{...input,operationKey:oversized},{...lookup(input),recoverOnly:false},{...input,operationKey:'bad key'}, {...input,operationKey:''}, {...input,recoverOnly:true}, {recoverOnly:true}]){
  const r=await h.send(path,rpc(args),'',headers(key))
  assert.ok(r.value.error?.code===-32602 || r.value.result?.isError)
  assert.doesNotMatch(r.text,/PRIVATE-MARKER/)
 }
 // Interrupt the last write after inserting the receipt. No residue or burned key.
 await h.db.prepare("CREATE TRIGGER interrupt AFTER INSERT ON p_discovery_operations BEGIN SELECT RAISE(ABORT,'interrupt'); END").run()
 await call(key,input,/could not be completed/)
 await h.db.prepare('DROP TRIGGER interrupt').run()
 assert.deepEqual(await totals(),[0,0,0,0])
 assert.equal(await count('p_webhook_events'),0)
 await call(key,lookup(input),/404/)
 const [first,second]=await Promise.all([call(key,input),call(key,input)])
 assert.deepEqual(first,second)
 assert.deepEqual(await totals(),[1,1,2,1])
 const {id}=value(first)
 assert.deepEqual((await h.db.prepare('SELECT type,proposal_id,revision FROM p_webhook_events').all()).results,
  [{type:'proposal.created',proposal_id:id,revision:1}])
 const source=JSON.parse(await h.db.prepare('SELECT discovery_notes FROM p_revisions WHERE proposal_id=?').bind(id).first('discovery_notes'))
 assert.ok(source[1].unmatched)
 assert.deepEqual(value(first),{id,revision:1,version:1,unmatchedRequests:[{timestamp:'02:03',kind:'requirement',unmatched:source[1].unmatched}]})
 assert.deepEqual(first._meta.classification.proposal,{id,revision:1,version:1})
 assert.equal(first._meta.classification.facts.pricedRowCount,2)
 assert.deepEqual(first._meta.companyPolicy,{evaluated:false,decision:null})
 assert.deepEqual(await call(key,lookup(input)),first)
 assert.deepEqual(await call(key,Object.fromEntries(Object.entries(input).reverse())),first)
 for(const change of [{discoveryNotes:'[01:02] PRIVATE-MARKER'},{discoveryClientId:other.id},{discoveryDeposit:20},{discoveryTitle:'Changed'}]){
  const result=await call(key,{...input,...change},/409/)
  assert.ok(!JSON.stringify(result).includes(id))
 }
 assert.deepEqual(await totals(),[1,1,2,1])
 const native=await h.send('/api/platter/agent/command',{name:'proposal.prepare-discovery',input},'',headers(key))
 assert.equal(native.status,200)
 assert.deepEqual(native.value.result??native.value,value(first))
 const changed=await h.cmd('catalog.save',{...catalog,...item,name:'Week',sku:'WEEK'})
 assert.deepEqual(await call(key,input),first)
 await h.cmd('catalog.save',{...changed,...item})
 const read = async () => value(await call(key,{id},null,'read_proposal'))
 assert.equal((await read()).approval.required,true)
 const revised=value(await call(key,{id,clientId,version:1,title:'New title',scope:'New scope',optionOne:'Day',priceOne:'2400',optionTwo:'Week',priceTwo:'4200',depositPercent:25},null,'revise_proposal'))
 assert.equal(revised.revision,2)
 const queued=await call(key,{id,revision:2},null,'request_send')
 await h.cmd('proposal.approve',revised)
 const approved=await read()
 assert.equal(approved.status,'approved')
 assert.deepEqual(await call(key,input),first)
 assert.deepEqual(await call(key,lookup(input)),first)
 assert.deepEqual(await call(key,{id,revision:2},null,'request_send'),queued)
 assert.deepEqual(await read(),approved)
 assert.equal(await count('p_send_requests'),1)
 assert.equal(await count('p_approvals'),1)
 assert.equal(await count('p_webhook_events'),3)
 for(const name of ['proposal.approve','proposal.send','proposal.accept','payment.record','payment.refund','agent.stop']){
  const denied=await h.send('/api/platter/agent/command',{name,input:{id}},'',headers(key))
  assert.equal(denied.status,403)
 }
 await call(key,{id},/403/,'read_settlements')
 const team=await h.cmd('team.create',{name:'Private'})
 const folder=await h.cmd('folder.save',{kind:'proposal',name:'Private',teams:[team.id],shareConsent:true})
 await h.cmd('proposal.folder',{id,version:approved.version,folderId:folder.id,shareConsent:true})
 for(const args of [input,lookup(input),{...input,discoveryTitle:'Other'}]){
  const denied=await call(key,args,/404/)
  assert.ok(!JSON.stringify(denied).includes(id))
 }
 assert.equal(await count('p_proposals'),1)
 await h.cmd('team.member',{teamId:team.id,operatorId:(await h.state()).actor.id})
 assert.deepEqual(await call(key,lookup(input)),first)

 // Close the HTTP client on headers, without reading a byte of the JSON-RPC body.
 const lost={...input,operationKey:crypto.randomUUID()}
 await new Promise((resolve,reject)=>{
  const req=request(h.origin+path,{method:'POST',headers:headers(key)},res=>{
   res.destroy()
   if(res.statusCode===200)resolve()
   else reject(Error('HTTP '+res.statusCode))
  })
  req.on('error',reject)
  req.end(JSON.stringify(rpc(lost)))
 })
 assert.equal(await count('p_proposals'),2)
 const saved=await h.db.prepare('SELECT id FROM p_proposals WHERE id<>?').bind(id).first('id')
 await restart()
 const recovered=await call(key,lookup(lost))
 assert.equal(value(recovered).id,saved)
 assert.deepEqual(await call(key,lost),recovered)
 assert.equal(await count('p_proposals'),2)
 // A second build can exercise an actual downgrade without checking out or
 // building another revision in the test runner.
 const previous=process.env.PLATTER_PREVIOUS_DIST
 if(previous){
  const before=await totals()
  await restart({...built,entry:join(previous,'server/index.js'),assetsDirectory:join(previous,'client')})
  assert.equal((await read()).status,'approved')
  for(const args of [lost,lookup(lost)]){
   const response=await h.send(path,rpc(args),'',headers(key))
   assert.equal(response.value.error.code,-32602)
  }
  assert.deepEqual(await totals(),before)
  await restart()
  assert.deepEqual(await call(key,lookup(lost)),recovered)
  assert.deepEqual(await call(key,input),first)
  assert.deepEqual(await totals(),before)
 }
 const {operationKey,...legacy}=input
 assert.notEqual(value(await call(key,legacy)).id,value(await call(key,legacy)).id)
 const race={...input,operationKey:crypto.randomUUID()}
 const attempts=[race,{...race,discoveryClientId:other.id}]
 const responses=await Promise.all(attempts.map(args=>h.send(path,rpc(args),'',headers(key))))
 const results=responses.map(r=>r.value.result)
 assert.equal(results.filter(r=>r.isError).length,1)
 assert.match(results.find(r=>r.isError).content[0].text,/409/)
 assert.deepEqual(await call(key,lookup(race)),results.find(r=>!r.isError))
 assert.equal(await count('p_proposals'),5)
 const separate=await issue({review:'policy'})
 await call(separate,lookup(input),/404/)
 const independent=value(await call(separate,input))
 assert.notEqual(independent.id,id)
 assert.equal(value(await call(key,{id:independent.id},null,'read_proposal')).approval.required,false)
 await call(separate,{id},/403/,'read_proposal')
 // The owner can move an offer to another client. Keep the old operation occupied.
 await h.cmd('proposal.revise',{id:independent.id,clientId:other.id,version:1,title:'New client',scope:'New scope',optionOne:'Day',priceOne:'2400',optionTwo:'Week',priceTwo:'4200',depositPercent:25})
 const moved=await totals()
 for(const args of [lookup(input),input,{...input,discoveryClientId:other.id}]){
  const denied=await call(separate,args,/404/)
  assert.ok(!JSON.stringify(denied).includes(independent.id))
 }
 assert.deepEqual(await totals(),moved)
 await h.cmd('agent.revoke',{id:separate.id})
 await call(separate,lookup(input),null,undefined,401)
 await call(await issue({scopes:['proposals.read']}),lookup(input),/403/)

 const email='second-owner@example.test'
 await h.db.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,version,created_at) VALUES(?,?,'Second','owner','active',1,?)").bind(crypto.randomUUID(),email,Date.now()).run()
 // The built app suppresses development mail. Use the repository's local auth
 // outbox for sign-in only, then issue and use the grant on the built Worker.
 await restart({...built,entry:'tests/worker.ts'})
 const session=await h.signIn(email)
 await restart()
 const secondOwner=await issue({},session)
 await call(secondOwner,lookup(input),/404/)
 const distinct=await call(secondOwner,input)
 assert.notEqual(value(distinct).id,id)
 const expiresAt=Date.now()+3600000
 const timed=await issue({expiresAt})
 await call(timed,input)
 await (await h.mf.getWorker()).scheduled({scheduledTime:new Date(expiresAt),cron:'*/15 * * * *'})
 await call(timed,lookup(input),null,undefined,401)
 await call(timed,input,null,undefined,401)
 const beforeStop=await totals()
 assert.deepEqual(await call(key,lookup(input)),first)
 await h.cmd('agent.stop',{confirm:true})
 await call(key,input,null,undefined,401)
 await call(key,lookup(input),null,undefined,401)
 assert.deepEqual(await call(secondOwner,lookup(input)),distinct)
 await h.db.prepare('UPDATE oa_operators SET version=version+1 WHERE email=?').bind(email).run()
 await call(secondOwner,lookup(input),null,undefined,401)
 assert.deepEqual(await totals(),beforeStop)
 assert.equal(await count('p_mail'),0)
 assert.equal(await count('p_acceptances'),0)
 assert.equal(await count('p_webhook_deliveries'),0)
 assert.doesNotMatch(JSON.stringify((await h.db.prepare('SELECT action,subject FROM p_audit').all()).results),new RegExp('PRIVATE-MARKER|'+operationKey))
 assert.doesNotMatch(JSON.stringify((await h.db.prepare('SELECT * FROM p_discovery_operations').all()).results),new RegExp('PRIVATE-MARKER|'+operationKey))
})
