import { documentOf } from './documents/blocks'
import { isCompanyTax } from './company-tax'
import { packageTotal } from './taxes'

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
 tax?: unknown
}

export type QuestionDraft =
 | {kind:'reply'; text:string}
 | {kind:'revision'; change:'scope'|'pricing'; optionId?:string; price?:string; scope?:string}

export function flatQuestionPackages(offer: {options: OfferedPackage[]}) {
 return offer.options.filter(option=>!option.tables?.length&&!option.discount&&!option.optionalItems?.length&&(!option.taxable||isCompanyTax(option.tax)))
}

export function questionTextTarget(question: Pick<DraftQuestion,'section'|'block_id'>, offer: any) {
 if(question.block_id){
  const block=documentOf(offer).blocks.find(b=>b.id===question.block_id)
  if(!block||block.condition||!['cover','text','columns','quote','bio','case_study','terms'].includes(block.type))return
  return {blockId:block.id,label:block.title||block.type,text:block.text}
 }
 const section=question.section
 if(section==='pricing'||offer.section_conditions?.[section])return
 return {section,label:section==='scope'?'Scope':'Terms',text:String(offer[section]??'')}
}

/** Quote the sent revision. Conditional text needs a manual answer with the relevant context. */
export function draftQuestion(question: DraftQuestion, offer: any): QuestionDraft | undefined {
 const request=question.text
 const options=flatQuestionPackages(offer)
 const section=questionTextTarget(question,offer)
 const amount=request.match(/\b(?:to|for|at)\s+(\$\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?!\d|[,.]\d)/i)?.[1]
 const named=offer.options.filter((option:OfferedPackage)=>request.toLowerCase().includes(option.label.toLowerCase()))
 const target=(named.length===1?named[0]:offer.options.length===1?offer.options[0]:undefined) as OfferedPackage|undefined
 const changeRequest=/^(?:please\s+|(?:could|can|would)\s+(?:you|we)\s+)(?:add|remove|replace|swap|expand|change|reduce|lower|raise|increase|revise|adjust|match|offer|do)\b/i
 if(amount&&changeRequest.test(request)){
  return {kind:'revision',change:'pricing',price:amount.replace(/[$,\s]/g,''),optionId:target&&options.includes(target)?target.id:undefined}
 }
 if(changeRequest.test(request)){
  if(question.section==='pricing')return {kind:'revision',change:'pricing'}
  if(!section)return
  const addition=request.match(/^(?:please|(?:could|can|would)\s+(?:you|we))\s+add\s+([^\r\n?]+)\??$/i)?.[1]
  const proposed=addition?[section.text,'Additional scope: '+addition.trim()].filter(Boolean).join('\n\n'):undefined
  return {kind:'revision',change:'scope',...(proposed&&proposed.length<=10000?{scope:proposed}:{})}
 }
 const label=section?.label??'Pricing'
 const excerpt=section?.text??(question.section==='pricing'&&target&&options.includes(target)?target.label+' starts at '+new Intl.NumberFormat('en',{style:'currency',currency:offer.currency??'AUD',currencyDisplay:'code'}).format(packageTotal(target)/100)+'.':undefined)
 if(!excerpt?.trim())return
 const quote=excerpt.trim().replace(/\r\n/g,'\n')
 return {kind:'reply',text:`The sent proposal states:\n\n“${quote.length>1500?quote.slice(0,1500)+'…':quote}”\n\nSource: ${offer.title}, revision ${question.revision}, ${label}.`.replace(/\r\n?/g,'\n')}
}
