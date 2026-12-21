import { need } from '../model'
import { hiddenCharacters } from './model'

const megabyte = 1024 * 1024
export const fileLimit = 10 * megabyte
const envelope = 64 * 1024
const starts = (bytes: Uint8Array, signature: number[], at = 0) => signature.every((byte, i) => bytes[at + i] === byte)
function plainText(bytes: Uint8Array) {
 try { return !/[\u0000-\u0008\u000e-\u001f]/.test(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { return false }
}
// Extension and content must agree. SVG, HTML, Office files and archives can carry
// active or hidden content, so they stay out until something here can check them.
const fileTypes: { extensions: string[]; mediaType: string; matches: (bytes: Uint8Array) => boolean }[] = [
 { extensions: ['png'], mediaType: 'image/png', matches: b => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
 { extensions: ['jpg', 'jpeg'], mediaType: 'image/jpeg', matches: b => starts(b, [0xff, 0xd8, 0xff]) },
 { extensions: ['webp'], mediaType: 'image/webp', matches: b => starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8) },
 { extensions: ['pdf'], mediaType: 'application/pdf', matches: b => starts(b, [0x25, 0x50, 0x44, 0x46, 0x2d]) },
 { extensions: ['txt'], mediaType: 'text/plain', matches: plainText },
 { extensions: ['csv'], mediaType: 'text/csv', matches: plainText },
]
export const acceptedFiles = fileTypes.flatMap(type => type.extensions.map(extension => '.' + extension)).join(',')

export type ReceivedFile = { filename: string; mediaType: string; bytes: Uint8Array }
async function receivedFile(file: File): Promise<ReceivedFile> {
 need(file.size > 0, 'This file is empty')
 need(file.size <= fileLimit, 'Choose a file up to 10 MB', 413)
 need(file.name.length <= 255 && !hiddenCharacters.test(file.name) && !/[/\\\n\t]/.test(file.name), 'Rename this file using ordinary characters')
 const type = fileTypes.find(entry => entry.extensions.includes(file.name.split('.').at(-1)!.toLowerCase()))
 need(type && file.name.includes('.'), 'Send a PNG, JPEG, WebP, PDF, TXT or CSV file', 415)
 const bytes = new Uint8Array(await file.arrayBuffer())
 need(type.matches(bytes), 'This file does not match its type. Export it again and resend.', 415)
 return { filename: file.name, mediaType: type.mediaType, bytes }
}

/** Read at most one file and its answer. Count bytes while reading, whatever length was declared. */
export async function readInputForm(request: Request) {
 const reader = request.body?.getReader(), parts: Uint8Array[] = []
 let size = 0
 for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
  size += part.value.byteLength
  if (size > fileLimit + envelope) { await reader!.cancel(); need(false, 'Choose a file up to 10 MB', 413) }
  parts.push(part.value)
 }
 const form = await new Response(new Blob(parts as Uint8Array<ArrayBuffer>[]), { headers: { 'content-type': request.headers.get('content-type')! } }).formData().catch(() => null)
 need(form, 'Send this form again')
 const files = [...form.values()].filter((value): value is File => typeof value !== 'string' && (value.size > 0 || value.name !== ''))
 need(files.length <= 1, 'Send one file at a time')
 const fields = Object.fromEntries([...form].filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
 return { fields, file: files[0] ? await receivedFile(files[0]) : undefined }
}
