import { optionTax, packageTaxNote, packageTotal, taxLines } from '../taxes'
import { companyPricesSentence, isCompanyTax, lineTaxNote } from '../company-tax'
import { firstRelease, isCurrency, pricesSentence } from '../currency'
import { fixedPagesPdf } from './import-export'
import { feeLines } from '../recurring'
import { depositCents, paymentDaysSentence, paymentTerms, scheduleLines, scheduleNote, upFront } from '../payment-terms'
import { displayOptions } from '../discounts'
import { documentOf } from './blocks'
import { documentSelection } from '../selection'
import { selectedContent } from '../conditional'
import { need } from '../model'
import { PdfText } from './pdf-text'
import { blockSignatureMark, signatureImages, signatureSlot } from './signature-marks'

function amount(cents: number, currency: string) {
 need(Number.isSafeInteger(cents) && cents >= 0, 'Invalid offer price')
 const whole = Math.floor(cents / 100).toLocaleString('en-US')
 return `${currency} ${whole}.${String(cents % 100).padStart(2, '0')}`
}

/** Render the current offer only. Caller owns authorization and revision selection. */
export async function offerPdf(view: any, optionId: string, fontBytes: (Uint8Array | ArrayBuffer)[] = [], items: unknown = [],media?:(id:string)=>Promise<Uint8Array>,mediaLink?:(id:string)=>string,signer?:{name:string;email:string;method:string;acceptedAt:number;consent:string}): Promise<Uint8Array> {
 const options = typeof view.options === 'string' ? JSON.parse(view.options) : view.options
 need(Array.isArray(options), 'Offer options are missing')
 const selection = documentSelection(view,optionId,items)
 view = selectedContent(view,optionId,selection?.items??[])
 const revision = Number(view.revision)
 const depositBps = Number(view.deposit_bps)
 need(Number.isSafeInteger(revision) && revision > 0, 'Invalid proposal revision')
 need(Number.isSafeInteger(depositBps) && depositBps >= 0 && depositBps <= 10000, 'Invalid offer deposit')
 const currency = view.currency ?? 'AUD'
 need(isCurrency(currency), 'Unsupported offer currency')
 const deposit = (cents: number) => {
  need(Number.isSafeInteger(cents) && cents >= 0 && Number.isSafeInteger(cents * depositBps), 'Invalid offer price')
  return view.payment_terms ? depositCents(cents,depositBps,view) : Math.round(cents * depositBps / 10000)
 }
 const dueOnSigning = (total: number) => { const cents = deposit(total); if (cents) pdf.text(`${cents === total ? 'Full price due on signing' : 'Deposit due'}: ${amount(cents, currency)}`) }
 const tax = optionTax(options), treated = (line: any) => { const note = lineTaxNote(tax, line); return note && ' · ' + note }
 // A caller names a copy that will be, or was, signed elsewhere. Nothing else is called signed or unsigned here.
 const standing=`${signer?'Signed agreement':view.standing??'Not signed'}, revision ${revision}`
 const pdf = await PdfText.create(revision, fontBytes,standing,documentOf(view).brand,view.paperSize)
 const imageForMark = signatureImages(pdf.document)
 pdf.document.setTitle(String(view.title ?? ''))
 pdf.document.setSubject(standing)
 pdf.document.setCreator('Platter')
 pdf.document.setProducer('Platter')

 pdf.text(String(view.title ?? ''), 22)
 pdf.gap(8)
 if (view.firm) pdf.text(`From: ${view.firm}`)
 if (view.clientName != null) pdf.text(`Client: ${view.clientName}`)
 if (view.clientCompany) pdf.text(`Company: ${view.clientCompany}`)
 if (view.clientEmail != null) pdf.text(`Client email: ${view.clientEmail}`)
 pdf.text(`Revision ${revision}`)
 pdf.text(standing)
 pdf.gap()
 if(selection){
 const selected=selection.option
 pdf.text(`Selected option: ${selected.label}`, 13)
 if(selected.discount&&!selected.concealDiscount)pdf.text(`Package discount: ${selected.discount.bps/100}% off ${amount(selected.discount.grossCents,currency)}; discount ${amount(selected.discount.cents,currency)}${selected.discount.fixedCents?`; fixed reduction ${amount(selected.discount.fixedCents,currency)}`:''}`)
 pdf.text(`Selected option total: ${amount(selected.cents, currency)}`)
 dueOnSigning(selected.cents)
 for(const line of taxLines(selection.tax,currency))pdf.text(line)
 for(const line of feeLines(selection.fees,currency))pdf.text(line)
 if(selection.paymentSchedule){pdf.heading('Payment schedule');pdf.text(scheduleNote(selection.paymentSchedule));for(const line of scheduleLines(selection.paymentSchedule,currency,selected.cents))pdf.text(line)}
 if(selection.items.length){pdf.heading('Selected optional items');for(const item of selection.items)pdf.text(`${item.label}: ${item.quantity} x ${amount(item.unitCents,currency)}${item.recurrence?` x ${item.recurrence.term} installments`:""} = ${amount(item.totalCents,currency)}`)}
 // A signed copy says what the client left out, so an offer's "if you choose it" is never read as part of the job.
 const left=signer?(selected.optionalItems??[]).filter((item:any)=>!selection.items.some((chosen:any)=>chosen.id===item.id)):[]
 if(left.length){pdf.heading('Offered and not chosen');for(const item of left)pdf.text(`${item.label}: ${item.quantity} x ${amount(item.unitCents,currency)}${item.recurrence?` x ${item.recurrence.term} installments`:''}, not part of this agreement`)}
 }else if(signer)pdf.text('No amount agreed.')

 const doc=documentOf(view)
 if(doc.brand?.logoId){need(media,'Document media is unavailable',503);await pdf.image(await media(doc.brand.logoId),80)}
 if(doc.brand?.name)pdf.heading(doc.brand.name)
 for(const block of doc.blocks){
  if(block.page)continue
  if(block.type==='page_break'){pdf.pageBreak();continue}
  if(block.title)pdf.heading(block.title)
  if(block.type==='field'||block.type==='signature'){
   const value=signer?view.fieldValues?.[block.id]:undefined
   const mark=signer?blockSignatureMark(view,block):undefined
   if(value!==undefined){
    const prefix=!selection?block.title+': ':block.type==='signature'?'Client signature: ':signer?.method==='in person'?'Recorded value: ':''
    pdf.text(prefix+(value===true?'Yes':value===false?'No':String(value)))
   }
   else pdf.text((block.type==='signature'?(signer?'Signature not recorded':view.standing?'Client signature':'Client signature (not signed)'):(block.required?'Required ':'Optional ')+block.fieldKind+' field')+': '+block.title)
   if(block.text)pdf.text(block.text)
   if(mark)await pdf.image(await imageForMark(mark),80)
  }
  else if(block.type==='image'||block.type==='video'){need(media,'Document media is unavailable',503);await pdf.image(await media(block.type==='video'?block.posterId!:block.assetId!));if(block.type==='video'){pdf.text('Video: '+(block.alt??block.title));if(mediaLink)pdf.link(mediaLink(block.assetId!))}if(block.text)pdf.text(block.text)}
  else if(block.type==='gallery'){need(media,'Document media is unavailable',503);for(const image of block.images??[]){await pdf.image(await media(image.assetId));pdf.text(image.alt)}if(block.text)pdf.text(block.text)}
  else if(block.type==='embed'){need(media,'Document media is unavailable',503);await pdf.image(await media(block.posterId!));pdf.text(block.alt??block.title);pdf.link(block.url!);if(block.text)pdf.text(block.text)}
  else if(block.type==='pricing'){const o=displayOptions(options).find((o:any)=>o.id===block.optionId),t=o?.tables?.[block.tableIndex??0];if(t){pdf.heading(t.name);for(const l of t.lines){pdf.text(`${l.group?l.group+': ':''}${l.name}: ${l.quantity} ${l.unit}${l.unitPrice!==undefined?' x '+amount(Math.round(Number(l.unitPrice)*100),currency):''}${l.recurrence?` x ${l.recurrence.term} installments`:''} = ${amount(l.lineTotalCents,currency)}${treated(l)}`);if(l.description)pdf.text(l.description);if(l.discountBps||l.discountFixedCents)pdf.text(`Line discount for ${l.name}: ${(l.discountBps??0)/100}% and ${amount(l.discountFixedCents??0,currency)}`);if(l.groupDiscountBps||l.groupDiscountFixedCents)pdf.text(`Group discount for ${l.group}: ${(l.groupDiscountBps??0)/100}% and ${amount(l.groupDiscountFixedCents??0,currency)} once`)}for(const g of t.groups)pdf.text(`${g.name||'Ungrouped'} subtotal: ${amount(g.subtotalCents,currency)}`);pdf.text(`Table subtotal: ${amount(t.subtotalCents,currency)}`)}}
  else if(block.type==='columns')pdf.columns(block.text.replace(/\*\*([^*]+)\*\*/g,'$1').replace(/_([^_]+)_/g,'$1'),(block.second??'').replace(/\*\*([^*]+)\*\*/g,'$1').replace(/_([^_]+)_/g,'$1'))
  else {pdf.text(block.text.replace(/\*\*([^*]+)\*\*/g,'$1').replace(/_([^_]+)_/g,'$1'));if(block.second)pdf.text(block.second.replace(/\*\*([^*]+)\*\*/g,'$1').replace(/_([^_]+)_/g,'$1'))}
 }

 if(!view.hiddenSections.includes('scope')) { pdf.heading('Scope of work'); pdf.text(String(view.scope ?? '')) }
 if(!view.hiddenSections.includes('terms')) { pdf.heading('Terms'); pdf.text(view.terms ? String(view.terms) : 'No additional terms.') }

 if(selection){
 pdf.heading('Offer options')
 pdf.text(isCompanyTax(tax) ? companyPricesSentence(tax, currency) : firstRelease(currency, view.workspaceCurrency) ? 'All prices are GST-free in AUD.' : currency !== 'USD' ? pricesSentence(currency, Boolean(selection.tax)) : selection.tax?'All prices are in USD. Selected total includes sales tax.':'All prices are in USD. Sales tax is not calculated.')
 const asked=upFront(view)
 if(asked!=='nothing')pdf.text(asked==='full'?'The full price is due on signing.':view.payment_terms&&paymentTerms(view)?.depositFixedCents!=null?'Fixed deposit applies.':`Deposit: ${depositBps / 100}% of the chosen option.`)
 if(paymentDaysSentence(view))pdf.text(paymentDaysSentence(view))
 for (const option of displayOptions(options)) {
  pdf.gap(8)
  // Only the selection above includes the chosen quantities. These are the original offers.
  const chosen = option.id === optionId
  const label = signer ? (chosen ? 'Base package' : 'Not chosen') : (chosen ? 'Selected option' : 'Option')
  pdf.text(`${label}: ${option.label}`, 12)
  const total=packageTotal(option),included=packageTaxNote(option,cents=>amount(cents,currency))
  pdf.text(`${signer?'Base price':'Total'}: ${amount(total, currency)}${included?` (${included})`:''}`)
  if(option.discountExpiresOn)pdf.text(`Offer price expires on ${option.discountExpiresOn} (UTC)`)
  if(!signer)dueOnSigning(total)
  for(const [tableIndex,table] of (option.tables??[]).entries()){
   if(doc.blocks.some(b=>b.type==='pricing'&&b.optionId===option.id&&b.tableIndex===tableIndex))continue
   pdf.heading(table.name)
   for(const line of table.lines){pdf.text(`${line.group ? line.group+': ' : ''}${line.name}`,12);if(line.description)pdf.text(line.description);pdf.text(`${line.quantity} ${line.unit}${line.unitPrice!==undefined?' x '+amount(Number(line.unitPrice.replace('.','')),currency):''}${line.recurrence?` x ${line.recurrence.term} installments`:''} = ${amount(line.lineTotalCents,currency)}${treated(line)}`)}
   for(const line of table.lines){if(line.discountBps||line.discountFixedCents)pdf.text(`Line discount for ${line.name}: ${(line.discountBps??0)/100}% and ${amount(line.discountFixedCents??0,currency)}`);if(line.groupDiscountBps||line.groupDiscountFixedCents)pdf.text(`Group discount for ${line.group}: ${(line.groupDiscountBps??0)/100}% and ${amount(line.groupDiscountFixedCents??0,currency)} once`)}
   for(const group of table.groups)pdf.text(`${group.name||'Ungrouped'} subtotal: ${amount(group.subtotalCents,currency)}`)
   pdf.text(`Table subtotal: ${amount(table.subtotalCents,currency)}`,12)
  }
  if(option.discount)pdf.text(`Package discount: ${option.discount.bps/100}% off ${amount(option.discount.grossCents,currency)}; discount ${amount(option.discount.cents,currency)}${option.discount.fixedCents?`; fixed reduction ${amount(option.discount.fixedCents,currency)}`:''}`)
  if(option.tables?.length)pdf.text(`${signer?'Base package total':'Package grand total'}: ${amount(total,currency)}`,13)
 }
 }

 pdf.heading('Proposal attachments')
 const attachments = typeof view.attachments === 'string' ? JSON.parse(view.attachments) : view.attachments ?? []
 need(Array.isArray(attachments), 'Invalid proposal attachments')
 if (!attachments.length) pdf.text('No attachments.')
 for (const attachment of attachments) {
  pdf.text(String(attachment.filename ?? ''))
  if (attachment.size != null) pdf.text(`Size: ${attachment.size} bytes`, 9)
  if (attachment.sha256) pdf.text(`SHA-256: ${attachment.sha256}`, 9)
  pdf.gap(6)
 }
 if(view.signHere&&!signer){
  pdf.heading('Sign to accept this offer')
  pdf.text('Fill this in on screen or on paper and return the whole document. I accept the scope, the terms, the price and the payments above.')
  for(const line of [...(options.length>1?['Option chosen']:[]),'Full name','Signature','Date']){pdf.gap(14);pdf.text(line+': '+'_'.repeat(40))}
 }
 if(signer)for(const signed of view.signatures??[signer]){
  pdf.heading(signed.role==='approver'?'Client approval':'Signature')
  pdf.text('Signed by: '+signed.name);pdf.text('Recipient: '+signed.email);pdf.text(signed.method==='in person'?'Signing method: In person':'Verification method: '+signed.method+(signed.methodNote?'. '+signed.methodNote:''))
  pdf.text('Accepted at: '+new Date(signed.signedAt??signed.acceptedAt).toISOString());pdf.text('Consent: '+signed.consent)
  const mark=view.signatures?signed.signatureMark:view.signatureMark
  if(mark){
   pdf.text(mark.method==='drawn'?'Adopted drawn signature':'Adopted uploaded signature')
   if(!doc.blocks.some(block=>block.type==='signature'&&signatureSlot(view,block)===signed.slotId))await pdf.image(await imageForMark(mark),80)
  }
 }
 const generated=await pdf.document.save();if(doc.fixedPdf){need(media,'Fixed PDF is unavailable',503);return fixedPagesPdf(await media(doc.fixedPdf.fileId),generated,view,Boolean(signer),fontBytes)}
 return generated
}
