import { PDFDocument } from 'pdf-lib'
import { need } from '../model'
import { recipientPlan } from '../recipients'
import { fieldSlot, type ProposalBlock } from './blocks'

export const signatureImageLimit = 64 * 1024
const pngPrefix = 'data:image/png;base64,'
export type SignatureMark = { method: 'drawn' | 'uploaded'; png: string }

export function signatureBytes(png: string) {
 return Uint8Array.from(atob(png), character => character.charCodeAt(0))
}

export function signatureImageSource(mark: SignatureMark) {
 return pngPrefix + mark.png
}

export async function adoptSignature(input: Record<string, unknown>, canSign = true): Promise<SignatureMark | undefined> {
 const method = input.signatureMethod, image = input.signatureImage
 if (method === undefined || method === 'typed') {
  need(image === undefined || image === '', 'Choose a signature method for this image')
  return
 }
 need(canSign, 'This recipient cannot adopt a signature image', 403)
 need(method === 'drawn' || method === 'uploaded', 'Choose a signature method')
 need(input.signatureAdoption === 'yes' || input.signatureAdoption === true, 'Confirm that you adopt this signature')
 const invalid = 'Provide a readable PNG signature, up to 64 KiB and 1024 × 512 pixels'
 need(typeof image === 'string' && image.startsWith(pngPrefix), invalid)
 const png = image.slice(pngPrefix.length)
 need(png.length <= Math.ceil(signatureImageLimit / 3) * 4 && png.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(png), invalid)
 const bytes = signatureBytes(png)
 need(bytes.length >= 45 && bytes.length <= signatureImageLimit && [137,80,78,71,13,10,26,10].every((byte, i) => bytes[i] === byte), invalid)
 const data = new DataView(bytes.buffer)
 const width = data.getUint32(16), height = data.getUint32(20)
 need(data.getUint32(8) === 13 && data.getUint32(12) === 0x49484452 && width > 0 && width <= 1024 && height > 0 && height <= 512, invalid)
 // A single static image must look the same in the client's preview and the PDF.
 let offset = 8, hasImageData = false
 while (offset + 12 <= bytes.length) {
  const size = data.getUint32(offset), type = data.getUint32(offset + 4)
  offset += size + 12
  need(offset <= bytes.length && type !== 0x6163544c, invalid) // acTL (animated PNG)
  if (type === 0x49444154) hasImageData = true // IDAT
  if (type === 0x49454e44) { // IEND
   need(size === 0 && offset === bytes.length && hasImageData, invalid)
   try { await (await PDFDocument.create()).embedPng(bytes) } catch { need(false, invalid) }
   return { method, png }
  }
 }
 need(false, invalid)
}

export function signatureSlot(view: any, block: ProposalBlock) {
 return fieldSlot(block, recipientPlan(view).find(recipient => recipient.role === 'signer')?.id)
}

export function blockSignatureMark(view: any, block: ProposalBlock): SignatureMark | undefined {
 if (block.type !== 'signature') return
 if (!view.signatures) return view.signatureMark
 return view.signatures.find((signer: any) => signer.slotId === signatureSlot(view, block))?.signatureMark
}
