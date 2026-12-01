import { documentOf } from './documents/blocks'

export interface DraftQuestion {
 id: string
 revision: number
 section: 'scope' | 'pricing' | 'terms'
 block_id?: string | null
 text: string
}

interface OfferedPackage {
 id: string
 label: string
 cents: number
 tables?: unknown[]
 discount?: unknown
 optionalItems?: unknown[]
 taxable?: boolean
}

export type QuestionDraft =
 | {kind:'reply'; text:string}
 | {kind:'revision'; change:'scope'|'pricing'; optionId?:string; price?:string; scope?:string}

export function flatQuestionPackages(offer: {options: OfferedPackage[]}) {
 return offer.options.filter(option=>!option.tables?.length&&!option.discount&&!option.optionalItems?.length&&!option.taxable)
}

/** Quote the sent revision. Conditional text needs a manual answer with the relevant context. */
export function draftQuestion(question: DraftQuestion, offer: any): QuestionDraft | undefined {
 const request=question.text
 const options=flatQuestionPackages(offer)
 const amount=request.match(/\b(?:to|for|at)\s+(\$\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?!\d|[,.]\d)/i)?.[1]
 const named=offer.options.filter((option:OfferedPackage)=>request.toLowerCase().includes(option.label.toLowerCase()))
 const target=(named.length===1?named[0]:offer.options.length===1?offer.options[0]:undefined) as OfferedPackage|undefined
 if(amount&&(/\b(change|reduce|lower|raise|increase|match|discount|budget|price|do|offer|revise|adjust)\b/i.test(request)||question.section==='pricing')){
  return {kind:'revision',change:'pricing',price:amount.replace(/[$,\s]/g,''),optionId:target&&options.includes(target)?target.id:undefined}
 }
 if(/\b(?:please\s+|(?:could|can|would)\s+(?:you|we)\s+|(?:want|like|need)\s+to\s+)(?:add|remove|replace|swap|expand|change|reduce|revise|adjust)\b/i.test(request)){
  const addition=question.section==='scope'&&!question.block_id?request.match(/^(?:please|(?:could|can|would)\s+(?:you|we))\s+add\s+([^\r\n?]+)\??$/i)?.[1]:undefined
  return {kind:'revision',change:question.section==='pricing'?'pricing':'scope',...(addition?{scope:offer.scope+'\n\nAdditional scope: '+addition.trim()}:{})}
 }
 const block=question.block_id?documentOf(offer).blocks.find(b=>b.id===question.block_id):undefined
 let label=question.section==='scope'?'Scope':question.section==='terms'?'Terms':'Pricing'
 let excerpt:string|undefined
 if(question.block_id){
  if(block&&!block.condition){label=block.title||label;excerpt=block.text}
 }else if(question.section==='pricing'){
  if(target&&options.includes(target))excerpt=target.label+' starts at '+new Intl.NumberFormat('en',{style:'currency',currency:offer.currency,currencyDisplay:'code'}).format(target.cents/100)+'.'
 }else if(!offer.section_conditions?.[question.section]){
  excerpt=offer[question.section]
 }
 if(!excerpt?.trim())return
 const quote=excerpt.trim().replace(/\r\n/g,'\n')
 return {kind:'reply',text:`The sent proposal states:\n\n“${quote.length>1500?quote.slice(0,1500)+'…':quote}”\n\nSource: ${offer.title}, revision ${question.revision}, ${label}.`}
}
