import assert from 'node:assert/strict'
import { harness } from './harness.mjs'

export async function proposalLinks(t) {
 const h=await harness({entry:'dist/server/index.js',assetsDirectory:'dist/client',cf:false})
 t.after(()=>h.close())
 const setup=await h.mf.dispatchFetch(h.origin+'/setup',{method:'POST',headers:{origin:h.origin,cookie:h.owner,'content-type':'application/x-www-form-urlencoded'},body:'confirm=yes',redirect:'manual'})
 assert.equal(setup.status,303)
 const offer={title:'Northstar brand photography',scope:'One studio shoot, edited photographs, and usage licence.',optionOne:'Studio essentials',priceOne:'2400.00',optionTwo:'Full campaign',priceTwo:'4200.00',depositPercent:'25'}
 const client=await h.cmd('client.save',{name:'Northstar Coffee',email:'avery@northstar.example'})
 const p=await h.cmd('proposal.prepare',{...offer,clientId:client.id}),link='/app/proposal?id='+p.id
 const open=path=>h.send(path,undefined,h.owner)
 const before=(await h.state()).proposals[0]
 assert.equal((await h.send('/app/proposal?id=')).status,303)
 assert.equal((await open(link)).status,200)
 let recovery
 for(const suffix of ['','?id=','?id=%20','?id=stale-reference','?id=&id='+p.id,'?id='+p.id+'&id=other']){
  const page=await open('/app/proposal'+suffix)
  assert.equal(page.status,404,suffix)
  assert.match(page.headers.get('content-type'),/^text\/html/)
  const main=page.text.match(/<main\b[^>]*>(.*?)<\/main>/s)?.[1]
  assert.match(main,/<h1\b[^>]*>\s*[^<\s][^<]*<\/h1>/)
  recovery=main.match(/<a\b[^>]*href="(\/app)"[^>]*>\s*[^<\s][^<]*<\/a>/)?.[1]
  assert.ok(recovery)
  assert.doesNotMatch(page.text,/\bnull\b|stale-reference|<form/)
  for(const value of [p.id,offer.title,offer.scope])assert.ok(!page.text.includes(value))
 }
 const views=await h.db.prepare("SELECT subject FROM p_audit WHERE action='proposal.view'").all()
 assert.deepEqual(views.results,[{subject:p.id}])
 const list=await open(recovery)
 assert.equal(list.status,200)
 assert.ok(list.text.includes('href="'+link+'"'))
 const editor=await open(link)
 assert.equal(editor.status,200)
 assert.ok(editor.text.includes(offer.scope))
 const {proposals}=await h.state()
 assert.equal(proposals.length,1)
 const snapshot=row=>[row.id,row.title,row.scope,row.options.map(o=>o.cents),row.revision,row.version,row.status]
 assert.deepEqual(snapshot(proposals[0]),snapshot(before))
}
