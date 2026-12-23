import { paymentTerms } from './payment-terms'
import { isCurrency } from './currency'
import { addedTax, isCompanyTax } from './company-tax'
import { legalText } from './documents/blocks'
import { discountThreshold, percentBps } from './discounts'
import { internalPricing, costReaders } from './internal-pricing'
import { starterTemplates } from './starter-templates'
import type { Bindings } from '../auth.server'
import { commit, exact, hash, isUnpriced, need, text, dollars, type Actor } from './model'
import { permitted, administrators, scope } from './permissions'
import { negotiatedView, pendingNegotiation } from './negotiation'
import { currentTime } from './expiry-time'
export async function approvalSettings(db:D1Database){
 const policy=await db.prepare('SELECT * FROM p_approval_policy WHERE singleton=1').first<any>()??{singleton:1,required:1,default_role:'owner',version:0}
 const rules=(await db.prepare('SELECT * FROM p_approval_rules ORDER BY position,id').all<any>()).results.map(r=>({...r,condition:JSON.parse(r.condition),approvers:JSON.parse(r.approvers),templates:JSON.parse(r.templates??'[]')}))
 return {policy,rules}
}
/** While the company requires approval, a private key's answer to a buyer waits for a person. Under a paired Business the owner's first yes covers it. */
export const answerWaits=async(db:D1Database,a:Actor)=>a.role==='agent'&&Boolean(await db.prepare('SELECT 1 WHERE COALESCE((SELECT required FROM p_approval_policy WHERE singleton=1),1)=1 AND NOT EXISTS(SELECT 1 FROM p_door_keys WHERE key_id=?)').bind(a.keyId).first())
export function approvalTrigger(snapshot:any,a:Actor){
 if(!snapshot)return {name:'Approval review',kind:'legacy',detail:'Trigger details were not recorded for this request.'}
 if(snapshot.kind==='marginBelow'&&!costReaders.includes(a.role))return {name:'Internal approval review',kind:snapshot.kind,detail:'Private pricing requires an eligible approver’s review.'}
 return snapshot
}
function matches(a:Actor,approver:string){return approver==='person:'+a.id||approver==='role:'+a.role}
const firstRevision = (revision: '?' | "json_extract(w.value,'$[1]')") => `SELECT snapshot,prepared_by,discovery_notes IS NOT NULL AS discovery,
   EXISTS(SELECT 1 FROM p_revisions r WHERE r.proposal_id=first.proposal_id AND r.revision<=${revision}
    AND r.prepared_by GLOB 'agent:*' AND NOT EXISTS(
     SELECT 1 FROM p_rest_keys k, json_each(k.scopes) s
     WHERE k.key_id=substr(r.prepared_by,7) AND s.value='review:policy'
    )) AS review_agent`

// Scope and revision are supplied by the live proposal read. Load the same
// evidence for the entire page once, including earlier agent review holds.
export async function proposalApprovals(db: D1Database, rows: any[], actor: Actor) {
 const revisions = JSON.stringify(rows.map(r => [r.id,r.revision]))
 const access = scope(actor,'approve')
 const settings = await approvalSettings(db)
 const [first, origins, history, allowed] = await db.batch<any>([
  db.prepare(`${firstRevision("json_extract(w.value,'$[1]')")}, first.proposal_id
   FROM json_each(?) w JOIN p_revisions first ON first.proposal_id=json_extract(w.value,'$[0]') AND first.revision=1`).bind(revisions),
  db.prepare(`SELECT proposal_id,template_id FROM p_template_sources
   WHERE proposal_id IN (SELECT json_extract(value,'$[0]') FROM json_each(?))`).bind(revisions),
  db.prepare(`SELECT d.* FROM json_each(?) w JOIN p_approval_decisions d
   ON d.proposal_id=json_extract(w.value,'$[0]') AND d.revision=json_extract(w.value,'$[1]')
   ORDER BY d.occurred_at,d.id`).bind(revisions),
  db.prepare(`SELECT p.id FROM p_proposals p WHERE p.id IN (SELECT json_extract(value,'$[0]') FROM json_each(?))
   AND (${access.sql})`).bind(revisions,...access.values),
 ])
 const eligible = new Set(allowed.results.map(p => p.id))
 const originals = new Map(first.results.map(p => [p.proposal_id,p]))
 const templates = new Map(origins.results.map(p => [p.proposal_id,p]))
 return (row: any) => evaluateApproval(db,row,actor,settings,originals.get(row.id),templates.get(row.id),
  {history:history.results.filter(d => d.proposal_id === row.id && d.revision === row.revision),mayApprove:eligible.has(row.id)})
}

export async function approvalPlan(db:D1Database,row:any,a?:Actor){
 const settings=await approvalSettings(db)
 const first=await db.prepare(`${firstRevision('?')} FROM p_revisions first WHERE proposal_id=? AND revision=1`).bind(row.revision,row.id).first<any>()
 const origin=await db.prepare('SELECT template_id FROM p_template_sources WHERE proposal_id=?').bind(row.id).first<any>()
 return evaluateApproval(db,row,a,settings,first,origin)
}

/** Tax that comes on top of the entered prices, rounded as the offer rounds it: once for each rate. */
function addedToPrices(o:any):bigint{
 const tax=o.tax;if(!tax||isCompanyTax(tax)&&(tax.pricesIncludeTax||tax.charge==='none'))return 0n
 const lines=(o.tables??[]).flatMap((t:any)=>t.lines).map((l:any)=>[l,BigInt(l.grossCents??l.lineTotalCents)]),items=(o.optionalItems??[]).map((i:any)=>[i,BigInt(i.unitCents)*BigInt(i.editable?i.max:i.quantity)*BigInt(i.recurrence?.term??1)])
 const priced:any[]=[...(lines.length?lines:[[o,BigInt(o.discount?.grossCents??o.cents)]]),...items],of=(counts:(line:any)=>boolean)=>priced.reduce((sum:bigint,[line,cents])=>counts(line)?sum+cents:sum,0n),at=(code:string)=>of(line=>line.taxCode===code)
 if(!isCompanyTax(tax)){const taxable=of(line=>Boolean(line.taxable));return (tax.components??[]).reduce((sum:bigint,rate:any)=>sum+addedTax(taxable,rate.bps),0n)}
 return addedTax(at('standard'),tax.rates.standard)+addedTax(at('reduced'),tax.rates.reduced??0)
}
/** The most any one package can commit to before discounts,in cents, with every payment of a separate monthly retainer. Approval rules and company policy both use it. */
export const highestTotal=(options:any[],offer:any):bigint=>{
 const retainer=paymentTerms(offer)?.retainer,most=(options.map((o:any)=>addedToPrices(o)+BigInt(o.pricingGrossCents??o.discount?.grossCents??o.cents)+(o.optionalItems??[]).reduce((sum:bigint,item:any)=>sum+BigInt(item.unitCents)*BigInt(item.editable?item.max:item.quantity)*BigInt(item.recurrence?.term??1),0n)) as bigint[]).reduce((a,b)=>a>b?a:b,0n)
 return retainer?most+(most*BigInt(retainer.bps)+5000n)/10000n*BigInt(retainer.months):most
}

async function evaluateApproval(db:D1Database,row:any,a:Actor|undefined,{policy,rules}:Awaited<ReturnType<typeof approvalSettings>>,
 first:any,origin:any,page?:{history:any[];mayApprove:boolean}){
 const options=typeof row.options==='string'?JSON.parse(row.options):row.options
 const unpriced=isUnpriced(row)
 const recurring=options.some((o:any)=>o.tables?.some((t:any)=>t.lines.some((l:any)=>l.recurrence))||o.optionalItems?.some((i:any)=>i.recurrence))
 const changedStandardTerms=(condition:any)=>condition.standardTerms!==null&&String(row.terms??'')!==condition.standardTerms
 const total=highestTotal(options,row)
 let costing:any
 const holds=async(r:any)=>{
  if(r.templates.length&&!r.templates.includes(origin?.template_id))return false
  const c=r.condition
  if(c.kind==='totalOver')return row.currency===c.currency&&total>BigInt(c.cents)
  if(c.kind==='discountOver')return options.some((o:any)=>discountThreshold(o)>c.bps)
  if(c.kind==='termsEdited')return row.revision>1&&Boolean(first)&&legalText(row)!==legalText(JSON.parse(first.snapshot))
  if(c.kind==='paymentTerms')return changedStandardTerms(c)||(!unpriced&&(recurring||Boolean(paymentTerms(row))||row.deposit_bps<c.minimumDepositBps))
  if(c.kind==='template')return Boolean(origin)
  if(c.kind==='marginBelow'){
   costing??=await internalPricing(db,row,{id:'internal-rule-evaluation',email:'',role:'owner'})
   if(!costing||costing.packages.some((p:any)=>p.marginBps===null||BigInt(p.marginBps)<BigInt(c.bps)))return true
   return costing.lines.filter((l:any)=>l.kind==='optional').some((l:any)=>{const o=options.find((o:any)=>o.id===l.optionId),item=o.optionalItems.find((i:any)=>i.id===l.itemId),net=BigInt(item.unitCents)*BigInt(10000-(o.discount?.bps??0))/10000n-BigInt(o.discount?.fixedCents??0);return l.unitCostCents===null||net<=0n||(net-BigInt(l.unitCostCents))*10000n<BigInt(c.bps)*net})
  }
  return true // Unknown restored rule types require review rather than silently skipping.
 }
 const selected:any[]=[];for(const rule of rules)if(await holds(rule))selected.push(rule)
 const decimal=(value:number|bigint)=>{const signed=BigInt(value),n=signed<0n?-signed:signed;return (signed<0n?'-':'')+(n/100n).toString()+'.'+(n%100n).toString().padStart(2,'0')}
 const templateName=origin?(starterTemplates().find(t=>t.id===origin.template_id)?.name??(await db.prepare('SELECT name FROM p_personal_templates WHERE id=?').bind(origin.template_id).first<any>())?.name??'Recorded template'):null
 const marginSummary=(bps:number)=>{
  const details=costing.packages.filter((p:any)=>p.marginBps===null||BigInt(p.marginBps)<BigInt(bps)).map((p:any)=>p.label+': '+(p.marginBps===null?'costs not recorded':decimal(p.marginBps)+'%'))
  for(const line of costing.lines.filter((l:any)=>l.kind==='optional')){
   const option=options.find((o:any)=>o.id===line.optionId),item=option.optionalItems.find((i:any)=>i.id===line.itemId),net=BigInt(item.unitCents)*BigInt(10000-(option.discount?.bps??0))/10000n-BigInt(option.discount?.fixedCents??0)
   const reason=line.unitCostCents===null?'costs not recorded':net<=0n?'no positive net price':(net-BigInt(line.unitCostCents))*10000n<BigInt(bps)*net?'conservative unit margin '+decimal((net-BigInt(line.unitCostCents))*10000n/net)+'%':null
   if(reason)details.push(option.label+' optional '+item.label+': '+reason)
  }
  return 'Offered margin requires '+decimal(bps)+'%: '+details.join('; ')+'.'
 }
 const trigger=(rule:any)=>{
  const c=rule.condition
  let detail=c.kind==='totalOver'?'Highest offered gross total '+row.currency+' '+decimal(total)+' exceeds '+c.currency+' '+decimal(c.cents)+'.'
   :c.kind==='discountOver'?'Offered discount '+decimal(Math.max(...options.map((o:any)=>discountThreshold(o))))+'% exceeds '+decimal(c.bps)+'%.'
   :c.kind==='marginBelow'?marginSummary(c.bps)
   :c.kind==='paymentTerms'?unpriced?'Legal terms differ from the configured standard.':'Deposit '+decimal(row.deposit_bps)+'%; required minimum '+decimal(c.minimumDepositBps)+'%.'+(changedStandardTerms(c)?' Legal terms differ from the configured standard.':'')+(paymentTerms(row)?' A payment schedule or net terms is configured.':'')+(recurring?' Recurring fees require review.':'')
   :c.kind==='template'?'Proposal started from template “'+templateName+'”.'
   :c.kind==='termsEdited'?'Legal terms changed from revision 1.':'The recorded rule requires review.'
  if(rule.templates.length)detail+=' Limited to template “'+templateName+'”.'
  return {name:rule.name,kind:c.kind,detail}
 }
 // Only an explicit issuer choice removes the extra step. Keep earlier
 // review holds across later edits, including human revisions and restores.
 // The buyer keeps the offer they have until a person approves an agent's suggestion.
 const agent=Boolean(first?.review_agent)||Boolean(row.negotiating)&&String(row.prepared_by).startsWith('agent:')
 const discovery=first?.discovery&&!first.prepared_by.startsWith('agent:')
 const steps=selected.map(r=>({id:r.id,name:r.name,approvers:r.approvers as string[],any:false,trigger:trigger(r)}))
 const generated=agent||discovery
 if(!steps.length&&(policy.required||generated||row.questionId)){
  const fallback=generated&&!policy.required
  const name=fallback?(agent?'Person approval for agent draft':'Person approval for discovery draft'):'Default approval'
  const detail=agent?'A person must approve this agent-prepared proposal.':discovery?'A person must approve this discovery draft.':row.questionId?'A person must approve the revised offer before it is sent.':'Approval is required for every proposal.'
  steps.push({id:'default',name,approvers:fallback?['role:owner','role:admin','role:manager']:['role:'+policy.default_role],any:fallback,trigger:{name,kind:'default',detail}})
 }
 const plan=await hash(JSON.stringify({version:policy.version,steps:steps.map(({trigger,...step})=>step),revision:row.revision}))
 // Commands still read decisions and authority live after computing the plan.
 const history=page ? page.history : (await db.prepare('SELECT * FROM p_approval_decisions WHERE proposal_id=? AND revision=? ORDER BY occurred_at,id').bind(row.id,row.revision).all<any>()).results
 const decisions=history.filter(d=>d.plan===plan)
 const legacy=policy.version===0&&row.approved_by&&steps.length===1&&steps[0].id==='default'
 let prior=true,rejected=history.some(d=>d.decision==='rejected')
 const access=a?scope(a,'approve'):null,mayApprove=page ? page.mayApprove : Boolean(a&&access&&await db.prepare('SELECT p.id FROM p_proposals p WHERE p.id=? AND ('+access.sql+')').bind(row.id,...access.values).first())
 const evaluated=steps.map(step=>{
  const approvals=decisions.filter(d=>d.step===step.id&&d.decision==='approved'),done=Boolean(legacy)||(step.any?approvals.length>0:step.approvers.every((_:string,i:number)=>approvals.some(d=>d.approver_index===i)))
  const eligible=mayApprove&&a&&['owner','admin','manager','billing'].includes(a.role)?step.approvers.map((v:string,i:number)=>matches(a,v)?i:-1).filter((i:number)=>i>=0):[]
  const privateName=selected.find(r=>r.id===step.id)?.condition.kind==='marginBelow'&&a&&!costReaders.includes(a.role)
  const result={...step,trigger:a?approvalTrigger(step.trigger,a):step.trigger,...(privateName?{name:'Internal approval review'}:{}),done,active:prior&&!done&&!rejected,canApprove:prior&&!done&&!rejected&&eligible.some((i:number)=>!approvals.some(d=>d.approver_index===i)),decisions:decisions.filter(d=>d.step===step.id)}
  prior=prior&&done;return result
 })
 return {policyVersion:policy.version,plan,steps:evaluated,required:steps.length>0,complete:prior&&!rejected,rejected}
}
export async function approvalCommand(env:Bindings,a:Actor,name:string,p:Record<string,unknown>){
 const db=env.DB,at=await currentTime(db)
 if(name==='approval.policy'||name==='approval.rule'||name==='approval.rule.delete'){
  need(administrators.includes(a.role),'Only owner and admins change approval settings',403)
  let resource='installation'
  const {policy}=await approvalSettings(db);need(Number(p.version)===policy.version,'Approval settings changed. Reload.',409)
  const writes:D1PreparedStatement[]=[db.prepare("INSERT INTO p_approval_policy(singleton,required,default_role) VALUES(1,1,'owner') ON CONFLICT DO NOTHING")]
  if(name==='approval.policy'){
   need([true,false,'yes','no'].includes(p.required as any),'Choose whether approval is required')
   need(['owner','admin','manager'].includes(String(p.defaultRole)),'Choose an approver role')
   // The contract reserves naming the default approver to the owner.
   need(a.role==='owner'||p.defaultRole===policy.default_role,'Only the owner names the default approver',403)
   writes.push(db.prepare('UPDATE p_approval_policy SET required=?,default_role=?,version=version+1 WHERE singleton=1').bind(p.required===true||p.required==='yes'?1:0,String(p.defaultRole)))
  }else if(name==='approval.rule.delete'){
   resource=text(p.id,'a rule')
   writes.push(db.prepare('DELETE FROM p_approval_rules WHERE id=?').bind(text(p.id,'a rule')),db.prepare('UPDATE p_approval_policy SET version=version+1 WHERE singleton=1'))
  }else{
   let condition:any=p.condition??(p.kind==='termsEdited'||p.kind==='template'?{kind:p.kind}:p.kind==='discountOver'||p.kind==='marginBelow'?{kind:p.kind,bps:percentBps(p.percent,'a rule threshold')}:p.kind==='paymentTerms'?{kind:p.kind,minimumDepositBps:percentBps(p.minimumDepositPercent,'a minimum deposit'),standardTerms:p.standardTerms?String(p.standardTerms):null}:{kind:'totalOver',cents:dollars(p.amount),currency:p.currency}),approvers:any=p.approvers??[p.approverOne,p.approverTwo].filter(Boolean)
   if(typeof condition==='string'){try{condition=JSON.parse(condition)}catch{need(false,'Provide a rule condition')}}
   if(typeof approvers==='string'){try{approvers=JSON.parse(approvers)}catch{need(false,'Provide approvers')}}
   need(condition&&['totalOver','discountOver','marginBelow','paymentTerms','termsEdited','template'].includes(condition.kind),'Choose an available approval condition')
   if(condition.kind==='totalOver')need(Number.isSafeInteger(condition.cents)&&condition.cents>=0&&isCurrency(condition.currency),'Provide a nonnegative total in integer cents and currency')
   if(['discountOver','marginBelow'].includes(condition.kind))need(Number.isSafeInteger(condition.bps)&&condition.bps>=0&&condition.bps<=10000,'Use a percentage threshold from 0 to 100')
   if(condition.kind==='paymentTerms'){condition.minimumDepositBps??=0;condition.standardTerms??=null}
   if(condition.kind==='paymentTerms')need(Number.isSafeInteger(condition.minimumDepositBps)&&condition.minimumDepositBps>=0&&condition.minimumDepositBps<=10000&&(condition.standardTerms===null||typeof condition.standardTerms==='string'&&condition.standardTerms.length<=10000),'Choose current payment terms: a minimum deposit and optional exact standard terms')
   condition=condition.kind==='totalOver'?{kind:condition.kind,cents:condition.cents,currency:condition.currency}:['discountOver','marginBelow'].includes(condition.kind)?{kind:condition.kind,bps:condition.bps}:condition.kind==='paymentTerms'?{kind:condition.kind,minimumDepositBps:condition.minimumDepositBps,standardTerms:condition.standardTerms}:{kind:condition.kind}
   const templates=Array.isArray(p.templates)?[...new Set(p.templates.map(String))]:Object.keys(p).filter(k=>k.startsWith('ruleTemplate:')&&p[k]==='yes').map(k=>k.slice(13));need(templates.length<=100,'Choose at most 100 templates')
   for(const template of templates)need(starterTemplates().some(t=>t.id===template)||await db.prepare('SELECT id FROM p_personal_templates WHERE id=?').bind(template).first(),'Choose an existing template')
   need(Array.isArray(approvers)&&approvers.length>0&&approvers.length<=20&&new Set(approvers).size===approvers.length,'Choose distinct approvers')
   for(const approver of approvers){
    need(typeof approver==='string','Choose an approver')
    if(approver.startsWith('role:'))need(['role:owner','role:admin','role:manager'].includes(approver),'Choose owner, admin or manager')
    else{
     need(approver.startsWith('person:'),'Choose a named person or approver role')
     const person=await db.prepare("SELECT CASE WHEN o.role IN ('owner','admin') THEN o.role ELSE COALESCE(m.role,'sales') END AS role FROM oa_operators o LEFT JOIN p_members m ON m.operator_id=o.id WHERE o.id=? AND o.status='active'").bind(approver.slice(7)).first<any>()
     need(person&&['owner','admin','manager','billing'].includes(person.role),'Named approvers must be owner, admin, manager or billing')
    }
   }
   const id=p.id?text(p.id,'a rule'):crypto.randomUUID(),position=Number(p.position);resource=id
   need(Number.isSafeInteger(position)&&position>=0&&position<=1000,'Choose the rule sequence')
   writes.push(db.prepare('INSERT INTO p_approval_rules(id,name,position,condition,approvers,templates) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,position=excluded.position,condition=excluded.condition,approvers=excluded.approvers,templates=excluded.templates').bind(id,text(p.name,'a rule name',100),position,JSON.stringify(condition),JSON.stringify(approvers),JSON.stringify(templates)),db.prepare('UPDATE p_approval_policy SET version=version+1 WHERE singleton=1'))
  }
  await commit(db,a,writes,false,{sql:'COALESCE((SELECT version FROM p_approval_policy WHERE singleton=1),0)=?',values:[policy.version]});return {saved:true,id:resource}
 }
 const original=await permitted(db,a,p.id,'approve');exact(original,p)
 const row=negotiatedView(original,await pendingNegotiation(db,original.id))
 need(['draft','approved','sent'].includes(row.status)&&row.revision===Number(p.revision),'Approve the current draft revision',409)
 const plan=await approvalPlan(db,row,a),step=p.step===undefined?plan.steps.find(s=>s.canApprove):plan.steps.find(s=>s.id===p.step)
 need(step?.canApprove,'No current approval step names you',403)
 const note=p.note===undefined?'':String(p.note);need(note.length<=2000,'Keep the approval note under 2000 characters')
 const index=step.approvers.findIndex(v=>matches(a,v)&&!step.decisions.some(d=>d.approver_index===step.approvers.indexOf(v)))
 const decision=name==='proposal.reject'?'rejected':'approved'
 const id=crypto.randomUUID(),pending=row.negotiating
 // Serialize decisions with the existing proposal version; only the exact current plan may advance.
 const guard={sql:'EXISTS(SELECT 1 FROM p_proposals WHERE id=? AND version=?) AND COALESCE((SELECT version FROM p_approval_policy WHERE singleton=1),0)=?',values:[original.id,original.version,plan.policyVersion]}
 const complete=decision==='approved'&&plan.steps.every(s=>s.done||s.id===step.id&&(s.any||s.approvers.every((_,i)=>i===index||s.decisions.some(d=>d.decision==='approved'&&d.approver_index===i))))
 const finalize=complete?[pending?db.prepare('UPDATE p_negotiations SET approved_by=?,approved_at=? WHERE proposal_id=? AND revision=?').bind(a.email,at,row.id,row.revision):db.prepare("UPDATE p_proposals SET status=?,approved_by=?,approved_at=? WHERE id=? AND revision=?").bind(original.status==='sent'?'sent':'approved',a.email,at,row.id,row.revision)]:[]
 await commit(db,a,[
  db.prepare('INSERT INTO p_approval_decisions(id,proposal_id,revision,plan,step,actor_id,approver_index,decision,note,occurred_at) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(id,row.id,row.revision,plan.plan,step.id,a.id,index,decision,note,at),
  db.prepare('UPDATE p_proposals SET version=version+1 WHERE id=?').bind(row.id),
  ...(decision==='approved'?[db.prepare('INSERT INTO p_approvals(id,proposal_id,revision,actor_id,approved_at) VALUES(?,?,?,?,?)').bind(id,row.id,row.revision,a.id,at)]:[]),...finalize,
 ],false,guard)
 return {approved:complete,rejected:decision==='rejected'}
}
