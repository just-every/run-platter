import { crc32, inflateSync } from 'node:zlib'
import { PDFDocument, type PDFImage } from 'pdf-lib'
import { need } from '../model'
import { recipientPlan } from '../recipients'
import { fieldSlot, type ProposalBlock } from './blocks'

export const signatureImageLimit = 64 * 1024
const pngPrefix = 'data:image/png;base64,'
const invalid = 'Provide a readable PNG signature, up to 64 KiB and 1024 × 512 pixels'
export type SignatureMark = { method: 'drawn' | 'uploaded'; png: string }

function validateScanlines(data: DataView, compressed: Uint8Array) {
 const width = data.getUint32(16), height = data.getUint32(20)
 const depth = data.getUint8(24), color = data.getUint8(25), interlace = data.getUint8(28)
 const modes: Record<number, [number, number[]]> = {
  0: [1, [1, 2, 4, 8, 16]], 2: [3, [8, 16]], 3: [1, [1, 2, 4, 8]], 4: [2, [8, 16]], 6: [4, [8, 16]],
 }
 const mode = modes[color]
 need(mode?.[1].includes(depth) && data.getUint8(26) === 0 && data.getUint8(27) === 0 && interlace <= 1, invalid)
 const bitsPerPixel = mode[0] * depth
 const passes = interlace === 0 ? [[0, 0, 1, 1]] : [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
 ]
 const rows = passes.filter(([x, y]) => x < width && y < height).map(([x, y, dx, dy]) => ({
  count: Math.ceil((height - y) / dy),
  size: 1 + Math.ceil(Math.ceil((width - x) / dx) * bitsPerPixel / 8),
 }))
 const length = rows.reduce((total, row) => total + row.count * row.size, 0)
 let pixels
 try { pixels = inflateSync(compressed, { maxOutputLength: length }) } catch { need(false, invalid) }
 need(pixels.length === length, invalid)
 let offset = 0
 for (const {count, size} of rows) for (let i = 0; i < count; i++, offset += size) need(pixels[offset] <= 4, invalid)
}

function signatureBytes(png: string, validate = false) {
 const bytes = Uint8Array.from(atob(png), character => character.charCodeAt(0))
 need(bytes.length >= 45 && bytes.length <= signatureImageLimit && [137,80,78,71,13,10,26,10].every((byte, i) => bytes[i] === byte), invalid)
 const data = new DataView(bytes.buffer)
 const width = data.getUint32(16), height = data.getUint32(20)
 need(data.getUint32(8) === 13 && data.getUint32(12) === 0x49484452 && width > 0 && width <= 1024 && height > 0 && height <= 512, invalid)
 // The PDF decoder needs only static image chunks. Keep the original PNG in the signing record.
 const renderable = new Uint8Array(bytes.length)
 renderable.set(bytes.subarray(0,8))
 const compressed = validate ? new Uint8Array(bytes.length) : undefined
 let offset = 8, retained = 8, imageDataLength = 0
 while (offset + 12 <= bytes.length) {
  const size = data.getUint32(offset)
  const type = String.fromCharCode(...bytes.subarray(offset+4,offset+8))
  const end = offset+size+12
  need(end <= bytes.length && !['acTL','fcTL','fdAT'].includes(type) && (type !== 'IHDR' || offset === 8), invalid)
  need(crc32(bytes.subarray(offset+4,end-4)) === data.getUint32(end-4), invalid)
  if (['IHDR','PLTE','tRNS','IDAT','IEND'].includes(type)) {
   renderable.set(bytes.subarray(offset,end),retained)
   retained += end-offset
  } else need(/^[a-z][A-Za-z]{3}$/.test(type), invalid)
  if (type === 'IDAT') {
   compressed?.set(bytes.subarray(offset + 8, end - 4), imageDataLength)
   imageDataLength += size
  }
  if (type === 'IEND') {
   need(size === 0 && end === bytes.length && imageDataLength >= 6, invalid)
   if (compressed) validateScanlines(data, compressed.subarray(0, imageDataLength))
   return renderable.slice(0,retained)
  }
  offset = end
 }
 need(false, invalid)
}

export function signatureImageSource(mark: SignatureMark) {
 return pngPrefix + mark.png
}

export function signatureImages(document: PDFDocument) {
 const images = new Map<string, Promise<PDFImage>>()
 return (mark: SignatureMark) => {
  let image = images.get(mark.png)
  if (!image) {
   image = document.embedPng(signatureBytes(mark.png))
   images.set(mark.png, image)
  }
  return image
 }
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
 need(typeof image === 'string' && image.startsWith(pngPrefix), invalid)
 const png = image.slice(pngPrefix.length)
 need(png.length <= Math.ceil(signatureImageLimit / 3) * 4 && png.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(png), invalid)
 const bytes = signatureBytes(png, true)
 try { await (await PDFDocument.create()).embedPng(bytes) } catch { need(false, invalid) }
 return { method, png }
}

export function signatureSlot(view: any, block: ProposalBlock) {
 return fieldSlot(block, recipientPlan(view).find(recipient => recipient.role === 'signer')?.id)
}

export function blockSignatureMark(view: any, block: ProposalBlock): SignatureMark | undefined {
 if (block.type !== 'signature') return
 if (!view.signatures) return view.signatureMark
 const slot = signatureSlot(view, block)
 return view.signatures.find((signer: any) => signer.slotId === slot)?.signatureMark
}
